import { currentAuth } from '@/lib/supabase-browser'
import { getMeta, setMeta } from '@/lib/offline/idb'

/**
 * "Make available offline" for one project (C17). Saves, through the service
 * worker, everything the field screens need to open with no signal: the
 * pages, their code, and the project's phases, photos (thumbnails), work-gate
 * state and lists. Visiting a project with signal keeps refreshing the same
 * copies; this makes sure all of them exist before the truck leaves the yard.
 */

export interface SavedProject {
  id: string
  title: string
  savedAt: number
}

const META_KEY = 'offline-projects'
const THUMB_LIMIT = 80

export async function savedProjects(): Promise<Record<string, SavedProject>> {
  try {
    return (await getMeta<Record<string, SavedProject>>(META_KEY)) ?? {}
  } catch {
    return {}
  }
}

interface Entry {
  url: string
  kind: 'page' | 'static' | 'api'
}

/** The hashed scripts and styles a route needs, from Next's own build manifest. */
function routeAssets(routes: string[]): string[] {
  const manifest = (window as unknown as { __BUILD_MANIFEST?: Record<string, unknown> })
    .__BUILD_MANIFEST
  const out = new Set<string>()
  for (const r of ['/_app', ...routes]) {
    const files = manifest?.[r]
    if (Array.isArray(files))
      for (const f of files) if (typeof f === 'string') out.add(`/_next/${f}`)
  }
  // Everything this page already loaded (framework, webpack runtime, CSS).
  for (const e of performance.getEntriesByType('resource')) {
    const u = new URL(e.name)
    if (u.origin === location.origin && u.pathname.startsWith('/_next/static/')) out.add(u.pathname)
  }
  return [...out]
}

function postToWorker(
  worker: ServiceWorker,
  message: Record<string, unknown>,
): Promise<{ saved: number; failed: number }> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => reject(new Error('Saving for offline timed out.')), 120_000)
    channel.port1.onmessage = (e) => {
      clearTimeout(timer)
      resolve(e.data as { saved: number; failed: number })
    }
    worker.postMessage(message, [channel.port2])
  })
}

export async function makeProjectAvailableOffline(
  projectId: string,
  title: string,
): Promise<SavedProject & { failed: number }> {
  if (!('serviceWorker' in navigator)) throw new Error('This browser cannot save pages offline.')
  const reg = await navigator.serviceWorker.ready
  const worker = reg.active
  if (!worker) throw new Error('Offline support is still starting. Try again in a moment.')
  const auth = await currentAuth()
  if (!auth || !auth.live) throw new Error('Needs signal and a signed-in session.')
  const authorization = `Bearer ${auth.accessToken}`

  // Photos first: the thumbnail URLs come from the board.
  let thumbs: string[] = []
  let sessions: string[] = []
  try {
    const res = await fetch(`/api/project/${projectId}/photos`, {
      headers: { Authorization: authorization },
    })
    if (res.ok) {
      const board = (await res.json()) as {
        photos?: { id: string; captured_at: string }[]
        sessions?: { id: string; ended_at: string | null }[]
      }
      thumbs = (board.photos ?? [])
        .slice()
        .sort((a, b) => b.captured_at.localeCompare(a.captured_at))
        .slice(0, THUMB_LIMIT)
        .map((p) => `/api/photo/${p.id}?size=thumb`)
      sessions = (board.sessions ?? [])
        .filter((s) => !s.ended_at)
        .slice(0, 20)
        .map((s) => `/api/photo-session/${s.id}`)
    }
  } catch {
    // Saved without thumbnails; the rest still goes.
  }

  const entries: Entry[] = [
    // A page is stored per route shape, so any id serves every project.
    { url: `/projects/${projectId}`, kind: 'page' },
    { url: `/projects/${projectId}/capture`, kind: 'page' },
    { url: `/projects/${projectId}/photos/${projectId}`, kind: 'page' },
    { url: '/clients', kind: 'page' },
    ...routeAssets([
      '/projects/[id]',
      '/projects/[id]/capture',
      '/projects/[id]/photos/[sessionId]',
    ]).map((url): Entry => ({ url, kind: 'static' })),
    ...[
      `/api/project/${projectId}`,
      `/api/project/${projectId}/phases`,
      `/api/project/${projectId}/photos`,
      `/api/change-order?project_id=${projectId}`,
      `/api/estimate?project_id=${projectId}`,
      `/api/invoice?project_id=${projectId}`,
      '/api/phase-template',
      ...sessions,
      ...thumbs,
    ].map((url): Entry => ({ url, kind: 'api' })),
  ]

  const { failed } = await postToWorker(worker, { type: 'warm', entries, authorization })
  const saved: SavedProject = { id: projectId, title, savedAt: Date.now() }
  const all = await savedProjects()
  await setMeta(META_KEY, { ...all, [projectId]: saved })
  return { ...saved, failed }
}

export async function forgetOfflineProject(projectId: string): Promise<void> {
  const all = await savedProjects()
  delete all[projectId]
  await setMeta(META_KEY, all)
}
