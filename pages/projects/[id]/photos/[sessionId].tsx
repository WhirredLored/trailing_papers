import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders, currentAuth } from '@/lib/supabase-browser'
import {
  checklistForPhase,
  checklistProgress,
  kindLabel,
  type PhotoBoard,
  type PhotoSessionKind,
  type PhotoSessionRow,
} from '@/lib/photo'
import { enqueue, getSnapshot, onLanded, retry } from '@/lib/offline/engine'
import { useOnline, useSyncQueue } from '@/lib/offline/hooks'
import type { QueueItem } from '@/lib/offline/queue'

/**
 * Guided capture (C16 item 2) — one big shutter, built for a gloved thumb.
 *
 * The phone's own camera opens per shot (<input capture>): no manual camera
 * settings, and it works on every phone browser. Each photo is downscaled and
 * hashed on the phone, then put in the offline queue (C17): IndexedDB, so a
 * closed tab, a dead battery or a day with no signal loses nothing. The sync
 * engine uploads one photo per request with back-off retries; a weak
 * connection slows it down and never blocks taking the next one. Every upload
 * carries its own id, so a retry after a dropped response cannot duplicate.
 *
 * A session started with no signal exists only on the phone until it syncs;
 * its photos wait for it in the queue, and this screen works the same.
 */

const MAX_EDGE = 2048
const THUMB_EDGE = 640

/** A photo still being shrunk on the phone, before it is safely queued. */
interface Preparing {
  id: string
  previewUrl: string
  checklistLabel: string | null
  error: string | null
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Downscale and re-encode as JPEG. createImageBitmap applies the EXIF
 * orientation, so a portrait shot stays portrait; the canvas writes no EXIF,
 * so the camera's GPS tags never leave the phone inside the image.
 */
async function encode(file: File, edge: number, quality: number): Promise<Blob> {
  let bitmap: ImageBitmap | HTMLImageElement
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    const url = URL.createObjectURL(file)
    try {
      bitmap = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = () => reject(new Error('This file is not an image the phone can read.'))
        img.src = url
      })
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  const w = 'naturalWidth' in bitmap ? bitmap.naturalWidth : bitmap.width
  const h = 'naturalHeight' in bitmap ? bitmap.naturalHeight : bitmap.height
  const scale = Math.min(1, edge / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process the photo.')
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  if ('close' in bitmap) bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality),
  )
  if (!blob) throw new Error('Could not process the photo.')
  return blob
}

export default function PhotoCapturePage() {
  const router = useRouter()
  const projectId = typeof router.query.id === 'string' ? router.query.id : ''
  const sessionId = typeof router.query.sessionId === 'string' ? router.query.sessionId : ''

  const online = useOnline()
  const snap = useSyncQueue()
  const [session, setSession] = useState<PhotoSessionRow | null>(null)
  const [board, setBoard] = useState<PhotoBoard | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState<Preparing[]>([])
  const [doneHere, setDoneHere] = useState<{ id: string; label: string | null }[]>([])
  const [nextShot, setNextShot] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [weather, setWeather] = useState('')
  const [loaded, setLoaded] = useState({ notes: '', weather: '' })
  const [ending, setEnding] = useState(false)
  const [, setTick] = useState(0)

  const fix = useRef<GeolocationPosition | null>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const previews = useRef(new Map<string, string>())

  // ---- load ------------------------------------------------------------
  useEffect(() => {
    if (!projectId || !sessionId) return
    void (async () => {
      const headers = await authHeaders()
      if (!headers) return setLoadError('Your session expired. Sign in again.')
      const [s, b] = await Promise.all([
        fetch(`/api/photo-session/${sessionId}`, { headers }).catch(() => null),
        fetch(`/api/project/${projectId}/photos`, { headers }).catch(() => null),
      ])
      if (b?.ok) setBoard((await b.json()) as PhotoBoard)
      let sess: PhotoSessionRow | null = s?.ok ? ((await s.json()) as PhotoSessionRow) : null
      if (!sess) {
        // Started with no signal: the session is still in the phone's queue.
        const queued = getSnapshot().items.find(
          (i) => i.id === sessionId && i.kind === 'photo_session',
        )
        if (queued) {
          const q = queued.request.body
          sess = {
            id: sessionId,
            project_id: projectId,
            phase_id: String(q.phase_id),
            kind: q.kind as PhotoSessionKind,
            started_at: String(q.started_at),
            ended_at: null,
            notes: null,
            weather_note: null,
            created_by: queued.userId,
          }
        }
      }
      if (!sess) return setLoadError('Photo session not found.')
      setSession(sess)
      setNotes(sess.notes ?? '')
      setWeather(sess.weather_note ?? '')
      setLoaded({ notes: sess.notes ?? '', weather: sess.weather_note ?? '' })
    })()
  }, [projectId, sessionId, snap.ready])

  // ---- location: best effort, recorded internally, never required ------
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        fix.current = pos
      },
      () => {
        fix.current = null
      },
      { enableHighAccuracy: true, maximumAge: 60_000, timeout: 20_000 },
    )
    return () => navigator.geolocation.clearWatch(watch)
  }, [])

  // ---- this session's photos in the queue -------------------------------
  const queued = useMemo(
    () =>
      snap.items.filter(
        (i) => i.kind === 'photo' && i.request.url === `/api/photo-session/${sessionId}/photos`,
      ),
    [snap.items, sessionId],
  )
  const sessionPending = snap.items.some((i) => i.id === sessionId)

  useEffect(
    () =>
      onLanded(({ item }) => {
        if (
          item.kind === 'photo' &&
          item.request.url === `/api/photo-session/${sessionId}/photos`
        ) {
          setDoneHere((d) =>
            d.some((x) => x.id === item.id)
              ? d
              : [
                  ...d,
                  { id: item.id, label: (item.request.body.checklist_label as string) ?? null },
                ],
          )
        }
      }),
    [sessionId],
  )

  const previewFor = (item: QueueItem): string | undefined => {
    const known = previews.current.get(item.id)
    if (known) return known
    const blob = item.blobs?.thumbnail
    if (!blob) return undefined
    const url = URL.createObjectURL(blob)
    previews.current.set(item.id, url)
    return url
  }

  useEffect(() => {
    const map = previews.current
    return () => map.forEach((u) => URL.revokeObjectURL(u))
  }, [])

  // Only a photo still being shrunk is at risk; everything queued is on disk.
  const shrinking = preparing.filter((p) => !p.error).length
  useEffect(() => {
    if (shrinking === 0) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [shrinking])

  // Re-render once a second so "retrying" states stay honest.
  useEffect(() => {
    if (queued.length === 0) return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [queued.length])

  const phaseName = useMemo(
    () => board?.phases.find((p) => p.id === session?.phase_id)?.name ?? '',
    [board, session],
  )

  const addFiles = useCallback(
    async (files: FileList | null, fromCamera: boolean) => {
      if (!files || files.length === 0) return
      // Copy the list now: the input is cleared right after this is called,
      // which empties a FileList still being read after an await.
      const picked = Array.from(files)
      const label = nextShot
      setNextShot(null)
      const auth = await currentAuth()
      if (!auth) return setLoadError('Your session expired. Sign in again.')
      for (const file of picked) {
        const id = crypto.randomUUID()
        const previewUrl = URL.createObjectURL(file)
        setPreparing((p) => [...p, { id, previewUrl, checklistLabel: label, error: null }])
        try {
          const [full, thumb] = await Promise.all([
            encode(file, MAX_EDGE, 0.82),
            encode(file, THUMB_EDGE, 0.7),
          ])
          const pos = fix.current
          // A camera shot was taken now; a gallery pick when the file was made.
          const captured = fromCamera ? new Date() : new Date(file.lastModified || Date.now())
          const waitsOnSession = getSnapshot().items.some((i) => i.id === sessionId)
          await enqueue({
            id,
            kind: 'photo',
            userId: auth.userId,
            projectId,
            label: `Photo · ${phaseName || 'phase'}${label ? ` · ${label}` : ''}`,
            deps: waitsOnSession ? [sessionId] : [],
            request: {
              method: 'POST',
              url: `/api/photo-session/${sessionId}/photos`,
              body: {
                client_upload_id: id,
                photo: { $blob: 'photo' },
                thumbnail: { $blob: 'thumbnail' },
                sha256: await sha256Hex(full),
                captured_at: captured.toISOString(),
                lat: pos?.coords.latitude ?? null,
                lon: pos?.coords.longitude ?? null,
                accuracy_m: pos?.coords.accuracy ?? null,
                checklist_label: label,
              },
            },
            blobs: { photo: full, thumbnail: thumb },
          })
          previews.current.set(id, previewUrl)
          setPreparing((p) => p.filter((x) => x.id !== id))
        } catch (err) {
          setPreparing((p) =>
            p.map((x) =>
              x.id === id
                ? {
                    ...x,
                    error: err instanceof Error ? err.message : 'Could not process the photo.',
                  }
                : x,
            ),
          )
        }
      }
    },
    [nextShot, projectId, sessionId, phaseName],
  )

  const checklist = useMemo(
    () => (board ? checklistForPhase(board.checklist, phaseName) : []),
    [board, phaseName],
  )
  const savedPhotos = useMemo(
    () => (board?.photos ?? []).filter((p) => p.session_id === sessionId),
    [board, sessionId],
  )
  const savedIds = useMemo(() => new Set(savedPhotos.map((p) => p.id)), [savedPhotos])
  const landedNew = doneHere.filter((d) => !savedIds.has(d.id))
  const progress = checklistProgress(checklist, [
    ...savedPhotos,
    ...landedNew.map((d) => ({ checklist_label: d.label })),
    ...queued.map((q) => ({ checklist_label: (q.request.body.checklist_label as string) ?? null })),
    ...preparing.map((p) => ({ checklist_label: p.checklistLabel })),
  ])
  const failed = queued.filter((q) => q.status === 'failed').length
  const pending = queued.length - failed + shrinking
  const total = savedPhotos.length + landedNew.length

  const finish = async () => {
    setEnding(true)
    const auth = await currentAuth()
    if (!auth) {
      setEnding(false)
      return setLoadError('Your session expired. Sign in again.')
    }
    // Queued, not sent: Done works the same with or without signal, and
    // never waits on uploads. Notes and weather are last-write-wins changes.
    const deps = getSnapshot().items.some((i) => i.id === sessionId) ? [sessionId] : []
    const changedAt = new Date().toISOString()
    const fields: [string, string, string][] = [
      ['notes', notes, loaded.notes],
      ['weather_note', weather, loaded.weather],
    ]
    for (const [field, value, was] of fields) {
      if (value === was) continue
      await enqueue({
        kind: 'field_write',
        userId: auth.userId,
        projectId,
        label: `${field === 'notes' ? 'Notes' : 'Weather'} · ${phaseName} photos`,
        deps,
        request: {
          method: 'POST',
          url: '/api/sync/field-write',
          body: {
            client_id: crypto.randomUUID(),
            entity: 'photo_session',
            entity_id: sessionId,
            field,
            value: value.trim() ? value : null,
            changed_at: changedAt,
          },
        },
      })
    }
    if (!session?.ended_at) {
      await enqueue({
        kind: 'session_end',
        userId: auth.userId,
        projectId,
        label: `End photo session · ${phaseName}`,
        // After its photos: the server refuses photos on an ended session.
        deps: [...deps, ...queued.map((q) => q.id)],
        request: { method: 'PATCH', url: `/api/photo-session/${sessionId}`, body: { end: true } },
      })
    }
    void router.push(`/projects/${projectId}?tab=photos`)
  }

  if (loadError) {
    return (
      <main className="crm-shell">
        <p className="error-msg">{loadError}</p>
        <Link href={`/projects/${projectId}?tab=photos`}>Back to project</Link>
      </main>
    )
  }
  if (!session) {
    return (
      <main className="crm-shell">
        <p className="settings-loading">Loading…</p>
      </main>
    )
  }

  const statusText = (q: QueueItem) =>
    q.status === 'sending'
      ? 'Uploading…'
      : q.status === 'failed'
        ? 'Failed'
        : q.status === 'waiting'
          ? online
            ? `Retrying (${q.attempts})`
            : 'On phone · no signal'
          : !online
            ? 'On phone · no signal'
            : sessionPending
              ? 'Waiting for session'
              : 'Queued'

  return (
    <>
      <Head>
        <title>Photos — {phaseName || 'session'} — PaperTrail</title>
      </Head>
      <main className="cap">
        <header className="cap-head">
          <Link href={`/projects/${projectId}?tab=photos`} className="cap-back">
            ← Project
          </Link>
          <div>
            <div className="cap-phase">{phaseName}</div>
            <div className="field-hint">
              {kindLabel(session.kind)}
              {session.ended_at ? ' · session ended' : ''}
              {sessionPending ? ' · started with no signal' : ''}
            </div>
          </div>
        </header>

        <div className="cap-count" aria-live="polite" data-testid="cap-count">
          <strong>{total}</strong> photo{total === 1 ? '' : 's'} saved
          {pending > 0 && (
            <span>
              {' '}
              · {pending} {online ? 'uploading' : 'on this phone'}
            </span>
          )}
          {failed > 0 && <span className="cap-failed"> · {failed} failed</span>}
        </div>

        <label className="cap-shutter">
          <input
            ref={cameraInput}
            type="file"
            accept="image/*"
            capture="environment"
            data-testid="camera-input"
            onChange={(e) => {
              void addFiles(e.target.files, true)
              e.target.value = ''
            }}
          />
          <span className="cap-shutter-ring" aria-hidden="true" />
          <span className="cap-shutter-label">
            {nextShot ? `Shoot: ${nextShot}` : 'Take photo'}
          </span>
        </label>

        <label className="cap-gallery">
          <input
            type="file"
            accept="image/*"
            multiple
            data-testid="gallery-input"
            onChange={(e) => {
              void addFiles(e.target.files, false)
              e.target.value = ''
            }}
          />
          Add from gallery
        </label>

        {checklist.length > 0 && (
          <section className="cap-list">
            <div className="cap-list-head">
              Shot list · {progress.done}/{progress.total}
              <span className="field-hint"> — a guide, not a requirement</span>
            </div>
            <ul>
              {checklist.map((c) => {
                const taken = progress.taken.has(c.label)
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      className={`cap-chip${taken ? ' cap-chip--done' : ''}${
                        nextShot === c.label ? ' cap-chip--next' : ''
                      }`}
                      aria-pressed={nextShot === c.label}
                      onClick={() => {
                        setNextShot(nextShot === c.label ? null : c.label)
                        if (nextShot !== c.label) cameraInput.current?.click()
                      }}
                    >
                      {taken ? '✓ ' : ''}
                      {c.label}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {(preparing.length > 0 || queued.length > 0 || landedNew.length > 0) && (
          <ul className="cap-queue">
            {[...preparing].reverse().map((p) => (
              <li key={p.id} className={`cap-q cap-q--${p.error ? 'failed' : 'preparing'}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={p.previewUrl} alt="" />
                <span className="cap-q-status">{p.error ? 'Failed' : 'Preparing…'}</span>
                {p.checklistLabel && <span className="field-hint">{p.checklistLabel}</span>}
                {p.error && <span className="cap-err">{p.error}</span>}
              </li>
            ))}
            {[...queued].reverse().map((q) => (
              <li key={q.id} className={`cap-q cap-q--${q.status}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={previewFor(q)} alt="" />
                <span className="cap-q-status">{statusText(q)}</span>
                {typeof q.request.body.checklist_label === 'string' && (
                  <span className="field-hint">{q.request.body.checklist_label}</span>
                )}
                {q.status === 'failed' && (
                  <>
                    <span className="cap-err">{q.lastError}</span>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void retry(q.id)}
                    >
                      Retry
                    </button>
                  </>
                )}
              </li>
            ))}
            {[...landedNew].reverse().map((d) => (
              <li key={d.id} className="cap-q cap-q--done">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={previews.current.get(d.id)} alt="" />
                <span className="cap-q-status">✓ Saved</span>
                {d.label && <span className="field-hint">{d.label}</span>}
              </li>
            ))}
          </ul>
        )}

        <section className="cap-notes">
          <label className="pb-field">
            <span>Weather</span>
            <input
              value={weather}
              maxLength={500}
              placeholder="e.g. 48°F, light rain"
              onChange={(e) => setWeather(e.target.value)}
            />
          </label>
          <label className="pb-field">
            <span>Notes</span>
            <textarea value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn-primary cap-finish"
            disabled={ending || shrinking > 0}
            onClick={() => void finish()}
          >
            {shrinking > 0 ? 'Preparing photos…' : 'Done'}
          </button>
          {pending > 0 && (
            <p className="field-hint">
              Photos on this phone keep syncing after you leave this screen.
            </p>
          )}
        </section>
      </main>
    </>
  )
}
