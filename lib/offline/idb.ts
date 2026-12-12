import type { QueueItem } from '@/lib/offline/queue'

/**
 * The phone's offline store (C17): one IndexedDB database with the write queue
 * and a little metadata. Photos are stored as Blobs, not data URLs, so twenty
 * of them cost twenty photos of space, not twenty-seven.
 *
 * Eviction: a browser may delete this whole database under storage pressure
 * unless persistent storage was granted. localStorage remembers that the
 * database existed and how many items it last held; if the database comes
 * back empty-and-new while that record says otherwise, `openStore()` reports
 * it as evicted so the app can say so loudly instead of looking fine.
 */

const DB_NAME = 'papertrail-offline'
const DB_VERSION = 1
const MARKER = 'pt-offline-store'

export interface StoreMarker {
  createdAt: number
  lastCount: number
}

let opening: Promise<{ db: IDBDatabase; evicted: StoreMarker | null }> | null = null

function readMarker(): StoreMarker | null {
  try {
    const raw = localStorage.getItem(MARKER)
    return raw ? (JSON.parse(raw) as StoreMarker) : null
  } catch {
    return null
  }
}

export function writeMarkerCount(count: number) {
  try {
    const m = readMarker() ?? { createdAt: Date.now(), lastCount: 0 }
    localStorage.setItem(MARKER, JSON.stringify({ ...m, lastCount: count }))
  } catch {
    // Private mode or a full localStorage: eviction detection is best effort.
  }
}

export function openStore(): Promise<{ db: IDBDatabase; evicted: StoreMarker | null }> {
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const marker = readMarker()
    let created = false
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (e) => {
      const db = req.result
      if ((e as IDBVersionChangeEvent).oldVersion === 0) created = true
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' })
    }
    req.onsuccess = () => {
      // A brand-new database where one existed before is an eviction. It only
      // matters if it was holding something.
      const evicted = created && marker ? marker : null
      if (created) {
        try {
          localStorage.setItem(
            MARKER,
            JSON.stringify({ createdAt: Date.now(), lastCount: 0 } satisfies StoreMarker),
          )
        } catch {
          // best effort
        }
      }
      resolve({ db: req.result, evicted })
    }
    req.onerror = () => {
      opening = null
      reject(req.error ?? new Error('Offline storage is unavailable.'))
    }
  })
  return opening
}

function tx<T>(
  store: 'queue' | 'meta',
  mode: IDBTransactionMode,
  run: (s: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  return openStore().then(
    ({ db }) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(store, mode)
        const r = run(t.objectStore(store))
        t.oncomplete = () => resolve(r ? r.result : undefined)
        t.onerror = () => reject(t.error ?? new Error('Offline storage write failed.'))
        t.onabort = () => reject(t.error ?? new Error('Offline storage write was aborted.'))
      }),
  )
}

export async function allItems(): Promise<QueueItem[]> {
  return ((await tx<QueueItem[]>('queue', 'readonly', (s) => s.getAll())) ?? []).sort(
    (a, b) => a.createdAt - b.createdAt,
  )
}

export async function putItem(item: QueueItem): Promise<void> {
  await tx('queue', 'readwrite', (s) => s.put(item))
}

export async function getItem(id: string): Promise<QueueItem | undefined> {
  return tx<QueueItem>('queue', 'readonly', (s) => s.get(id))
}

export async function deleteItem(id: string): Promise<void> {
  await tx('queue', 'readwrite', (s) => s.delete(id))
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  const row = await tx<{ key: string; value: T }>('meta', 'readonly', (s) => s.get(key))
  return row?.value
}

export async function setMeta<T>(key: string, value: T): Promise<void> {
  await tx('meta', 'readwrite', (s) => s.put({ key, value }))
}
