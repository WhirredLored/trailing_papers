import { useCallback, useEffect, useState } from 'react'
import { humanStatus } from '@/lib/labels'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, parseCents } from '@/lib/money'
import { localIsoDate } from '@/lib/invoice'
import PaymentsPanel from '@/components/PaymentsPanel'
import SharePanel from '@/components/SharePanel'
import NeedsSignal from '@/components/NeedsSignal'

/**
 * One invoice (C13): what it bills, where it leaves the contract, and the
 * actions that are allowed in its state. Issued invoices never change —
 * corrections are a void (nothing paid or credited) or a credit note, and every
 * reminder is kept.
 */

interface Detail {
  invoice: Tables<'invoice'> & { lines: Tables<'invoice_line'>[] }
  project: Tables<'project'>
  client: Tables<'client'> | null
  credits: Tables<'invoice'> | null
  creditNotes: Tables<'invoice'>[]
  reminders: Tables<'invoice_reminder'>[]
  document: Tables<'document'> | null
  role: string
  companyName: string
}

const KIND: Record<string, string> = {
  deposit: 'Deposit invoice',
  progress: 'Progress invoice',
  final: 'Final invoice',
  standalone: 'Invoice',
  credit_note: 'Credit note',
}

export default function InvoicePage() {
  const router = useRouter()
  const id = typeof router.query.id === 'string' ? router.query.id : ''
  const [d, setD] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!id) return
    const headers = await authHeaders()
    if (!headers) {
      setError('Your session expired. Sign in again.')
      return
    }
    const res = await fetch(`/api/invoice/${id}`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.error ?? 'Could not load the invoice.')
    else setD(body as Detail)
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  async function act(
    body: Record<string, unknown>,
    done: string,
    method: 'POST' | 'DELETE' = 'POST',
  ) {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch(`/api/invoice/${id}`, {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(body) : undefined,
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload.error ?? 'Request failed.')
      if (method === 'DELETE') {
        await router.push(`/projects/${d?.invoice.project_id}`)
        return
      }
      if (payload.documentError)
        setError(`Issued, but the PDF was not generated: ${payload.documentError}`)
      setMessage(done)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  async function creditNote() {
    if (!d) return
    const amount = window.prompt(
      `Credit amount (balance is ${formatCents(d.invoice.balance_cents ?? 0)}):`,
    )
    if (amount === null) return
    const reason = window.prompt('Reason for the credit (printed on the credit note):')
    if (!reason) return
    let cents: number
    try {
      cents = Math.abs(parseCents(amount))
    } catch {
      setError('Enter a dollar amount.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch('/api/invoice', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          project_id: d.invoice.project_id,
          request: { kind: 'credit_note', invoiceId: d.invoice.id, amount_cents: cents, reason },
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not draft the credit note.')
      await router.push(`/invoices/${body.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not draft the credit note.')
      setBusy(false)
    }
  }

  async function openPdf(download: boolean) {
    if (!d?.document) return
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/document/${d.document.id}`, {
      headers: { Authorization: headers.Authorization },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Could not fetch the PDF.')
      return
    }
    const url = URL.createObjectURL(await res.blob())
    if (download) {
      const a = window.document.createElement('a')
      a.href = url
      a.download = `${d.document.number_text}.pdf`
      a.click()
    } else window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  if (!d) {
    return (
      <main className="crm-shell">
        <p className={error ? 'auth-error' : 'settings-loading'}>{error ?? 'Loading…'}</p>
      </main>
    )
  }

  const inv = d.invoice
  const canManage = d.role === 'owner' || d.role === 'admin'
  const open =
    (inv.status === 'issued' || inv.status === 'partially_paid') && inv.kind !== 'credit_note'
  const isCredit = inv.kind === 'credit_note'

  return (
    <>
      <Head>
        <title>{`${inv.number_text ?? 'Draft invoice'} — ${d.project.title} — PaperTrail`}</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <Link href={`/projects/${inv.project_id}`} className="crm-back-link">
            ← {d.project.title}
          </Link>
          <h1 className="crm-title">
            {inv.number_text ?? 'Draft'}{' '}
            <span className={`est-status est-status--${inv.status}`}>
              {humanStatus(inv.status)}
            </span>
          </h1>
          <p className="field-hint">
            {KIND[inv.kind]} · {inv.title}
            {d.client ? ` · ${d.client.name}` : ''}
            {inv.issue_date ? ` · issued ${inv.issue_date}` : ''}
            {inv.due_date && !isCredit ? ` · due ${inv.due_date}` : ''}
          </p>
          {d.credits && (
            <p className="field-hint">
              Credits <Link href={`/invoices/${d.credits.id}`}>{d.credits.number_text}</Link>
            </p>
          )}
        </div>

        {error && <p className="auth-error">{error}</p>}
        {message && <p className="co-message">{message}</p>}

        <section className="settings-section">
          <table className="inv-table">
            <tbody>
              {inv.lines.map((l) => (
                <tr key={l.id} className={l.amount_cents < 0 ? 'inv-neg' : ''}>
                  <td>{l.description}</td>
                  <td className="text-right">{formatCents(l.amount_cents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="inv-total">
                <td>{isCredit ? 'Credit total' : 'Invoice total'}</td>
                <td className="text-right">{formatCents(inv.total_cents)}</td>
              </tr>
              {inv.tax_portion_cents !== 0 && (
                <tr>
                  <td className="field-hint">Includes sales tax of</td>
                  <td className="text-right field-hint">{formatCents(inv.tax_portion_cents)}</td>
                </tr>
              )}
              {!isCredit && inv.status !== 'draft' && (
                <>
                  {inv.credited_cents > 0 && (
                    <tr>
                      <td>Credited</td>
                      <td className="text-right">−{formatCents(inv.credited_cents)}</td>
                    </tr>
                  )}
                  {inv.amount_paid_cents > 0 && (
                    <tr>
                      <td>Paid</td>
                      <td className="text-right">−{formatCents(inv.amount_paid_cents)}</td>
                    </tr>
                  )}
                  <tr className="inv-total">
                    <td>Balance</td>
                    <td className="text-right">{formatCents(inv.balance_cents ?? 0)}</td>
                  </tr>
                </>
              )}
            </tfoot>
          </table>

          {inv.contract_total_cents !== null && inv.billed_before_cents !== null && (
            <dl className="co-totals">
              <div>
                <dt>Contract total</dt>
                <dd>{formatCents(inv.contract_total_cents)}</dd>
              </div>
              <div>
                <dt>Billed before this</dt>
                <dd>{formatCents(inv.billed_before_cents)}</dd>
              </div>
              <div className="co-totals-strong">
                <dt>Left on contract after this</dt>
                <dd>
                  {formatCents(
                    inv.contract_total_cents - inv.billed_before_cents - inv.total_cents,
                  )}
                </dd>
              </div>
            </dl>
          )}
          {inv.void_reason && <p className="field-hint">Voided: {inv.void_reason}</p>}
          {inv.write_off_reason && (
            <p className="field-hint">Written off: {inv.write_off_reason}</p>
          )}
          {inv.notes && <p className="field-hint">Note: {inv.notes}</p>}
        </section>

        {canManage && (
          <section className="settings-section co-actions">
            <NeedsSignal>
              {inv.status === 'draft' && (
                <>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => act({ action: 'issue', issue_date: localIsoDate() }, 'Issued.')}
                  >
                    Issue {isCredit ? 'credit note' : 'invoice'}
                  </button>
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busy}
                    onClick={() => act({}, '', 'DELETE')}
                  >
                    Discard draft
                  </button>
                  <p className="field-hint">
                    Issuing allocates the number, freezes the amounts and makes the PDF. The
                    database refuses it if it would bill past the contract.
                  </p>
                </>
              )}
              {inv.status !== 'draft' && !d.document && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => act({ action: 'document' }, 'PDF generated.')}
                >
                  Generate PDF
                </button>
              )}
              {d.document && (
                <>
                  <button type="button" className="btn-secondary" onClick={() => openPdf(false)}>
                    View PDF
                  </button>
                  <button type="button" className="btn-secondary" onClick={() => openPdf(true)}>
                    Download
                  </button>
                </>
              )}
              {open && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      const msg = window.prompt(
                        'Optional note to include in the reminder email:',
                        '',
                      )
                      if (msg === null) return
                      void act(
                        { action: 'remind', channel: 'email', message: msg },
                        'Reminder recorded.',
                      )
                    }}
                  >
                    Send reminder
                  </button>
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busy}
                    onClick={() => {
                      const msg = window.prompt('What happened? (e.g. "Called, left voicemail")')
                      if (!msg) return
                      void act({ action: 'remind', channel: 'logged', message: msg }, 'Logged.')
                    }}
                  >
                    Log a call / text
                  </button>
                  <button type="button" className="btn-link" disabled={busy} onClick={creditNote}>
                    Issue credit note
                  </button>
                  {inv.amount_paid_cents === 0 &&
                    inv.credited_cents === 0 &&
                    inv.status === 'issued' && (
                      <button
                        type="button"
                        className="btn-link"
                        disabled={busy}
                        onClick={() => {
                          const why = window.prompt(
                            'Why is this invoice being voided? (The number is kept, never reused.)',
                          )
                          if (!why) return
                          void act({ action: 'void', reason: why }, 'Voided.')
                        }}
                      >
                        Void
                      </button>
                    )}
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busy}
                    onClick={() => {
                      const why = window.prompt('Why is this balance being written off?')
                      if (!why) return
                      void act({ action: 'write_off', reason: why }, 'Written off.')
                    }}
                  >
                    Write off
                  </button>
                </>
              )}
            </NeedsSignal>
          </section>
        )}

        {!isCredit && inv.status !== 'draft' && (
          <PaymentsPanel
            invoiceId={inv.id}
            balanceCents={inv.balance_cents ?? 0}
            open={open}
            canManage={canManage}
            onChanged={() => void load()}
          />
        )}

        {d.document && open && (
          <SharePanel
            documentId={d.document.id}
            documentNumber={d.document.number_text}
            companyName={d.companyName}
            clientName={d.client?.name}
            clientEmail={d.client?.emails?.[0]}
            clientPhone={d.client?.phones?.[0]}
            isOwnerOrAdmin={canManage}
          />
        )}

        {d.creditNotes.length > 0 && (
          <section className="settings-section">
            <h2 className="settings-section-title">Credit notes</h2>
            {d.creditNotes.map((c) => (
              <p key={c.id}>
                <Link href={`/invoices/${c.id}`}>{c.number_text ?? 'Draft credit note'}</Link> ·{' '}
                {formatCents(c.total_cents)} · {humanStatus(c.status, 'document')}
              </p>
            ))}
          </section>
        )}

        {!isCredit && inv.status !== 'draft' && (
          <section className="settings-section">
            <h2 className="settings-section-title">Reminders</h2>
            {d.reminders.length === 0 ? (
              <p className="crm-empty">
                No reminders yet. Automated reminders are not scheduled — chasing is manual for now.
              </p>
            ) : (
              <ol className="sig-events">
                {d.reminders.map((r) => (
                  <li key={r.id}>
                    {new Date(r.sent_at).toLocaleString()} —{' '}
                    {r.channel === 'logged'
                      ? `Logged: ${r.message}`
                      : `Email to ${r.recipients.join(', ')}: ${
                          r.outcome === 'sent'
                            ? 'sent'
                            : r.outcome === 'not_configured'
                              ? 'NOT sent (email not set up)'
                              : `FAILED (${r.error})`
                        }`}
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}
      </main>
    </>
  )
}
