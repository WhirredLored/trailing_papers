import { useCallback, useEffect, useState } from 'react'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'
import SignaturePad, { type SignatureValue } from '@/components/SignaturePad'
import {
  COUNTERSIGN_INTENT_STATEMENT,
  ESIGN_CONSENT_TEXT,
  ESIGN_CONSENT_VERSION,
} from '@/lib/esign'
import NeedsSignal from '@/components/NeedsSignal'

/**
 * Signatures on an issued document, for staff (C11).
 *
 * Shows who signed, when, from where, and the audit trail — and re-verifies the
 * evidence every time it loads: the stored PDF is re-hashed and each signature's
 * frozen hash compared. A mismatch is shown as a warning that cannot be missed,
 * because a tampered record that looks fine is worse than none.
 *
 * Owners and admins countersign here through the same consent → review → sign
 * steps the client goes through, producing the fully executed copy.
 */

interface Report {
  document: { id: string; number_text: string; sha256: string }
  storedBytesMatch: boolean
  storedBytesError: string | null
  signatures: Array<{ signature: Tables<'signature'>; recordMatches: boolean }>
  signedCopies: Array<{
    id: string
    number_text: string
    version: number
    sha256: string
    generated_at: string
    storedBytesMatch: boolean
  }>
  tampered: boolean
  events: Tables<'audit_event'>[]
}

interface Props {
  documentId: string
  isOwnerOrAdmin: boolean
  defaultSignerName?: string | null
  /** Called after a countersignature, so the page can reload estimate status. */
  onChanged?: () => void
}

const EVENT_LABELS: Record<string, string> = {
  'signing.consent_accepted': 'Accepted electronic records consent',
  'signing.document_reviewed': 'Reviewed the document',
  'signature.signed': 'Signed',
  'signature.countersigned': 'Countersigned',
  'document.signed_copy_generated': 'Signed copy generated',
  'email.sent': 'Signed copy emailed',
  'email.failed': 'Email of signed copy FAILED',
  'email.not_configured': 'Email not sent — provider not configured',
}

function when(iso: string): string {
  return new Date(iso).toLocaleString()
}

export default function SignaturePanel({
  documentId,
  isOwnerOrAdmin,
  defaultSignerName,
  onChanged,
}: Props) {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [showLog, setShowLog] = useState(false)

  // Countersign flow.
  const [counterOpen, setCounterOpen] = useState(false)
  const [consentChecked, setConsentChecked] = useState(false)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [signerName, setSignerName] = useState(defaultSignerName ?? '')
  const [signature, setSignature] = useState<SignatureValue>(null)
  const onSignature = useCallback((v: SignatureValue) => setSignature(v), [])

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/document/${documentId}/signatures`, { headers })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Could not load signatures.')
      return
    }
    setReport(await res.json())
  }, [documentId])

  useEffect(() => {
    void load()
  }, [load])

  async function post(body: Record<string, unknown>) {
    const headers = await authHeaders()
    if (!headers) throw new Error('Your session expired. Sign in again.')
    const res = await fetch(`/api/document/${documentId}/signatures`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    const payload = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(payload.error ?? 'Request failed.')
    return payload
  }

  async function run(action: () => Promise<void>) {
    if (!navigator.onLine) {
      setError('You are offline. Signing needs a connection — nothing was signed.')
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

  async function openPdf(id: string, filename: string, download = false) {
    const headers = await authHeaders()
    if (!headers) return false
    const res = await fetch(`/api/document/${id}`, {
      headers: { Authorization: headers.Authorization },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Could not fetch the PDF.')
      return false
    }
    const url = URL.createObjectURL(await res.blob())
    if (download) {
      const a = window.document.createElement('a')
      a.href = url
      a.download = `${filename}.pdf`
      a.click()
    } else {
      window.open(url, '_blank', 'noopener')
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return true
  }

  if (error && !report) return <div className="sig-panel sig-tamper">{error}</div>
  if (!report) return null

  const client = report.signatures.find((s) => s.signature.signer_role === 'client')
  const contractor = report.signatures.find((s) => s.signature.signer_role === 'contractor')

  if (!client) {
    return (
      <div className="sig-panel">
        <h3>Signatures</h3>
        <p className="field-hint">
          Not signed yet. Share the link above — the client signs from the same page, with no
          account.
        </p>
      </div>
    )
  }

  return (
    <div className="sig-panel">
      <NeedsSignal>
        <h3>Signatures</h3>

        {report.tampered ? (
          <div className="sig-tamper" role="alert">
            <strong>Warning: this signed record does not verify.</strong>
            <ul>
              {!report.storedBytesMatch && (
                <li>
                  The stored {report.document.number_text} PDF no longer matches the fingerprint
                  recorded when it was issued and signed. {report.storedBytesError}
                </li>
              )}
              {report.signatures
                .filter((s) => !s.recordMatches)
                .map((s) => (
                  <li key={s.signature.id}>
                    {s.signature.signer_name}’s signature was made against fingerprint{' '}
                    {s.signature.document_sha256}, but the document record now says{' '}
                    {report.document.sha256}.
                  </li>
                ))}
              {report.signedCopies
                .filter((c) => !c.storedBytesMatch)
                .map((c) => (
                  <li key={c.id}>
                    Signed copy {c.number_text} no longer matches its recorded fingerprint.
                  </li>
                ))}
            </ul>
            Do not rely on this document until it has been investigated.
          </div>
        ) : (
          <p className="sig-ok">
            ✓ Verified: the stored document and every signed copy match their recorded fingerprints.
          </p>
        )}

        {report.signatures.map(({ signature: s }) => {
          const audit = (s.audit_json ?? {}) as Record<string, unknown>
          return (
            <div key={s.id} className="sig-row">
              <strong>{s.signer_role === 'client' ? 'Client' : 'Contractor'}:</strong>{' '}
              {s.signer_name} &lt;{s.signer_email}&gt;
              <dl>
                <dt>Signed</dt>
                <dd>
                  {when(s.signed_at)}
                  {typeof audit.time_zone === 'string' ? ` (signer zone ${audit.time_zone})` : ''}
                </dd>
                <dt>Method</dt>
                <dd>{s.method === 'drawn' ? 'Drawn' : `Typed: “${s.typed_name}”`}</dd>
                <dt>IP / device</dt>
                <dd>
                  {s.ip ? String(s.ip) : '—'} · {s.user_agent ?? '—'}
                </dd>
                <dt>Consent</dt>
                <dd>
                  {s.consent_shown_version}, accepted {when(s.consent_accepted_at)}
                </dd>
                <dt>Hash at signing</dt>
                <dd>
                  <code>{s.document_sha256}</code>
                </dd>
              </dl>
            </div>
          )
        })}

        <div className="sig-row">
          <strong>Signed copies</strong>
          {report.signedCopies.length === 0 ? (
            <p className="field-hint">
              The signed copy has not been generated yet.{' '}
              {isOwnerOrAdmin && (
                <button
                  type="button"
                  className="btn-link"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await post({ step: 'regenerate' })
                      await load()
                    })
                  }
                >
                  Generate it now
                </button>
              )}
            </p>
          ) : (
            report.signedCopies.map((c) => (
              <div key={c.id} className="est-document-actions">
                <span>
                  {c.number_text} — {c.version === 2 ? 'fully executed' : 'client signed'}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => openPdf(c.id, c.number_text)}
                >
                  View
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => openPdf(c.id, c.number_text, true)}
                >
                  Download
                </button>
              </div>
            ))
          )}
        </div>

        {!contractor && isOwnerOrAdmin && !report.tampered && (
          <div className="sig-row">
            {!counterOpen ? (
              <button type="button" className="btn-primary" onClick={() => setCounterOpen(true)}>
                Countersign
              </button>
            ) : (
              <div>
                <strong>Countersign {report.document.number_text}</strong>
                <details className="field-hint">
                  <summary>Electronic records consent ({ESIGN_CONSENT_VERSION})</summary>
                  {ESIGN_CONSENT_TEXT.split('\n\n').map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </details>
                <label className="sign-check">
                  <input
                    type="checkbox"
                    checked={consentChecked}
                    disabled={Boolean(sessionId)}
                    onChange={(e) => setConsentChecked(e.target.checked)}
                  />
                  <span>I agree to use electronic records and signatures for this document.</span>
                </label>
                {!sessionId ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!consentChecked || busy}
                    onClick={() =>
                      run(async () => {
                        const r = await post({ step: 'consent' })
                        setSessionId(r.sessionId)
                      })
                    }
                  >
                    Continue
                  </button>
                ) : !reviewed ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const opened = await openPdf(
                          report.document.id,
                          report.document.number_text,
                        )
                        if (!opened) return
                        await post({ step: 'review', sessionId })
                        setReviewed(true)
                      })
                    }
                  >
                    Open {report.document.number_text} to review
                  </button>
                ) : (
                  <>
                    <label className="field-label" htmlFor="countersign-name">
                      Your full name
                    </label>
                    <input
                      id="countersign-name"
                      className="field-input"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                      maxLength={200}
                    />
                    <SignaturePad
                      defaultTypedName={signerName}
                      disabled={busy}
                      onChange={onSignature}
                    />
                    <div className="sign-intent">
                      <p className="sign-intent-text">{COUNTERSIGN_INTENT_STATEMENT}</p>
                      <button
                        type="button"
                        className="btn-sign btn-sign--block"
                        disabled={busy || !signature || !signerName.trim()}
                        onClick={() =>
                          run(async () => {
                            if (!signature) return
                            await post({
                              step: 'sign',
                              sessionId,
                              signerName: signerName.trim(),
                              method: signature.method,
                              typedName: signature.typedName,
                              imageDataUrl: signature.imageDataUrl,
                              tzOffsetMinutes: -new Date().getTimezoneOffset(),
                              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
                            })
                            setCounterOpen(false)
                            await load()
                            onChanged?.()
                          })
                        }
                      >
                        {busy ? 'Signing…' : 'Countersign'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {error && <div className="sign-error">{error}</div>}

        <button type="button" className="btn-link" onClick={() => setShowLog((v) => !v)}>
          {showLog ? 'Hide audit trail' : `Audit trail (${report.events.length})`}
        </button>
        {showLog && (
          <ol className="sig-events">
            {report.events.map((e) => (
              <li key={e.id}>
                {when(e.occurred_at)} — {EVENT_LABELS[e.action] ?? e.action}
                {e.actor_label && e.actor_label !== 'system' ? ` · ${e.actor_label}` : ''}
                {e.ip ? ` · ${String(e.ip)}` : ''}
              </li>
            ))}
          </ol>
        )}
      </NeedsSignal>
    </div>
  )
}
