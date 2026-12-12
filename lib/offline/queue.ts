import { isRetryableStatus, retryDelayMs } from '@/lib/photo'

/**
 * The offline write queue (C17) — the pure part: what a queued item is, which
 * items may be sent now, and what one attempt's answer means. No browser APIs,
 * so all of it is unit-tested; lib/offline/engine.ts does the IndexedDB and
 * fetch work around it.
 *
 * Every item is one HTTP request that the server treats as idempotent: it
 * carries an id the phone made (a session id, an entry id, a client_upload_id,
 * a client_capture_id, a field write's client_id), so sending it twice — after
 * a dropped response, from a second tab — lands once.
 */

export const QUEUE_KINDS = [
  'photo_session',
  'photo',
  'time_entry',
  'timer_stop',
  'field_write',
  'change_order',
  'session_end',
] as const
export type QueueKind = (typeof QUEUE_KINDS)[number]

export type QueueStatus = 'queued' | 'sending' | 'waiting' | 'failed'

export interface QueuedRequest {
  method: 'POST' | 'PATCH' | 'DELETE'
  url: string
  /** JSON body. A value `{ $blob: name }` is replaced by `blobs[name]` as a data URL when sent. */
  body: Record<string, unknown>
}

export interface QueueItem {
  id: string
  kind: QueueKind
  /** The signed-in user who captured it. Only that user's session ever sends it. */
  userId: string
  projectId: string
  /** One line for the sync panel: "Photo · Water barrier". */
  label: string
  createdAt: number
  status: QueueStatus
  attempts: number
  lastError: string | null
  nextAttemptAt: number
  /** Items that must reach the server first (a photo waits for its session). */
  deps: string[]
  request: QueuedRequest
  blobs?: Record<string, Blob>
}

/** Items the engine may send now: in order, deps satisfied, back-off elapsed. */
export function runnable(items: QueueItem[], now: number, userId: string | null): QueueItem[] {
  const pending = new Map(items.map((i) => [i.id, i]))
  return (
    items
      .filter((i) => i.userId === userId)
      .filter((i) => i.status === 'queued' || (i.status === 'waiting' && i.nextAttemptAt <= now))
      // A dep still in the queue has not landed. Once it lands it is removed,
      // so a missing dep means done (or discarded: the server then says so).
      .filter((i) => i.deps.every((d) => !pending.has(d)))
      .sort((a, b) => a.createdAt - b.createdAt)
  )
}

/** The queued dep that has failed for good, if one is holding this item back. */
export function blockedBy(item: QueueItem, items: QueueItem[]): QueueItem | null {
  for (const d of item.deps) {
    const dep = items.find((i) => i.id === d)
    if (dep && dep.status === 'failed') return dep
  }
  return null
}

export type Verdict = 'done' | 'retry' | 'signin' | 'failed'

/**
 * What one attempt's HTTP answer means. 0 is no answer at all (no signal, a
 * dropped connection). 401 waits for a sign-in rather than failing: the data
 * is fine, the session is not. A hash mismatch is a photo damaged in transit,
 * worth sending again.
 */
export function classify(status: number, message: string | null): Verdict {
  if (status >= 200 && status < 300) return 'done'
  if (status === 401) return 'signin'
  if (isRetryableStatus(status)) return 'retry'
  if (status === 400 && /hash mismatch/i.test(message ?? '')) return 'retry'
  return 'failed'
}

/** The item after an attempt that did not land. Never deletes; never gives up silently. */
export function afterAttempt(
  item: QueueItem,
  verdict: Exclude<Verdict, 'done'>,
  message: string | null,
  now: number,
  rand: () => number = Math.random,
): QueueItem {
  if (verdict === 'failed') {
    return { ...item, status: 'failed', lastError: message ?? 'The server refused this.' }
  }
  if (verdict === 'signin') {
    return {
      ...item,
      status: 'waiting',
      lastError: 'Sign in again to sync.',
      nextAttemptAt: now + 60_000,
    }
  }
  return {
    ...item,
    status: 'waiting',
    lastError: message ?? 'No connection.',
    nextAttemptAt: now + retryDelayMs(item.attempts, rand),
  }
}

/** Bytes of photo data still on the phone — what storage-pressure warnings count. */
export function queuedBytes(items: QueueItem[]): number {
  let n = 0
  for (const i of items) for (const b of Object.values(i.blobs ?? {})) n += b.size
  return n
}

/** Warn once queued photos pass this; nothing is ever evicted to make room. */
export const QUEUED_BYTES_WARNING = 150 * 1024 * 1024

export interface StoragePressure {
  warn: boolean
  reason: string | null
}

export function storagePressure(
  bytes: number,
  estimate: { usage?: number; quota?: number } | null,
): StoragePressure {
  if (estimate?.usage && estimate.quota && estimate.usage / estimate.quota > 0.8) {
    return {
      warn: true,
      reason: 'This phone is nearly out of space for PaperTrail. Get to signal and sync soon.',
    }
  }
  if (bytes > QUEUED_BYTES_WARNING) {
    return {
      warn: true,
      reason: `${Math.round(bytes / 1024 / 1024)} MB of photos are waiting on this phone. Get to signal and sync soon.`,
    }
  }
  return { warn: false, reason: null }
}

/** Pending field writes overlaid on a loaded board: the newest value per field. */
export function pendingFieldValues(
  items: QueueItem[],
  entity: 'phase' | 'photo_session',
): Map<string, Record<string, string | null>> {
  const out = new Map<string, Record<string, string | null>>()
  const writes = items
    .filter((i) => i.kind === 'field_write' && i.request.body.entity === entity)
    .sort((a, b) =>
      String(a.request.body.changed_at).localeCompare(String(b.request.body.changed_at)),
    )
  for (const w of writes) {
    const id = String(w.request.body.entity_id)
    const fields = out.get(id) ?? {}
    fields[String(w.request.body.field)] = (w.request.body.value as string | null) ?? null
    out.set(id, fields)
  }
  return out
}
