import { useEffect, useState } from 'react'
import { useOnline } from '@/lib/offline/hooks'
import { makeProjectAvailableOffline, savedProjects } from '@/lib/offline/warm'

/**
 * "Available offline" for one project (C17), stated plainly at the top of
 * the project: either it is saved on this phone (and when), or it is not and
 * one tap saves it. A saved project quietly refreshes its copy when opened
 * with signal and the copy is more than an hour old.
 */

const STALE_MS = 60 * 60 * 1000

export default function OfflineSave({ projectId, title }: { projectId: string; title: string }) {
  const online = useOnline()
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator

  const save = async (quiet: boolean) => {
    setBusy(true)
    if (!quiet) setError(null)
    try {
      const out = await makeProjectAvailableOffline(projectId, title)
      setSavedAt(out.savedAt)
      if (!quiet && out.failed > 0)
        setError(`${out.failed} item${out.failed === 1 ? '' : 's'} could not be saved; try again.`)
    } catch (err) {
      if (!quiet) setError(err instanceof Error ? err.message : 'Could not save for offline.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void savedProjects().then((all) => {
      if (cancelled) return
      const at = all[projectId]?.savedAt ?? null
      setSavedAt(at)
      if (at && navigator.onLine && Date.now() - at > STALE_MS) void save(true)
    })
    return () => {
      cancelled = true
    }
    // Once per project; save() reads the latest title when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  if (!supported) return null

  return (
    <div className="offline-save" data-testid="offline-save">
      {savedAt ? (
        <span className="offline-badge">
          ✓ Available offline · saved{' '}
          {new Date(savedAt).toLocaleString([], {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}
        </span>
      ) : (
        <span className="field-hint">Not saved on this phone.</span>
      )}
      <button
        type="button"
        className="btn-secondary"
        disabled={busy || !online}
        onClick={() => void save(false)}
      >
        {busy ? 'Saving…' : savedAt ? 'Refresh offline copy' : 'Make available offline'}
      </button>
      {!online && !savedAt && <span className="field-hint">Needs signal to save.</span>}
      {error && <span className="error-msg">{error}</span>}
    </div>
  )
}
