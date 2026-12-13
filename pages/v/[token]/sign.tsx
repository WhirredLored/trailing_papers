import { useCallback, useEffect, useRef, useState } from 'react'
import type { GetServerSideProps } from 'next'
import Head from 'next/head'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { resolveShareLink, type ClientDocumentPayload } from '@/lib/share-server'
import { loadSigningState, type SigningAvailability } from '@/lib/signature-server'
import ClientDocumentBody from '@/components/ClientDocumentBody'
import SignaturePad, { type SignatureValue } from '@/components/SignaturePad'
import { formatDateStable } from '@/lib/dates'
import {
  ESIGN_CONSENT_TEXT,
  ESIGN_CONSENT_VERSION,
  INTENT_STATEMENT,
  SIGNER_NAME_MAX,
  isPlausibleEmail,
} from '@/lib/esign'

/**
 * Client signing flow (C11) — consent, review, sign, confirm.
 *
 * A separate page from the zero-JS viewer at /v/[token]: drawing a signature
 * and proving the document was scrolled both need JavaScript, and the viewer's
 * "no script at all on bad LTE" property is worth keeping for the far more
 * common case of a client just reading. The viewer links here.
 *
 * Every step is enforced server-side (pages/api/v/[token]/sign.ts); this page
 * only drives them. Signing requires a connection and says so (Law 6) rather
 * than queueing.
 */

interface Props {
  active: boolean
  inactiveMessage: string | null
  document: ClientDocumentPayload | null
  availability: SigningAvailability
  reason: string | null
  signedAt: string | null
  signerName: string | null
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const token = typeof context.params?.token === 'string' ? context.params.token : ''
  const inactive = (message: string): { props: Props } => ({
    props: {
      active: false,
      inactiveMessage: message,
      document: null,
      availability: 'unavailable',
      reason: null,
      signedAt: null,
      signerName: null,
    },
  })
  if (!token) return inactive('This link is not valid.')

  const forwarded = context.req.headers['x-forwarded-for']
  const ip =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : null) ||
    context.req.socket?.remoteAddress ||
    null

  const db = getServiceRoleClient()
  const result = await resolveShareLink(db, token, {
    ip,
    userAgent: context.req.headers['user-agent'] ?? null,
    referer: context.req.headers['referer'] ?? null,
  })
  if (!result.ok) {
    return inactive(
      result.status === 'revoked'
        ? 'This link has been revoked. Contact the contractor for a new one.'
        : result.status === 'expired'
          ? 'This link has expired. Contact the contractor for a new one.'
          : 'This link is no longer active.',
    )
  }

  const state = await loadSigningState(db, {
    companyId: result.companyId,
    documentId: result.documentId,
  })
  return {
    props: {
      active: true,
      inactiveMessage: null,
      document: result.document,
      availability: state?.availability ?? 'unavailable',
      reason: state?.reason ?? null,
      signedAt: state?.clientSignature?.signed_at ?? null,
      signerName: state?.clientSignature?.signer_name ?? null,
    },
  }
}

type Step = 'consent' | 'review' | 'sign' | 'done'

interface DoneInfo {
  signedAt: string
  signerName: string
  signerEmail: string
  signedCopyNumber: string | null
  signedCopySha256: string | null
  email: 'sent' | 'not_configured' | 'failed'
}

function useOnline(): boolean {
  const [online, setOnline] = useState(true)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}

async function post<T>(token: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/api/v/${token}/sign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(payload.error ?? `Request failed (${response.status}).`)
  return payload
}

export default function SignPage(props: Props) {
  const online = useOnline()

  if (!props.active || !props.document) {
    return (
      <Shell title="Signing unavailable" companyName={null}>
        <main className="sign-card">
          <h1>Signing unavailable</h1>
          <p>{props.inactiveMessage}</p>
        </main>
      </Shell>
    )
  }

  const document = props.document
  const token = document.rawToken

  if (props.availability === 'signed') {
    return (
      <Shell
        title={`Signed — ${document.documentNumber}`}
        companyName={document.letterhead.companyName}
      >
        <main className="sign-card">
          <h1>Already signed</h1>
          <p>
            {document.documentNumber} was signed{props.signerName ? ` by ${props.signerName}` : ''}
            {props.signedAt ? ` on ${formatDateStable(props.signedAt)}` : ''}.
          </p>
          <SignedCopyLinks token={token} />
        </main>
      </Shell>
    )
  }

  if (props.availability !== 'available') {
    return (
      <Shell title={`${document.documentNumber}`} companyName={document.letterhead.companyName}>
        <main className="sign-card">
          <h1>This document can’t be signed online</h1>
          <p>{props.reason ?? 'Contact the contractor for help.'}</p>
          <p>
            <a href={`/v/${token}`}>Back to the document</a>
          </p>
        </main>
      </Shell>
    )
  }

  return <SigningFlow document={document} online={online} />
}

function SigningFlow({ document, online }: { document: ClientDocumentPayload; online: boolean }) {
  const token = document.rawToken
  const [step, setStep] = useState<Step>('consent')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [consentChecked, setConsentChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<DoneInfo | null>(null)

  // Review tracking.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const [reachedEnd, setReachedEnd] = useState(false)
  const maxScroll = useRef(0)
  const reviewStarted = useRef<number>(0)

  // Signer details.
  const defaultName =
    document.client.lines[0] && document.client.lines[0] !== '—' ? document.client.lines[0] : ''
  const defaultEmail = document.client.lines.find((l) => l.includes('@')) ?? ''
  const [signerName, setSignerName] = useState(defaultName)
  const [signerEmail, setSignerEmail] = useState(defaultEmail)
  const [signature, setSignature] = useState<SignatureValue>(null)
  const onSignature = useCallback((value: SignatureValue) => setSignature(value), [])

  useEffect(() => {
    if (step !== 'review') return
    reviewStarted.current = Date.now()
    const root = scrollRef.current
    const end = endRef.current
    if (!root || !end) return

    const onScroll = () => {
      const max = root.scrollHeight - root.clientHeight
      const pct = max <= 0 ? 100 : Math.round((root.scrollTop / max) * 100)
      maxScroll.current = Math.max(maxScroll.current, pct)
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    onScroll()

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          maxScroll.current = 100
          setReachedEnd(true)
        }
      },
      { root, threshold: 1 },
    )
    observer.observe(end)
    return () => {
      root.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [step])

  async function run(action: () => Promise<void>) {
    if (!navigator.onLine) {
      setError('You are offline. Signing needs an internet connection — nothing has been signed.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const acceptConsent = () =>
    run(async () => {
      const result = await post<{ sessionId: string }>(token, { step: 'consent' })
      setSessionId(result.sessionId)
      setStep('review')
      window.scrollTo({ top: 0 })
    })

  const finishReview = () =>
    run(async () => {
      await post(token, {
        step: 'review',
        sessionId,
        scrolledToEnd: reachedEnd,
        maxScrollPercent: maxScroll.current,
        msOnDocument: Date.now() - reviewStarted.current,
      })
      setStep('sign')
      window.scrollTo({ top: 0 })
    })

  const nameOk = signerName.trim().length > 0 && signerName.trim().length <= SIGNER_NAME_MAX
  const emailOk = isPlausibleEmail(signerEmail)
  const canSign = online && nameOk && emailOk && signature !== null && !busy

  const sign = () =>
    run(async () => {
      if (!signature) return
      const result = await post<DoneInfo>(token, {
        step: 'sign',
        sessionId,
        signerName: signerName.trim(),
        signerEmail: signerEmail.trim(),
        method: signature.method,
        typedName: signature.typedName,
        imageDataUrl: signature.imageDataUrl,
        tzOffsetMinutes: -new Date().getTimezoneOffset(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
      })
      setDone(result)
      setStep('done')
      window.scrollTo({ top: 0 })
    })

  const stepIndex = { consent: 1, review: 2, sign: 3, done: 4 }[step]

  return (
    <Shell title={`Sign ${document.documentNumber}`} companyName={document.letterhead.companyName}>
      {!online && (
        <div className="sign-offline" role="alert">
          You’re offline. Signing needs an internet connection and won’t be saved for later —
          reconnect to continue.
        </div>
      )}

      <ol className="sign-steps" aria-label="Signing steps">
        {['Consent', 'Review', 'Sign', 'Done'].map((label, i) => (
          <li
            key={label}
            className={`sign-step${i + 1 === stepIndex ? ' sign-step--current' : ''}${i + 1 < stepIndex ? ' sign-step--done' : ''}`}
            aria-current={i + 1 === stepIndex ? 'step' : undefined}
          >
            <span className="sign-step-num">{i + 1}</span> {label}
          </li>
        ))}
      </ol>

      {error && (
        <div className="sign-error" role="alert">
          {error}
        </div>
      )}

      {step === 'consent' && (
        <main className="sign-card">
          <h1>Before you sign {document.documentNumber}</h1>
          <div className="sign-consent-text">
            {ESIGN_CONSENT_TEXT.split('\n\n').map((para, i) =>
              i === 0 ? <h2 key={i}>{para}</h2> : <p key={i}>{para}</p>,
            )}
          </div>
          <p className="sign-meta">
            Contractor: <strong>{document.letterhead.companyName}</strong>
            {document.letterhead.phone && <> · {document.letterhead.phone}</>}
            {document.letterhead.email && <> · {document.letterhead.email}</>}
          </p>
          <label className="sign-check">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            />
            <span>I agree to use electronic records and signatures for this document.</span>
          </label>
          <p className="sign-version">Disclosure version {ESIGN_CONSENT_VERSION}</p>
          <button
            type="button"
            className="btn-sign btn-sign--block"
            disabled={!consentChecked || busy || !online}
            onClick={acceptConsent}
          >
            {busy ? 'Saving…' : 'Continue'}
          </button>
        </main>
      )}

      {step === 'review' && (
        <main className="sign-card sign-card--wide">
          <h1>Review the document</h1>
          <p>
            Scroll through the whole document. You must review it before signing. You can also{' '}
            <a href={`/api/v/${token}/pdf`} target="_blank" rel="noreferrer">
              open the PDF
            </a>
            .
          </p>
          <div
            ref={scrollRef}
            className="sign-review-scroll"
            tabIndex={0}
            aria-label="Document to review"
          >
            <div className="share-document-sheet sign-review-sheet">
              <ClientDocumentBody document={document} />
              <div ref={endRef} className="sign-review-end">
                End of {document.documentNumber}
              </div>
            </div>
          </div>
          <p className="sign-review-status" aria-live="polite">
            {reachedEnd
              ? '✓ You’ve reached the end of the document.'
              : 'Keep scrolling to the end to continue.'}
          </p>
          <button
            type="button"
            className="btn-sign btn-sign--block"
            disabled={!reachedEnd || busy || !online}
            onClick={finishReview}
          >
            {busy ? 'Saving…' : 'I’ve reviewed it — continue'}
          </button>
        </main>
      )}

      {step === 'sign' && (
        <main className="sign-card">
          <h1>Sign {document.documentNumber}</h1>
          <label className="field-label" htmlFor="signer-name">
            Full name
          </label>
          <input
            id="signer-name"
            className="field-input"
            value={signerName}
            onChange={(e) => setSignerName(e.target.value)}
            maxLength={SIGNER_NAME_MAX}
            autoComplete="name"
          />
          <label className="field-label" htmlFor="signer-email">
            Email for your signed copy
          </label>
          <input
            id="signer-email"
            className={`field-input${signerEmail && !emailOk ? ' field-input--bad' : ''}`}
            type="email"
            inputMode="email"
            value={signerEmail}
            onChange={(e) => setSignerEmail(e.target.value)}
            autoComplete="email"
          />

          <SignaturePad defaultTypedName={signerName} disabled={busy} onChange={onSignature} />

          {/* The intent statement sits immediately beside the action (ESIGN/UETA). */}
          <div className="sign-intent">
            <p className="sign-intent-text">{INTENT_STATEMENT}</p>
            <button
              type="button"
              className="btn-sign btn-sign--block"
              disabled={!canSign}
              onClick={sign}
            >
              {busy ? 'Signing…' : `Sign ${document.documentNumber}`}
            </button>
          </div>
        </main>
      )}

      {step === 'done' && done && (
        <main className="sign-card">
          <h1>Signed</h1>
          <p>
            Thank you, {done.signerName}. You signed {document.documentNumber} on{' '}
            {formatDateStable(done.signedAt)}.
          </p>
          <SignedCopyLinks token={token} />
          <p className="sign-meta">
            {done.email === 'sent'
              ? `A copy has been emailed to ${done.signerEmail}.`
              : done.email === 'failed'
                ? `We couldn’t email your copy to ${done.signerEmail}. Please download it now; the contractor has been notified in the record.`
                : `Emailing isn’t set up for this contractor yet, so please download your copy now.`}
          </p>
          {done.signedCopySha256 && (
            <p className="sign-version">
              Signed copy {done.signedCopyNumber} · SHA-256{' '}
              <code className="sign-hash">{done.signedCopySha256}</code>
            </p>
          )}
        </main>
      )}
    </Shell>
  )
}

function SignedCopyLinks({ token }: { token: string }) {
  const url = `/api/v/${token}/signed`
  return (
    <div className="sign-copy-links">
      <a href={url} target="_blank" rel="noreferrer" className="btn-sign">
        View signed copy
      </a>
      <a href={url} download className="btn-secondary">
        Download PDF
      </a>
    </div>
  )
}

function Shell({
  title,
  companyName,
  children,
}: {
  title: string
  companyName: string | null
  children: React.ReactNode
}) {
  return (
    <div className="share-view-wrapper theme-paper">
      <Head>
        <title>{`${title}${companyName ? ` — ${companyName}` : ''}`}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
      </Head>
      {companyName && (
        <header className="share-top-bar">
          <div className="share-top-bar-inner">
            <span className="share-top-contractor">{companyName}</span>
          </div>
        </header>
      )}
      <div className="sign-wrap">{children}</div>
    </div>
  )
}
