import { useRouter } from 'next/router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { authHeaders, currentAuth } from '@/lib/supabase-browser'
import { enqueue } from '@/lib/offline/engine'
import { useLanded, useOnline, useSyncQueue } from '@/lib/offline/hooks'
import { formatDateStable } from '@/lib/dates'
import {
  PHOTO_SESSION_KINDS,
  checklistForPhase,
  checklistProgress,
  groupTimeline,
  kindLabel,
  type PhotoBoard as Board,
  type PhotoRow,
  type PhotoSessionKind,
} from '@/lib/photo'
import { GateDialog, type Gate } from '@/components/PhaseBoard'
import type { UnsignedChangeOrder } from '@/components/WorkGateBanner'

/**
 * The project's photo timeline (C16): phase → session → photos, filters by
 * phase and kind, a before/after side-by-side, and client-shareable sets.
 *
 * Photos are evidence. Nothing here edits an image, its time or its place —
 * only a caption, and (office only) whether a client may see it.
 *
 * With no signal (C17) a session still starts: its id is made on the phone
 * and it is queued, so the capture screen opens at once and its photos queue
 * behind it. Sessions and photos waiting to sync are listed here.
 */

interface Props {
  projectId: string
  canManage: boolean
}

async function call(path: string, init: { method: string; body?: unknown }) {
  const headers = await authHeaders()
  if (!headers) throw new Error('Your session expired. Sign in again.')
  const res = await fetch(path, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { ok: res.ok, status: res.status, body }
}

/**
 * Authenticated image loading: the API wants a bearer header, which an <img>
 * cannot send, so images are fetched (six at a time) into object URLs.
 */
function useImages(ids: string[], size: 'thumb' | 'full') {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const started = useRef(new Set<string>())
  const made = useRef<string[]>([])
  const key = ids.join(',')

  useEffect(() => {
    let cancelled = false
    const todo = ids.filter((id) => !started.current.has(id))
    todo.forEach((id) => started.current.add(id))
    let next = 0
    const worker = async () => {
      while (!cancelled && next < todo.length) {
        const id = todo[next++]!
        try {
          const headers = await authHeaders()
          if (!headers) return
          const res = await fetch(`/api/photo/${id}?size=${size}`, {
            headers: { Authorization: headers.Authorization },
          })
          if (!res.ok) {
            started.current.delete(id)
            continue
          }
          const url = URL.createObjectURL(await res.blob())
          made.current.push(url)
          if (!cancelled) setUrls((u) => ({ ...u, [id]: url }))
        } catch {
          started.current.delete(id)
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the id list
  }, [key, size])

  useEffect(
    () => () => {
      made.current.forEach((u) => URL.revokeObjectURL(u))
    },
    [],
  )
  return urls
}

export default function PhotoBoard({ projectId, canManage }: Props) {
  const router = useRouter()
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [phaseFilter, setPhaseFilter] = useState<string>('')
  const [kindFilter, setKindFilter] = useState<PhotoSessionKind | ''>('')
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [viewing, setViewing] = useState<PhotoRow | null>(null)
  const [comparing, setComparing] = useState(false)
  const [sharing, setSharing] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await call(`/api/project/${projectId}/photos`, { method: 'GET' })
      if (!r.ok) throw new Error((r.body.error as string) ?? 'Could not load photos.')
      setBoard(r.body as unknown as Board)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load photos.')
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])
  useLanded(projectId, load)

  const snap = useSyncQueue()
  const pendingSessions = snap.items.filter(
    (i) => i.projectId === projectId && i.kind === 'photo_session',
  )
  const pendingPhotos = snap.items.filter((i) => i.projectId === projectId && i.kind === 'photo')

  const groups = useMemo(
    () =>
      board ? groupTimeline(board, { phaseId: phaseFilter || null, kind: kindFilter || null }) : [],
    [board, phaseFilter, kindFilter],
  )
  const visibleIds = useMemo(
    () => groups.flatMap((g) => g.sessions.flatMap((s) => s.photos.map((p) => p.id))),
    [groups],
  )
  const thumbs = useImages(visibleIds, 'thumb')
  const photoById = useMemo(
    () => new Map((board?.photos ?? []).map((p) => [p.id, p] as const)),
    [board],
  )

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))

  if (error && !board) return <p className="error-msg">{error}</p>
  if (!board) return <p className="field-hint">Loading photos…</p>

  return (
    <div className="pb">
      {error && <p className="error-msg">{error}</p>}

      {(pendingSessions.length > 0 || pendingPhotos.length > 0) && (
        <div className="offline-pending" data-testid="pending-photos">
          <strong>
            {pendingPhotos.length} photo{pendingPhotos.length === 1 ? '' : 's'} on this phone,
            waiting to sync
          </strong>
          {pendingSessions.length > 0 && (
            <ul>
              {pendingSessions.map((i) => (
                <li key={i.id}>
                  <Link href={`/projects/${projectId}/photos/${i.id}`}>{i.label}</Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {board.phases.length === 0 ? (
        <p className="field-hint">
          Photos are filed by phase. Add this project&apos;s phases on the Phases &amp; hours tab
          first.
        </p>
      ) : (
        <StartSession
          projectId={projectId}
          board={board}
          onStarted={(id) => void router.push(`/projects/${projectId}/photos/${id}`)}
        />
      )}

      {board.photos.length > 0 && (
        <div className="pb-toolbar">
          <select
            aria-label="Filter by phase"
            value={phaseFilter}
            onChange={(e) => setPhaseFilter(e.target.value)}
          >
            <option value="">All phases</option>
            {board.phases.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by kind"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as PhotoSessionKind | '')}
          >
            <option value="">All kinds</option>
            {PHOTO_SESSION_KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={selecting ? 'btn-primary' : 'btn-secondary'}
            onClick={() => {
              setSelecting(!selecting)
              setSelected([])
            }}
          >
            {selecting ? 'Done selecting' : 'Select'}
          </button>
        </div>
      )}

      {selecting && (
        <div className="pb-selbar" role="status">
          <span>{selected.length} selected</span>
          <button
            type="button"
            className="btn-secondary"
            disabled={selected.length !== 2}
            onClick={() => setComparing(true)}
          >
            Before / after
          </button>
          {canManage && (
            <button
              type="button"
              className="btn-primary"
              disabled={selected.length === 0}
              onClick={() => setSharing(true)}
            >
              Share with client
            </button>
          )}
        </div>
      )}

      {groups.length === 0 && board.photos.length > 0 && (
        <p className="field-hint">No photos match these filters.</p>
      )}

      {groups.map((g) => (
        <section key={g.phase.id} className="pb-phase">
          <h3 className="pb-phase-name">{g.phase.name}</h3>
          {g.sessions.map(({ session, photos }) => {
            const list = checklistForPhase(board.checklist, g.phase.name)
            const progress = checklistProgress(list, photos)
            return (
              <div key={session.id} className="pb-session">
                <div className="pb-session-head">
                  <span className={`pb-kind pb-kind--${session.kind}`}>
                    {kindLabel(session.kind)}
                  </span>
                  <span>{formatDateStable(session.started_at)}</span>
                  <span className="field-hint">
                    {photos.length} photo{photos.length === 1 ? '' : 's'}
                    {progress.total > 0 && ` · shots ${progress.done}/${progress.total}`}
                  </span>
                  <a
                    className="pb-add"
                    href={`/projects/${projectId}/photos/${session.id}`}
                    onClick={(e) => {
                      e.preventDefault()
                      void router.push(`/projects/${projectId}/photos/${session.id}`)
                    }}
                  >
                    + Photos
                  </a>
                </div>
                {(session.notes || session.weather_note) && (
                  <p className="pb-notes">
                    {session.weather_note && <span>☁ {session.weather_note} </span>}
                    {session.notes}
                  </p>
                )}
                <ul className="pb-grid">
                  {photos.map((p) => {
                    const sel = selected.includes(p.id)
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          className={`pb-thumb${sel ? ' pb-thumb--sel' : ''}`}
                          aria-pressed={selecting ? sel : undefined}
                          aria-label={p.caption ?? p.checklist_label ?? 'Photo'}
                          onClick={() => (selecting ? toggle(p.id) : setViewing(p))}
                        >
                          {thumbs[p.id] ? (
                            // eslint-disable-next-line @next/next/no-img-element -- blob URL
                            <img src={thumbs[p.id]} alt="" />
                          ) : (
                            <span className="pb-thumb-ph" />
                          )}
                          {p.internal_only && <span className="pb-badge">Internal</span>}
                          {sel && <span className="pb-check">✓</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}
        </section>
      ))}

      <SharedSets board={board} canManage={canManage} onChanged={load} />

      {viewing && (
        <PhotoViewer
          photo={viewing}
          canManage={canManage}
          onClose={() => setViewing(null)}
          onChanged={async () => {
            setViewing(null)
            await load()
          }}
        />
      )}
      {comparing && selected.length === 2 && (
        <Compare
          a={photoById.get(selected[0]!)!}
          b={photoById.get(selected[1]!)!}
          onClose={() => setComparing(false)}
        />
      )}
      {sharing && (
        <ShareDialog
          projectId={projectId}
          photos={selected.map((id) => photoById.get(id)).filter((p): p is PhotoRow => !!p)}
          onClose={() => setSharing(false)}
          onCreated={async () => {
            setSelecting(false)
            setSelected([])
            await load()
          }}
        />
      )}
    </div>
  )
}

function StartSession({
  projectId,
  board,
  onStarted,
}: {
  projectId: string
  board: Board
  onStarted: (sessionId: string) => void
}) {
  const [phaseId, setPhaseId] = useState(board.phases[0]?.id ?? '')
  const [kind, setKind] = useState<PhotoSessionKind>('progress')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [gate, setGate] = useState<Gate | null>(null)
  const online = useOnline()
  // One id per session, made here: a retry or the offline queue reuses it.
  const sessionId = useRef<string>('')
  useEffect(() => {
    sessionId.current = ''
  }, [phaseId, kind])

  const startOffline = async () => {
    const auth = await currentAuth()
    if (!auth) throw new Error('Sign in again to keep working offline.')
    const id = sessionId.current
    const phaseName = board.phases.find((p) => p.id === phaseId)?.name ?? 'phase'
    await enqueue({
      // The queue item shares the session's id, so its photos can wait on it.
      id,
      kind: 'photo_session',
      userId: auth.userId,
      projectId,
      label: `Photo session · ${phaseName} · ${kindLabel(kind)}`,
      request: {
        method: 'POST',
        url: `/api/project/${projectId}/photos`,
        body: {
          id,
          phase_id: phaseId,
          kind,
          started_at: new Date().toISOString(),
          captured_offline: true,
          work_gate_offline: true,
        },
      },
    })
    sessionId.current = ''
    onStarted(id)
  }

  const start = async (ack: boolean) => {
    setBusy(true)
    setError(null)
    if (!sessionId.current) sessionId.current = crypto.randomUUID()
    try {
      if (!online) {
        await startOffline()
        return
      }
      let r: Awaited<ReturnType<typeof call>>
      try {
        r = await call(`/api/project/${projectId}/photos`, {
          method: 'POST',
          body: {
            id: sessionId.current,
            phase_id: phaseId,
            kind,
            work_gate_acknowledged: ack || undefined,
          },
        })
      } catch (err) {
        // No answer at all: the signal dropped. Keep going on the phone.
        if (err instanceof TypeError) {
          await startOffline()
          return
        }
        throw err
      }
      if (r.status === 409 && Array.isArray(r.body.work_gate)) {
        setGate({
          unsigned: r.body.work_gate as UnsignedChangeOrder[],
          retry: async () => {
            setGate(null)
            await start(true)
          },
        })
        return
      }
      if (!r.ok) throw new Error((r.body.error as string) ?? 'Could not start.')
      sessionId.current = ''
      onStarted(r.body.id as string)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pb-start">
      <label className="pb-field">
        <span>Phase</span>
        <select value={phaseId} onChange={(e) => setPhaseId(e.target.value)}>
          {board.phases.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="pb-field">
        <span>Kind</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as PhotoSessionKind)}>
          {PHOTO_SESSION_KINDS.map((k) => (
            <option key={k} value={k}>
              {kindLabel(k)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="pb-start-btn"
        disabled={busy || !phaseId}
        onClick={() => void start(false)}
      >
        {busy ? 'Starting…' : '📷 Take photos'}
      </button>
      {error && <p className="error-msg">{error}</p>}
      {gate && <GateDialog gate={gate} onCancel={() => setGate(null)} />}
    </div>
  )
}

function PhotoViewer({
  photo,
  canManage,
  onClose,
  onChanged,
}: {
  photo: PhotoRow
  canManage: boolean
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const full = useImages([photo.id], 'full')
  const [caption, setCaption] = useState(photo.caption ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const patch = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    const r = await call(`/api/photo/${photo.id}`, { method: 'PATCH', body })
    setBusy(false)
    if (!r.ok) return setError((r.body.error as string) ?? 'Could not save.')
    await onChanged()
  }

  return (
    <div className="pb-modal" role="dialog" aria-label="Photo">
      <div className="pb-modal-inner">
        {full[photo.id] ? (
          // eslint-disable-next-line @next/next/no-img-element -- blob URL
          <img className="pb-full" src={full[photo.id]} alt={photo.caption ?? ''} />
        ) : (
          <p className="field-hint">Loading…</p>
        )}
        <p className="field-hint">
          Taken {new Date(photo.captured_at).toLocaleString()}
          {photo.checklist_label && ` · ${photo.checklist_label}`}
          {photo.has_location && ' · location recorded (not shared unless you choose)'}
        </p>
        <p className="field-hint pb-hash">sha256 {photo.sha256.slice(0, 16)}…</p>
        <label className="pb-field">
          <span>Caption</span>
          <input value={caption} maxLength={1000} onChange={(e) => setCaption(e.target.value)} />
        </label>
        {error && <p className="error-msg">{error}</p>}
        <div className="pb-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={busy || caption === (photo.caption ?? '')}
            onClick={() => void patch({ caption })}
          >
            Save caption
          </button>
          {canManage && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void patch({ internal_only: !photo.internal_only })}
            >
              {photo.internal_only ? 'Allow sharing' : 'Mark internal'}
            </button>
          )}
          {canManage && (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm('Delete this photo from the timeline?')) return
                setBusy(true)
                const r = await call(`/api/photo/${photo.id}`, { method: 'DELETE' })
                setBusy(false)
                if (!r.ok) return setError((r.body.error as string) ?? 'Could not delete.')
                await onChanged()
              }}
            >
              Delete
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

function Compare({ a, b, onClose }: { a: PhotoRow; b: PhotoRow; onClose: () => void }) {
  // Earlier capture on the left: "before" is whichever came first.
  const [first, second] =
    new Date(a.captured_at).getTime() <= new Date(b.captured_at).getTime() ? [a, b] : [b, a]
  const full = useImages([first.id, second.id], 'full')
  return (
    <div className="pb-modal" role="dialog" aria-label="Before and after">
      <div className="pb-modal-inner pb-modal-inner--wide">
        <div className="pb-compare">
          {[first, second].map((p, i) => (
            <figure key={p.id}>
              {full[p.id] ? (
                // eslint-disable-next-line @next/next/no-img-element -- blob URL
                <img src={full[p.id]} alt={i === 0 ? 'Before' : 'After'} />
              ) : (
                <span className="pb-thumb-ph" />
              )}
              <figcaption>
                <strong>{i === 0 ? 'Before' : 'After'}</strong> ·{' '}
                {new Date(p.captured_at).toLocaleDateString()}
                {p.caption && ` · ${p.caption}`}
              </figcaption>
            </figure>
          ))}
        </div>
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}

function ShareDialog({
  projectId,
  photos,
  onClose,
  onCreated,
}: {
  projectId: string
  photos: PhotoRow[]
  onClose: () => void
  onCreated: () => Promise<void>
}) {
  const internal = photos.filter((p) => p.internal_only)
  const [title, setTitle] = useState('Project photos')
  const [includeInternal, setIncludeInternal] = useState(false)
  const [includeLocation, setIncludeLocation] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [url, setUrl] = useState<string | null>(null)

  const ids = includeInternal
    ? photos.map((p) => p.id)
    : photos.filter((p) => !p.internal_only).map((p) => p.id)

  const create = async () => {
    setBusy(true)
    setError(null)
    const r = await call(`/api/project/${projectId}/photo-sets`, {
      method: 'POST',
      body: {
        title,
        photo_ids: ids,
        allow_internal_ids: includeInternal ? internal.map((p) => p.id) : [],
        include_location: includeLocation,
      },
    })
    setBusy(false)
    if (!r.ok) return setError((r.body.error as string) ?? 'Could not create the link.')
    setUrl(r.body.shareUrl as string)
    await onCreated()
  }

  return (
    <div className="pb-modal" role="dialog" aria-label="Share photos">
      <div className="pb-modal-inner">
        <h3>Share with client</h3>
        {url ? (
          <>
            <p className="field-hint">
              This link shows exactly these photos. Copy it now — it is not shown again. You can
              revoke it any time.
            </p>
            <input className="pb-url" readOnly value={url} onFocus={(e) => e.target.select()} />
            <div className="pb-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => void navigator.clipboard?.writeText(url)}
              >
                Copy link
              </button>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="pb-field">
              <span>Title</span>
              <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <p className="field-hint">
              {ids.length} photo{ids.length === 1 ? '' : 's'} will be shared.
            </p>
            {internal.length > 0 && (
              <label className="pb-check-row pb-warn">
                <input
                  type="checkbox"
                  checked={includeInternal}
                  onChange={(e) => setIncludeInternal(e.target.checked)}
                />
                <span>
                  Also include {internal.length} internal-only photo
                  {internal.length === 1 ? '' : 's'} (issues / hidden conditions). Left out unless
                  you tick this.
                </span>
              </label>
            )}
            <label className="pb-check-row">
              <input
                type="checkbox"
                checked={includeLocation}
                onChange={(e) => setIncludeLocation(e.target.checked)}
              />
              <span>Show where each photo was taken (GPS). Off by default.</span>
            </label>
            {error && <p className="error-msg">{error}</p>}
            <div className="pb-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={busy || ids.length === 0 || !title.trim()}
                onClick={() => void create()}
              >
                {busy ? 'Creating…' : 'Create link'}
              </button>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function SharedSets({
  board,
  canManage,
  onChanged,
}: {
  board: Board
  canManage: boolean
  onChanged: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(null)
  if (board.sets.length === 0) return null
  return (
    <section className="pb-sets">
      <h3 className="pb-phase-name">Shared with client</h3>
      {error && <p className="error-msg">{error}</p>}
      <ul>
        {board.sets.map((s) => {
          const live =
            s.link && !s.link.revoked_at && new Date(s.link.expires_at).getTime() > Date.now()
          return (
            <li key={s.id} className="pb-set">
              <div>
                <strong>{s.title}</strong> · {s.photo_count} photo{s.photo_count === 1 ? '' : 's'}
                {s.include_location && ' · with location'}
              </div>
              <div className="field-hint">
                {s.link?.revoked_at
                  ? 'Revoked'
                  : live
                    ? `Active until ${formatDateStable(s.link!.expires_at)}`
                    : 'Expired'}
                {s.link && ` · ${s.link.view_count} view${s.link.view_count === 1 ? '' : 's'}`}
              </div>
              {canManage && live && s.link && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    if (
                      !window.confirm(
                        'Revoke this link? The client will no longer see these photos.',
                      )
                    )
                      return
                    const r = await call(`/api/share/${s.link!.id}/revoke`, { method: 'POST' })
                    if (!r.ok) return setError((r.body.error as string) ?? 'Could not revoke.')
                    await onChanged()
                  }}
                >
                  Revoke link
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
