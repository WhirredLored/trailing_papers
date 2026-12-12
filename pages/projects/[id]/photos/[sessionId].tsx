import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import {
  checklistForPhase,
  checklistProgress,
  isRetryableStatus,
  kindLabel,
  retryDelayMs,
  type PhotoBoard,
  type PhotoSessionRow,
} from '@/lib/photo'

/**
 * Guided capture (C16 item 2) — one big shutter, built for a gloved thumb.
 *
 * The phone's own camera opens per shot (<input capture>): no manual camera
 * settings, and it works on every phone browser. Each photo is downscaled and
 * hashed on the phone, then goes into a queue that uploads one photo per
 * request with backoff retries. A weak connection slows the queue down; it
 * never loses a photo or blocks taking the next one. Every upload carries its
 * own id, so a retry after a dropped response cannot make a duplicate.
 *
 * The queue lives in memory: closing the tab with photos still queued loses
 * them, and the page warns before that happens. Surviving a closed tab is
 * C17's offline work.
 */

const MAX_EDGE = 2048
const THUMB_EDGE = 640
const CONCURRENCY = 2

type ItemStatus = 'preparing' | 'queued' | 'uploading' | 'waiting' | 'done' | 'failed'

interface QueueItem {
  id: string
  previewUrl: string
  status: ItemStatus
  attempts: number
  error: string | null
  checklistLabel: string | null
  payload: Record<string, unknown> | null
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.readAsDataURL(blob)
  })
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

  const [session, setSession] = useState<PhotoSessionRow | null>(null)
  const [board, setBoard] = useState<PhotoBoard | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [nextShot, setNextShot] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [weather, setWeather] = useState('')
  const [ending, setEnding] = useState(false)
  const [, setTick] = useState(0)

  const queueRef = useRef<QueueItem[]>([])
  const active = useRef(0)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const fix = useRef<GeolocationPosition | null>(null)
  const cameraInput = useRef<HTMLInputElement>(null)

  const update = useCallback((id: string, patch: Partial<QueueItem>) => {
    queueRef.current = queueRef.current.map((q) => (q.id === id ? { ...q, ...patch } : q))
    setQueue(queueRef.current)
  }, [])

  // ---- load ------------------------------------------------------------
  useEffect(() => {
    if (!projectId || !sessionId) return
    void (async () => {
      const headers = await authHeaders()
      if (!headers) return setLoadError('Your session expired. Sign in again.')
      const [s, b] = await Promise.all([
        fetch(`/api/photo-session/${sessionId}`, { headers }),
        fetch(`/api/project/${projectId}/photos`, { headers }),
      ])
      if (!s.ok) return setLoadError('Photo session not found.')
      const sess = (await s.json()) as PhotoSessionRow
      setSession(sess)
      setNotes(sess.notes ?? '')
      setWeather(sess.weather_note ?? '')
      if (b.ok) setBoard((await b.json()) as PhotoBoard)
    })()
  }, [projectId, sessionId])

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

  // ---- upload queue ----------------------------------------------------
  const pump = useCallback(() => {
    while (active.current < CONCURRENCY) {
      const item = queueRef.current.find((q) => q.status === 'queued')
      if (!item || !item.payload) return
      active.current++
      update(item.id, { status: 'uploading', attempts: item.attempts + 1 })
      void (async () => {
        let status = 0
        let message: string | null = null
        try {
          const headers = await authHeaders()
          if (!headers) {
            status = 401
            throw new Error('Your session expired. Sign in again.')
          }
          const res = await fetch(`/api/photo-session/${sessionId}/photos`, {
            method: 'POST',
            headers,
            body: JSON.stringify(item.payload),
          })
          status = res.status
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string }
            message = body.error ?? `Upload failed (${res.status}).`
          }
        } catch (err) {
          message = status !== 0 && err instanceof Error ? err.message : 'No connection.'
        }
        active.current--
        const attempts = queueRef.current.find((q) => q.id === item.id)?.attempts ?? 1
        if (status === 200 || status === 201) {
          // Bytes are on the server; drop the payload to free memory.
          update(item.id, { status: 'done', error: null, payload: null })
        } else if (isRetryableStatus(status) || /hash mismatch/.test(message ?? '')) {
          update(item.id, { status: 'waiting', error: message })
          const t = setTimeout(() => {
            timers.current.delete(t)
            if (queueRef.current.find((q) => q.id === item.id)?.status === 'waiting') {
              update(item.id, { status: 'queued' })
              pump()
            }
          }, retryDelayMs(attempts))
          timers.current.add(t)
        } else {
          update(item.id, { status: 'failed', error: message })
        }
        pump()
      })()
    }
  }, [sessionId, update])

  // Signal back: retry everything waiting right now instead of on the timer.
  useEffect(() => {
    const online = () => {
      let any = false
      queueRef.current.forEach((q) => {
        if (q.status === 'waiting') {
          any = true
          update(q.id, { status: 'queued' })
        }
      })
      if (any) pump()
    }
    window.addEventListener('online', online)
    const t = timers.current
    return () => {
      window.removeEventListener('online', online)
      t.forEach(clearTimeout)
    }
  }, [pump, update])

  const pending = queue.filter((q) => q.status !== 'done' && q.status !== 'failed').length
  useEffect(() => {
    if (pending === 0) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [pending])

  // Re-render once a second so "retrying" states stay honest.
  useEffect(() => {
    if (pending === 0) return
    const t = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [pending])

  const addFiles = useCallback(
    async (files: FileList | null, fromCamera: boolean) => {
      if (!files || files.length === 0) return
      const label = nextShot
      setNextShot(null)
      for (const file of Array.from(files)) {
        const id = crypto.randomUUID()
        const previewUrl = URL.createObjectURL(file)
        queueRef.current = [
          ...queueRef.current,
          {
            id,
            previewUrl,
            status: 'preparing',
            attempts: 0,
            error: null,
            checklistLabel: label,
            payload: null,
          },
        ]
        setQueue(queueRef.current)
        try {
          const [full, thumb] = await Promise.all([
            encode(file, MAX_EDGE, 0.82),
            encode(file, THUMB_EDGE, 0.7),
          ])
          const pos = fix.current
          // A camera shot was taken now; a gallery pick when the file was made.
          const captured = fromCamera ? new Date() : new Date(file.lastModified || Date.now())
          update(id, {
            status: 'queued',
            payload: {
              client_upload_id: id,
              photo: await toDataUrl(full),
              thumbnail: await toDataUrl(thumb),
              sha256: await sha256Hex(full),
              captured_at: captured.toISOString(),
              lat: pos?.coords.latitude ?? null,
              lon: pos?.coords.longitude ?? null,
              accuracy_m: pos?.coords.accuracy ?? null,
              checklist_label: label,
            },
          })
          pump()
        } catch (err) {
          update(id, {
            status: 'failed',
            error: err instanceof Error ? err.message : 'Could not process the photo.',
          })
        }
      }
    },
    [nextShot, pump, update],
  )

  const phaseName = useMemo(
    () => board?.phases.find((p) => p.id === session?.phase_id)?.name ?? '',
    [board, session],
  )
  const checklist = useMemo(
    () => (board ? checklistForPhase(board.checklist, phaseName) : []),
    [board, phaseName],
  )
  const savedPhotos = useMemo(
    () => (board?.photos ?? []).filter((p) => p.session_id === sessionId),
    [board, sessionId],
  )
  const progress = checklistProgress(checklist, [
    ...savedPhotos,
    ...queue.map((q) => ({ checklist_label: q.checklistLabel })),
  ])
  const done = queue.filter((q) => q.status === 'done').length
  const failed = queue.filter((q) => q.status === 'failed').length
  const total = savedPhotos.length + done

  const finish = async () => {
    setEnding(true)
    const headers = await authHeaders()
    if (headers) {
      await fetch(`/api/photo-session/${sessionId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ notes, weather_note: weather, end: true }),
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
            </div>
          </div>
        </header>

        <div className="cap-count" aria-live="polite">
          <strong>{total}</strong> photo{total === 1 ? '' : 's'} saved
          {pending > 0 && <span> · {pending} uploading</span>}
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

        {queue.length > 0 && (
          <ul className="cap-queue">
            {[...queue].reverse().map((q) => (
              <li key={q.id} className={`cap-q cap-q--${q.status}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                <img src={q.previewUrl} alt="" />
                <span className="cap-q-status">
                  {q.status === 'done'
                    ? '✓ Saved'
                    : q.status === 'uploading'
                      ? 'Uploading…'
                      : q.status === 'waiting'
                        ? `Retrying (${q.attempts})`
                        : q.status === 'failed'
                          ? 'Failed'
                          : q.status === 'preparing'
                            ? 'Preparing…'
                            : 'Queued'}
                </span>
                {q.checklistLabel && <span className="field-hint">{q.checklistLabel}</span>}
                {q.status === 'failed' && (
                  <>
                    <span className="cap-err">{q.error}</span>
                    {q.payload && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          update(q.id, { status: 'queued', error: null })
                          pump()
                        }}
                      >
                        Retry
                      </button>
                    )}
                  </>
                )}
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
            disabled={ending || pending > 0}
            onClick={() => void finish()}
          >
            {pending > 0 ? `Waiting for ${pending} upload${pending === 1 ? '' : 's'}…` : 'Done'}
          </button>
        </section>
      </main>
    </>
  )
}
