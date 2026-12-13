import { useCallback, useEffect, useState } from 'react'
import { humanStatus } from '@/lib/labels'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, parseCents } from '@/lib/money'
import NeedsSignal from '@/components/NeedsSignal'

/**
 * Payments on one invoice (C14): the ledger, recording an offline payment
 * (most contractor money still arrives as a check), and refunds with a reason.
 * Online card/ACH payments arrive by webhook and show here on their own.
 */

type PaymentRow = Tables<'payment'> & { refunds: Tables<'payment_refund'>[] }

const METHOD: Record<string, string> = {
  card: 'Card (online)',
  ach: 'Bank / ACH (online)',
  check: 'Check',
  cash: 'Cash',
  card_external: 'Card (run elsewhere)',
  other: 'Other',
}

export default function PaymentsPanel({
  invoiceId,
  balanceCents,
  open,
  canManage,
  onChanged,
}: {
  invoiceId: string
  balanceCents: number
  open: boolean
  canManage: boolean
  onChanged: () => void
}) {
  const [rows, setRows] = useState<PaymentRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [method, setMethod] = useState('check')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState('')
  const [receivedOn, setReceivedOn] = useState('')
  const [refundFor, setRefundFor] = useState<string | null>(null)
  const [refundAmount, setRefundAmount] = useState('')
  const [refundReason, setRefundReason] = useState('')

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/payment?invoice_id=${invoiceId}`, { headers })
    if (res.ok) setRows(await res.json())
  }, [invoiceId])

  useEffect(() => {
    void load()
  }, [load])

  async function post(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch('/api/payment', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(payload.error ?? 'Request failed.')
      await load()
      onChanged()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.')
      return false
    } finally {
      setBusy(false)
    }
  }

  function cents(text: string): number | null {
    try {
      const c = parseCents(text)
      return c > 0 ? c : null
    } catch {
      return null
    }
  }

  return (
    <section className="settings-section">
      <NeedsSignal>
        <h2 className="settings-section-title">Payments</h2>
        {rows.length === 0 ? (
          <p className="crm-empty">No payments yet.</p>
        ) : (
          <table className="inv-table">
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{METHOD[p.method] ?? p.method}</strong> ·{' '}
                    <span
                      className={`est-status est-status--${p.status === 'succeeded' ? 'paid' : p.status === 'pending' ? 'partially_paid' : 'void'}`}
                    >
                      {humanStatus(p.status)}
                    </span>
                    {p.reference ? ` · ${p.reference}` : ''}
                    <div className="field-hint">
                      {new Date(p.paid_at ?? p.created_at).toLocaleDateString()}
                      {p.fee_cents !== null && p.source === 'stripe'
                        ? ` · fee ${formatCents(p.fee_cents)} · net ${formatCents(p.net_cents ?? 0)}`
                        : ''}
                      {p.surcharge_cents > 0
                        ? ` · incl. surcharge ${formatCents(p.surcharge_cents)}`
                        : ''}
                      {p.failure_reason ? ` · ${p.failure_reason}` : ''}
                    </div>
                    {p.refunds.map((r) => (
                      <div key={r.id} className="field-hint">
                        Refund {formatCents(r.amount_cents)} ({humanStatus(r.status)}) — {r.reason}
                      </div>
                    ))}
                    {canManage &&
                      p.status === 'succeeded' &&
                      p.refunded_cents < p.amount_cents &&
                      (refundFor === p.id ? (
                        <div className="inv-form">
                          <input
                            className="field-input"
                            inputMode="decimal"
                            placeholder="Refund amount"
                            value={refundAmount}
                            onChange={(e) => setRefundAmount(e.target.value)}
                            aria-label="Refund amount"
                          />
                          <input
                            className="field-input"
                            placeholder="Reason (required)"
                            value={refundReason}
                            onChange={(e) => setRefundReason(e.target.value)}
                            aria-label="Refund reason"
                          />
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={busy || cents(refundAmount) === null || !refundReason.trim()}
                            onClick={async () => {
                              const ok = await post({
                                action: 'refund',
                                payment_id: p.id,
                                amount_cents: cents(refundAmount),
                                reason: refundReason,
                              })
                              if (ok) {
                                setRefundFor(null)
                                setRefundAmount('')
                                setRefundReason('')
                              }
                            }}
                          >
                            {p.source === 'stripe' ? 'Refund through Stripe' : 'Record refund'}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => setRefundFor(p.id)}
                        >
                          Refund…
                        </button>
                      ))}
                  </td>
                  <td className="text-right">
                    {formatCents(p.amount_cents)}
                    {p.refunded_cents > 0 && (
                      <div className="field-hint">−{formatCents(p.refunded_cents)} refunded</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {canManage && open && balanceCents > 0 && (
          <div className="inv-form">
            <strong>Record a payment received outside the app</strong>
            <div className="co-field-row">
              <select
                className="field-input"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                aria-label="Payment method"
              >
                <option value="check">Check</option>
                <option value="cash">Cash</option>
                <option value="card_external">Card (run elsewhere)</option>
                <option value="other">Other</option>
              </select>
              <input
                className="field-input"
                inputMode="decimal"
                placeholder={`Amount (max ${formatCents(balanceCents)})`}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-label="Amount received"
              />
            </div>
            <div className="co-field-row">
              <input
                className="field-input"
                placeholder="Reference (check #, note)"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                aria-label="Reference"
              />
              <input
                className="field-input"
                type="date"
                value={receivedOn}
                onChange={(e) => setReceivedOn(e.target.value)}
                aria-label="Date received"
              />
            </div>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || cents(amount) === null}
              onClick={async () => {
                const ok = await post({
                  action: 'record',
                  invoice_id: invoiceId,
                  method,
                  amount_cents: cents(amount),
                  reference,
                  received_on: receivedOn || null,
                })
                if (ok) {
                  setAmount('')
                  setReference('')
                }
              }}
            >
              {busy ? 'Recording…' : 'Record payment'}
            </button>
          </div>
        )}
        {error && <p className="auth-error">{error}</p>}
      </NeedsSignal>
    </section>
  )
}
