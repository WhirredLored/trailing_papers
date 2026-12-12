import Link from 'next/link'
import { useRouter } from 'next/router'
import { useEffect, useState } from 'react'
import { discard, dismissNotice, retry, syncNow } from '@/lib/offline/engine'
import { useOnline, useSyncQueue } from '@/lib/offline/hooks'
import { blockedBy, queuedBytes, storagePressure, type QueueItem } from '@/lib/offline/queue'
import { savedProjects, type SavedProject } from '@/lib/offline/warm'

/**
 * Offline status, on every staff page (C17): a pill that appears whenever
 * there is no signal or anything is waiting, opening a panel with the queue
 * depth, each item's state, "Sync now", the projects saved for offline, and
 * any storage trouble. Nothing waiting and signal present: it is not there.
 *
 * It also registers the service worker. Never on the public client pages
 * (/v/…): a homeowner opening a link does not get PaperTrail installed.
 */

function itemStatus(item: QueueItem, items: QueueItem[], online: boolean, userId: string | null) {
  if (item.userId !== userId) return 'Captured under another sign-in — sign in as them to sync it.'
  const dep = blockedBy(item, items)
  if (dep) return `Waiting on “${dep.label}”, which failed.`
  switch (item.status) {
    case 'sending':
      return 'Sending…'
    case 'failed':
      return `Failed: ${item.lastError ?? 'refused by the server'}`
    case 'waiting': {
      if (!online) return 'Waiting for signal'
      const s = Math.max(0, Math.round((item.nextAttemptAt - Date.now()) / 1000))
      return `Retrying${s > 0 ? ` in ${s}s` : ''} — ${item.lastError ?? 'no connection'}`
    }
    default:
      return online ? 'Queued' : 'Waiting for signal'
  }
}

function useStorageEstimate(dep: unknown) {
  const [estimate, setEstimate] = useState<{ usage?: number; quota?: number } | null>(null)
  useEffect(() => {
    void navigator.storage
      ?.estimate?.()
      .then(setEstimate)
      .catch(() => setEstimate(null))
  }, [dep])
  return estimate
}

export default function SyncStatus() {
  const router = useRouter()
  const hidden = router.pathname.startsWith('/v/') || router.pathname.startsWith('/auth/')
  const online = useOnline()
  const snap = useSyncQueue()
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<SavedProject[]>([])
  const [evictionDismissed, setEvictionDismissed] = useState(false)
  const [, setTick] = useState(0)
  const estimate = useStorageEstimate(snap.items.length)

  useEffect(() => {
    if (router.pathname.startsWith('/v/')) return
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return
    navigator.serviceWorker.register('/sw.js').catch(() => undefined)
  }, [router.pathname])

  useEffect(() => {
    if (!open) return
    void savedProjects().then((all) =>
      setSaved(Object.values(all).sort((a, b) => b.savedAt - a.savedAt)),
    )
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [open])

  if (hidden) return null

  const items = snap.items
  const mine = items.filter((i) => i.userId === snap.userId)
  const failed = mine.filter((i) => i.status === 'failed').length
  const pressure = storagePressure(queuedBytes(items), estimate)
  const evicted = snap.evicted && !evictionDismissed ? snap.evicted : null
  const show =
    !online || items.length > 0 || pressure.warn || evicted !== null || snap.notices.length > 0

  if (!show && !open) return null

  const pill = !online
    ? `No signal${items.length ? ` · ${items.length} on phone` : ''}`
    : snap.syncing
      ? `Syncing ${items.length}…`
      : failed > 0
        ? `${failed} failed to sync`
        : items.length > 0
          ? `${items.length} waiting to sync`
          : 'Synced'

  return (
    <>
      {evicted && (
        <div className="sync-evicted" role="alert">
          <strong>This phone deleted PaperTrail’s offline storage.</strong> It was holding{' '}
          {evicted.lastCount} unsynced item{evicted.lastCount === 1 ? '' : 's'} (photos, hours or
          changes) — check the project and capture again anything that is missing.
          <button type="button" onClick={() => setEvictionDismissed(true)}>
            I understand
          </button>
        </div>
      )}
      <button
        type="button"
        className={`sync-pill${!online ? ' sync-pill--offline' : ''}${failed ? ' sync-pill--failed' : ''}${pressure.warn ? ' sync-pill--warn' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        data-testid="sync-pill"
      >
        {pill}
      </button>
      {open && (
        <div className="sync-panel" role="dialog" aria-label="Offline sync">
          <div className="sync-panel-head">
            <strong>{online ? 'Online' : 'No signal'}</strong>
            <span className="field-hint">
              {items.length} item{items.length === 1 ? '' : 's'} on this phone
              {snap.lastSyncedAt
                ? ` · last sync ${new Date(snap.lastSyncedAt).toLocaleTimeString()}`
                : ''}
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={!online || snap.syncing}
              onClick={() => void syncNow()}
            >
              {snap.syncing ? 'Syncing…' : 'Sync now'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>

          {pressure.warn && <p className="sync-warn">{pressure.reason}</p>}

          {snap.notices.map((n) => (
            <p key={n.id} className="sync-notice">
              {n.text}{' '}
              <button type="button" className="ph-link" onClick={() => dismissNotice(n.id)}>
                OK
              </button>
            </p>
          ))}

          {items.length === 0 ? (
            <p className="field-hint">
              Nothing waiting. Everything captured has reached the office.
            </p>
          ) : (
            <ul className="sync-list">
              {items.map((i) => (
                <li key={i.id} className={`sync-item sync-item--${i.status}`}>
                  <div className="sync-item-label">{i.label}</div>
                  <div className="field-hint">{itemStatus(i, items, online, snap.userId)}</div>
                  {i.status === 'failed' && (
                    <div className="sync-item-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void retry(i.id)}
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Throw away “${i.label}”? It has not reached the office and cannot be recovered.`,
                            )
                          )
                            void discard(i.id)
                        }}
                      >
                        Discard
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="sync-saved">
            <div className="settings-section-title">Saved for offline</div>
            {saved.length === 0 ? (
              <p className="field-hint">
                None yet. Open a project with signal and tap “Make available offline”.
              </p>
            ) : (
              <ul>
                {saved.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`} onClick={() => setOpen(false)}>
                      {p.title}
                    </Link>{' '}
                    <span className="field-hint">saved {new Date(p.savedAt).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  )
}
