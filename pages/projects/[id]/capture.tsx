import { useEffect, useRef, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import { parseCents } from '@/lib/money'
import WorkGateBanner from '@/components/WorkGateBanner'

/**
 * Fast capture (C12 item 5) — the shortest path in the app, on purpose.
 *
 * Photo, one line, rough amount, Save: a draft change order exists on the
 * server, time-stamped, before the conversation on the driveway is over. It
 * is refined into priced lines later from the builder. The whole point is that
 * the signed path has to be faster than the verbal one.
 *
 * The photo is downscaled on the phone (longest side 1600 px, JPEG) before it
 * is sent: a 6 MB camera original on one bar of LTE is how a 30-second task
 * becomes a two-minute one.
 */

const MAX_EDGE = 1600

async function downscale(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('That file is not a photo this phone can read.'))
      el.src = url
    })
    const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * scale)
    canvas.height = Math.round(img.naturalHeight * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not process the photo.')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.8)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export default function FastCapturePage() {
  const router = useRouter()
  const projectId = typeof router.query.id === 'string' ? router.query.id : ''
  const [photo, setPhoto] = useState<string | null>(null)
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [isCredit, setIsCredit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [online, setOnline] = useState(true)
  const started = useRef<number>(0)
  const describeRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    started.current = Date.now()
    const update = () => setOnline(navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    try {
      setPhoto(await downscale(file))
      describeRef.current?.focus()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the photo.')
    }
  }

  let amountCents: number | null = null
  try {
    amountCents = amount.trim() ? Math.abs(parseCents(amount)) * (isCredit ? -1 : 1) : null
  } catch {
    amountCents = null
  }
  const canSave = online && description.trim().length > 0 && amountCents !== null && !busy

  async function save() {
    if (!canSave || amountCents === null) return
    if (!navigator.onLine) {
      setError(
        'You’re offline. A change order has to reach the office to count — nothing was saved.',
      )
      return
    }
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch('/api/change-order/capture', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          project_id: projectId,
          description: description.trim(),
          amount_cents: amountCents,
          photo,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not save the change order.')
      const seconds = Math.round((Date.now() - started.current) / 1000)
      await router.push(`/change-orders/${body.id}?captured=${seconds}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the change order.')
      setBusy(false)
    }
  }

  return (
    <>
      <Head>
        <title>Quick change order — PaperTrail</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <main className="capture-shell">
        <div className="capture-head">
          <Link href={projectId ? `/projects/${projectId}` : '/'} className="crm-back-link">
            ← Project
          </Link>
          <h1>Quick change order</h1>
          <p className="field-hint">Photo, one line, rough amount. Refine it later.</p>
        </div>

        {projectId && <WorkGateBanner projectId={projectId} context="field_capture" />}

        {!online && (
          <div className="sign-offline" role="alert">
            You’re offline. Change orders need a connection to be saved as evidence — reconnect to
            save.
          </div>
        )}

        <label className={`capture-photo${photo ? ' capture-photo--set' : ''}`}>
          <input type="file" accept="image/*" capture="environment" onChange={onPhoto} />
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local data: URL preview, not a remote asset
            <img src={photo} alt="Captured change" />
          ) : (
            <span>📷 Take photo</span>
          )}
        </label>

        <label className="field-label" htmlFor="capture-desc">
          What changed?
        </label>
        <input
          id="capture-desc"
          ref={describeRef}
          className="field-input capture-input"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. Rotted sheathing behind kitchen window"
          maxLength={200}
          enterKeyHint="next"
        />

        <label className="field-label" htmlFor="capture-amount">
          Rough amount
        </label>
        <div className="capture-amount-row">
          <div className="capture-toggle" role="group" aria-label="Add or credit">
            <button
              type="button"
              className={!isCredit ? 'capture-toggle--on' : ''}
              onClick={() => setIsCredit(false)}
              aria-pressed={!isCredit}
            >
              + Add
            </button>
            <button
              type="button"
              className={isCredit ? 'capture-toggle--on' : ''}
              onClick={() => setIsCredit(true)}
              aria-pressed={isCredit}
            >
              − Credit
            </button>
          </div>
          <input
            id="capture-amount"
            className="field-input capture-input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="$0.00"
            enterKeyHint="done"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save()
            }}
          />
        </div>

        {error && <div className="sign-error">{error}</div>}

        <button
          type="button"
          className="btn-sign btn-sign--block capture-save"
          disabled={!canSave}
          onClick={save}
        >
          {busy ? 'Saving…' : 'Save draft change order'}
        </button>
        <p className="field-hint capture-foot">
          Saved as a draft — the client sees nothing until it is issued. It shows as NOT APPROVED on
          this project until it is signed.
        </p>
      </main>
    </>
  )
}
