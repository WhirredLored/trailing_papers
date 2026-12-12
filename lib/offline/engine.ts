import { currentAuth } from '@/lib/supabase-browser'
import {
  afterAttempt,
  classify,
  runnable,
  type QueueItem,
  type QueueKind,
  type QueuedRequest,
} from '@/lib/offline/queue'
import {
  allItems,
  deleteItem,
  getItem,
  openStore,
  putItem,
  writeMarkerCount,
} from '@/lib/offline/idb'
import type { StoreMarker } from '@/lib/offline/idb'

/**
 * The sync engine (C17). One per tab; every tab reads the same IndexedDB
 * queue, and a Web Lock keeps two tabs from sending at once (each item is
 * idempotent on the server anyway — the lock only saves bandwidth).
 *
 * It runs when the signal comes back, when the app comes to the foreground,
 * every 30 seconds while anything is waiting, right after something is
 * queued, and when the person taps "Sync now". Items go oldest first, two at a
 * time; a photo that keeps failing never holds up the rest (only an item's own
 * deps can). A landed item is deleted from the phone. One the server refuses
 * for good stays, marked failed, until the person retries or discards it.
 */

const CONCURRENCY = 2
const TICK_MS = 30_000

export interface Notice {
  id: string
  text: string
}

export interface SyncSnapshot {
  ready: boolean
  items: QueueItem[]
  syncing: boolean
  lastSyncedAt: number | null
  userId: string | null
  notices: Notice[]
  evicted: StoreMarker | null
}

export interface Landed {
  item: QueueItem
  body: Record<string, unknown>
}

let snapshot: SyncSnapshot = {
  ready: false,
  items: [],
  syncing: false,
  lastSyncedAt: null,
  userId: null,
  notices: [],
  evicted: null,
}
const listeners = new Set<(s: SyncSnapshot) => void>()
const landedListeners = new Set<(l: Landed) => void>()
const inFlight = new Set<string>()
let started = false
let pumping = false
let wake: ReturnType<typeof setTimeout> | null = null

function emit(patch: Partial<SyncSnapshot>) {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach((l) => l(snapshot))
}

async function refresh() {
  const items = await allItems()
  writeMarkerCount(items.length)
  emit({ items })
}

export function subscribe(listener: (s: SyncSnapshot) => void): () => void {
  listeners.add(listener)
  listener(snapshot)
  void start()
  return () => listeners.delete(listener)
}

/** Called once per item that reaches the server, with the server's answer. */
export function onLanded(listener: (l: Landed) => void): () => void {
  landedListeners.add(listener)
  return () => landedListeners.delete(listener)
}

export function getSnapshot(): SyncSnapshot {
  return snapshot
}

export async function start(): Promise<void> {
  if (started || typeof window === 'undefined' || typeof indexedDB === 'undefined') return
  started = true
  try {
    const { evicted } = await openStore()
    const auth = await currentAuth()
    emit({
      evicted: evicted && evicted.lastCount > 0 ? evicted : null,
      userId: auth?.userId ?? null,
    })
    await refresh()
    emit({ ready: true })
  } catch {
    emit({ ready: true })
    return
  }
  window.addEventListener('online', () => void syncNow())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow()
  })
  // Another tab changed the queue: re-read it.
  window.addEventListener('storage', (e) => {
    if (e.key === 'pt-offline-store') void refresh()
  })
  setInterval(() => {
    if (snapshot.items.length > 0) void syncNow()
  }, TICK_MS)
  void syncNow()
}

export interface NewItem {
  id?: string
  kind: QueueKind
  userId: string
  projectId: string
  label: string
  request: QueuedRequest
  blobs?: Record<string, Blob>
  deps?: string[]
}

/** Put a write on the phone. It is safe on disk before this resolves. */
export async function enqueue(n: NewItem): Promise<QueueItem> {
  await start()
  const item: QueueItem = {
    id: n.id ?? crypto.randomUUID(),
    kind: n.kind,
    userId: n.userId,
    projectId: n.projectId,
    label: n.label,
    createdAt: Date.now(),
    status: 'queued',
    attempts: 0,
    lastError: null,
    nextAttemptAt: 0,
    deps: n.deps ?? [],
    request: n.request,
    blobs: n.blobs,
  }
  await putItem(item)
  // Ask once for storage the browser will not evict on its own.
  void navigator.storage?.persist?.().catch(() => undefined)
  await refresh()
  void syncNow()
  return item
}

export async function retry(id: string): Promise<void> {
  const item = await getItem(id)
  if (!item) return
  await putItem({ ...item, status: 'queued', lastError: null, nextAttemptAt: 0 })
  await refresh()
  void syncNow()
}

/** Throw away an item the person has decided to lose. The UI confirms first. */
export async function discard(id: string): Promise<void> {
  await deleteItem(id)
  await refresh()
}

export function dismissNotice(id: string) {
  emit({ notices: snapshot.notices.filter((n) => n.id !== id) })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.readAsDataURL(blob)
  })
}

async function materialise(item: QueueItem): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(item.request.body)) {
    if (v && typeof v === 'object' && '$blob' in (v as Record<string, unknown>)) {
      const blob = item.blobs?.[(v as { $blob: string }).$blob]
      out[k] = blob ? await blobToDataUrl(blob) : null
    } else {
      out[k] = v
    }
  }
  return out
}

async function sendOne(item: QueueItem, token: string): Promise<void> {
  inFlight.add(item.id)
  const sending = { ...item, status: 'sending' as const, attempts: item.attempts + 1 }
  await putItem(sending)
  await refresh()
  let status = 0
  let body: Record<string, unknown> = {}
  try {
    const res = await fetch(item.request.url, {
      method: item.request.method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(await materialise(item)),
      cache: 'no-store',
    })
    status = res.status
    body = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>
  } catch {
    status = 0
  }
  const message = typeof body.error === 'string' ? body.error : null
  const verdict = classify(status, message)
  // The item may have been discarded while it was in the air.
  const still = await getItem(item.id)
  if (verdict === 'done') {
    if (still) await deleteItem(item.id)
    landedListeners.forEach((l) => l({ item, body }))
    if (body.outcome === 'superseded') {
      emit({
        notices: [
          ...snapshot.notices,
          {
            id: item.id,
            text: `${item.label}: a newer change made elsewhere was kept. Yours is saved in the project's history.`,
          },
        ],
      })
    }
  } else if (still) {
    await putItem(afterAttempt(sending, verdict, message, Date.now()))
  }
  inFlight.delete(item.id)
  await refresh()
}

async function pump(): Promise<void> {
  if (pumping) return
  pumping = true
  emit({ syncing: true })
  try {
    for (;;) {
      if (!navigator.onLine) break
      const auth = await currentAuth()
      emit({ userId: auth?.userId ?? null })
      // Only a live session sends: a last-known token would just be refused.
      if (!auth || !auth.live) break
      const items = await allItems()
      // A tab that died mid-send left an item marked sending: it goes again.
      const ready = runnable(
        items.map((i) =>
          i.status === 'sending' && !inFlight.has(i.id) ? { ...i, status: 'queued' as const } : i,
        ),
        Date.now(),
        auth.userId,
      ).filter((i) => !inFlight.has(i.id))
      if (ready.length === 0) break
      await Promise.all(ready.slice(0, CONCURRENCY).map((i) => sendOne(i, auth.accessToken)))
      emit({ lastSyncedAt: Date.now() })
    }
  } finally {
    pumping = false
    emit({ syncing: false })
  }
  // Back-off is seconds, not the 30-second tick: wake for the next due retry.
  const due = snapshot.items
    .filter((i) => i.status === 'waiting')
    .reduce((m, i) => Math.min(m, i.nextAttemptAt), Infinity)
  if (Number.isFinite(due) && navigator.onLine) {
    if (wake) clearTimeout(wake)
    wake = setTimeout(
      () => {
        wake = null
        void syncNow()
      },
      Math.max(250, Math.min(TICK_MS, due - Date.now())),
    )
  }
}

/** Send everything that can go now. Safe to call any time, from anywhere. */
export async function syncNow(): Promise<void> {
  if (typeof window === 'undefined') return
  const locks = (navigator as Navigator & { locks?: LockManager }).locks
  if (locks?.request) {
    await locks.request('papertrail-sync', { ifAvailable: true }, async (lock) => {
      if (lock) await pump()
    })
  } else {
    await pump()
  }
}
