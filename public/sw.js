/* PaperTrail service worker (C17).
 *
 * What it keeps, so the app opens and the field screens work with no signal:
 *   - the app shell: Next's hashed static files, cache-first (a hashed file never changes);
 *   - pages: network-first, falling back to the last copy. Every app page is
 *     prerendered once per route and reads its ids from the URL, so a page is
 *     stored under its route shape (/projects/:id) and one copy serves every project;
 *   - API reads: network-first with a short timeout, falling back to the last
 *     answer, so a saved project's phases, photos and work-gate state load offline.
 *
 * What it never touches: writes (POST/PATCH/DELETE go straight to the network
 * — the offline queue in IndexedDB owns those), the public client pages under
 * /v/, sign-in, document downloads and Stripe. A signature, an issued document
 * or a payment cannot come from a cache.
 */

const VERSION = 'pt-v1'
const STATIC = `${VERSION}-static`
const PAGES = `${VERSION}-pages`
const API = `${VERSION}-api`
const OFFLINE_URL = '/offline.html'
const NETWORK_TIMEOUT_MS = 6000
const STATIC_LIMIT = 600

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC)
      .then((c) => c.addAll([OFFLINE_URL, '/manifest.webmanifest']))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC, PAGES, API])
      for (const name of await caches.keys()) if (!keep.has(name)) await caches.delete(name)
      // Hashed files pile up across deploys; drop the oldest past the limit.
      const c = await caches.open(STATIC)
      const keys = await c.keys()
      for (const k of keys.slice(0, Math.max(0, keys.length - STATIC_LIMIT))) await c.delete(k)
      await self.clients.claim()
    })(),
  )
})

/** /projects/3f2…/photos/9a1… → /projects/:id/photos/:id */
function routeKey(url) {
  const path = url.pathname
    .split('/')
    .map((seg) => (UUID.test(seg) ? ':id' : seg))
    .join('/')
  return new URL(path, url.origin).toString()
}

function isNeverCached(url) {
  return (
    url.pathname.startsWith('/v/') ||
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/api/v/') ||
    url.pathname.startsWith('/api/stripe') ||
    url.pathname.startsWith('/api/share') ||
    /^\/api\/document\/[^/]+\/(download|pdf)/.test(url.pathname)
  )
}

function isStatic(url) {
  return (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest'
  )
}

/**
 * One key per static file however it was asked for: Next requests route
 * chunks with brackets encoded (/pages/projects/%5Bid%5D-…js) while its build
 * manifest lists them plain ([id]). Without this, a saved chunk is missed
 * offline and the page never comes alive.
 */
function staticKey(url) {
  let path = url.pathname
  try {
    path = decodeURI(path)
  } catch {
    // leave a malformed path as it is
  }
  return url.origin + path
}

async function cacheFirst(request) {
  const c = await caches.open(STATIC)
  const key = staticKey(new URL(request.url))
  const hit = await c.match(key)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) await c.put(key, res.clone())
  return res
}

/**
 * Try the network for up to NETWORK_TIMEOUT_MS; on no answer use the cached
 * copy. A network answer that arrives late still refreshes the cache.
 */
async function networkFirst(event, cacheName, key, fallback) {
  const c = await caches.open(cacheName)
  const network = fetch(event.request).then(async (res) => {
    if (res.ok) await c.put(key, res.clone())
    return res
  })
  event.waitUntil(network.catch(() => undefined))
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS),
      ),
    ])
  } catch {
    const hit = await c.match(key, { ignoreVary: true })
    if (hit) {
      const headers = new Headers(hit.headers)
      headers.set('x-papertrail-offline', '1')
      return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers })
    }
    // Still waiting on a slow network and nothing cached: keep waiting for it.
    try {
      return await network
    } catch {
      return fallback()
    }
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || isNeverCached(url)) return

  if (isStatic(url)) {
    event.respondWith(cacheFirst(request))
    return
  }
  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirst(event, PAGES, routeKey(url), async () => {
        const offline = await caches.match(OFFLINE_URL)
        return offline ?? new Response('Offline', { status: 503 })
      }),
    )
    return
  }
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      networkFirst(
        event,
        API,
        url.toString(),
        () =>
          new Response(
            JSON.stringify({ error: 'No signal, and this was not saved for offline.' }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'x-papertrail-offline': '1' },
            },
          ),
      ),
    )
  }
})

/**
 * "Make available offline": the page sends the URLs a project needs and the
 * token to fetch them with; each is fetched now and stored exactly as the
 * fetch handler would store it. Replies with how many landed.
 */
self.addEventListener('message', (event) => {
  const data = event.data || {}
  if (data.type !== 'warm' || !Array.isArray(data.entries)) return
  const port = event.ports && event.ports[0]
  event.waitUntil(
    (async () => {
      let saved = 0
      let failed = 0
      for (const entry of data.entries) {
        try {
          const url = new URL(entry.url, self.location.origin)
          if (url.origin !== self.location.origin || isNeverCached(url)) continue
          const headers =
            entry.kind === 'api' && data.authorization ? { Authorization: data.authorization } : {}
          const res = await fetch(url.toString(), {
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!res.ok) {
            failed++
            continue
          }
          if (entry.kind === 'page') await (await caches.open(PAGES)).put(routeKey(url), res)
          else if (entry.kind === 'static')
            await (await caches.open(STATIC)).put(staticKey(url), res)
          else await (await caches.open(API)).put(url.toString(), res)
          saved++
        } catch {
          failed++
        }
      }
      if (port) port.postMessage({ saved, failed })
    })(),
  )
})
