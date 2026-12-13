import { useCallback, useEffect, useMemo, useState } from 'react'
import { humanStatus } from '@/lib/labels'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, parseCents } from '@/lib/money'
import {
  CHANGE_ORDER_REASONS,
  DRIFT_WARNING_BP,
  changeOrderFigures,
  computeChangeOrderTotals,
  formatDriftBp,
  reasonLabel,
  type ChangeOrderLineDraft,
} from '@/lib/change-order'
import type { EstimateLineKind, EstimateLineUnit } from '@/lib/estimate'
import SharePanel from '@/components/SharePanel'
import SignaturePanel from '@/components/SignaturePanel'
import NeedsSignal from '@/components/NeedsSignal'

/**
 * Change order builder and record (C12).
 *
 * The three figures — original contract, this change, NEW contract total — are
 * the headline, always visible, never computed in the reader's head. Cumulative
 * drift sits beside them and turns loud at 20%, because that is when both sides
 * need to notice the job is no longer the job that was bid.
 *
 * A credit is entered as a positive amount with "Credit" chosen; it is stored as
 * a negative unit price. Totals shown here are a preview — the server recomputes
 * from the lines on every save and at issue (Law 4).
 */

const UNITS: EstimateLineUnit[] = ['ea', 'sq_ft', 'lin_ft', 'sq', 'hour', 'day', 'load']
const KINDS: EstimateLineKind[] = ['material', 'labor', 'equipment', 'subcontract', 'other']
const UNIT_LABEL: Record<string, string> = { sq_ft: 'sq ft', lin_ft: 'lin ft' }

interface LineState {
  key: string
  description: string
  quantity: string
  unit: EstimateLineUnit
  kind: EstimateLineKind
  price: string
  isCredit: boolean
  taxable: boolean
  costCents: number
  catalogItemId: string | null
  groupLabel: string | null
}

interface Detail {
  changeOrder: Tables<'change_order'>
  lines: Tables<'change_order_line'>[]
  project: Tables<'project'>
  client: Tables<'client'> | null
  baseEstimate: Tables<'estimate'>
  priorChangesCents: number
  document: Tables<'document'> | null
  companyName: string
  role: string
}

let keySeq = 0
const nextKey = () => `l${++keySeq}`

function rowToState(row: Tables<'change_order_line'>): LineState {
  return {
    key: nextKey(),
    description: row.description,
    quantity: String(Number(row.quantity)),
    unit: row.unit,
    kind: row.kind,
    price: (Math.abs(row.unit_price_cents) / 100).toFixed(2),
    isCredit: row.unit_price_cents < 0,
    taxable: row.taxable,
    costCents: row.unit_cost_cents,
    catalogItemId: row.catalog_item_id,
    groupLabel: row.group_label,
  }
}

function blankLine(isCredit: boolean): LineState {
  return {
    key: nextKey(),
    description: '',
    quantity: '1',
    unit: 'ea',
    kind: 'material',
    price: '',
    isCredit,
    taxable: true,
    costCents: 0,
    catalogItemId: null,
    groupLabel: null,
  }
}

/** Parse a line for preview/payload; null where the user is mid-typing. */
function toDraft(l: LineState): ChangeOrderLineDraft | null {
  const qty = Number(l.quantity)
  if (!l.description.trim() || !Number.isFinite(qty) || qty < 0) return null
  let cents: number
  try {
    cents = Math.abs(parseCents(l.price || '0'))
  } catch {
    return null
  }
  return {
    description: l.description.trim(),
    quantity: qty,
    unit: l.unit,
    kind: l.kind,
    unitPriceCents: l.isCredit ? -cents : cents,
    unitCostCents: l.costCents,
    taxable: l.taxable,
    groupLabel: l.groupLabel,
    catalogItemId: l.catalogItemId,
  }
}

export default function ChangeOrderPage() {
  const router = useRouter()
  const id = typeof router.query.id === 'string' ? router.query.id : ''
  const capturedSeconds =
    typeof router.query.captured === 'string' ? Number(router.query.captured) : null

  const [detail, setDetail] = useState<Detail | null>(null)
  const [lines, setLines] = useState<LineState[]>([])
  const [title, setTitle] = useState('')
  const [reason, setReason] = useState('other')
  const [description, setDescription] = useState('')
  const [scheduleDays, setScheduleDays] = useState('0')
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!id) return
    const headers = await authHeaders()
    if (!headers) {
      setError('Your session expired. Sign in again.')
      return
    }
    const res = await fetch(`/api/change-order/${id}`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(body.error ?? 'Could not load the change order.')
      return
    }
    const d = body as Detail
    setDetail(d)
    setLines(d.lines.map(rowToState))
    setTitle(d.changeOrder.title)
    setReason(d.changeOrder.reason)
    setDescription(d.changeOrder.description ?? '')
    setScheduleDays(String(d.changeOrder.schedule_impact_days))
    setDirty(false)

    if (d.changeOrder.capture_photo_path) {
      const photo = await fetch(`/api/change-order/${id}/photo`, {
        headers: { Authorization: headers.Authorization },
      })
      if (photo.ok) setPhotoUrl(URL.createObjectURL(await photo.blob()))
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  const co = detail?.changeOrder ?? null
  const isDraft = co?.status === 'draft'
  const canManage = detail?.role === 'owner' || detail?.role === 'admin'

  const drafts = useMemo(() => lines.map(toDraft), [lines])
  const preview = useMemo(
    () =>
      computeChangeOrderTotals(
        drafts.filter((d): d is ChangeOrderLineDraft => d !== null),
        co?.tax_rate_bp ?? 0,
      ),
    [drafts, co?.tax_rate_bp],
  )

  const figures = useMemo(() => {
    if (!detail || !co) return null
    if (!isDraft && co.original_contract_cents !== null && co.prior_changes_cents !== null) {
      return changeOrderFigures(co.original_contract_cents, co.prior_changes_cents, co.total_cents)
    }
    return changeOrderFigures(
      detail.baseEstimate.total_cents,
      detail.priorChangesCents,
      preview.totalCents,
    )
  }, [detail, co, isDraft, preview.totalCents])

  function update(key: string, patch: Partial<LineState>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))
    setDirty(true)
  }

  async function call(method: 'PATCH' | 'POST', body: unknown) {
    const headers = await authHeaders()
    if (!headers) throw new Error('Your session expired. Sign in again.')
    const res = await fetch(`/api/change-order/${id}`, {
      method,
      headers,
      body: JSON.stringify(body),
    })
    const payload = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(payload.error ?? 'Request failed.')
    return payload
  }

  async function run(action: () => Promise<void>, done?: string) {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await action()
      if (done) setMessage(done)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  async function saveDraft() {
    if (drafts.some((d) => d === null)) {
      throw new Error('Every line needs a description, a quantity of zero or more, and an amount.')
    }
    const days = Number(scheduleDays)
    if (!Number.isInteger(days)) throw new Error('Schedule impact must be a whole number of days.')
    await call('PATCH', {
      fields: {
        title,
        reason,
        description: description.trim() || null,
        schedule_impact_days: days,
      },
      lines: (drafts as ChangeOrderLineDraft[]).map((d) => ({
        kind: d.kind,
        catalog_item_id: d.catalogItemId ?? null,
        description: d.description,
        quantity: d.quantity,
        unit: d.unit,
        unit_price_cents: d.unitPriceCents,
        unit_cost_cents: d.unitCostCents,
        taxable: d.taxable,
        group_label: d.groupLabel,
      })),
    })
    await load()
  }

  async function openPdf(download: boolean) {
    const doc = detail?.document
    if (!doc) return
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/document/${doc.id}`, {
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
      a.download = `${doc.number_text}.pdf`
      a.click()
    } else {
      window.open(url, '_blank', 'noopener')
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  if (error && !detail) {
    return (
      <main className="crm-shell">
        <p className="auth-error">{error}</p>
      </main>
    )
  }
  if (!detail || !co || !figures) {
    return (
      <main className="crm-shell">
        <p className="settings-loading">Loading…</p>
      </main>
    )
  }

  const totals = isDraft
    ? preview
    : { subtotalCents: co.subtotal_cents, taxCents: co.tax_cents, totalCents: co.total_cents }
  const drifting = Math.abs(figures.cumulativeDriftBp) >= DRIFT_WARNING_BP

  return (
    <>
      <Head>
        <title>{`CO #${co.number} — ${detail.project.title} — PaperTrail`}</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <Link href={`/projects/${co.project_id}`} className="crm-back-link">
            ← {detail.project.title}
          </Link>
          <h1 className="crm-title">
            Change Order #{co.number}{' '}
            <span className={`est-status est-status--${co.status}`}>
              {humanStatus(co.status, 'document')}
            </span>
          </h1>
          <p className="field-hint">
            Against estimate v{detail.baseEstimate.version} · {reasonLabel(co.reason)}
            {co.captured_via === 'fast_capture' ? ' · started from quick capture' : ''}
          </p>
        </div>

        {capturedSeconds !== null && Number.isFinite(capturedSeconds) && isDraft && (
          <div className="co-captured">
            Draft saved in {capturedSeconds}s. Refine the line below, then issue it for signature.
          </div>
        )}

        {(co.status === 'draft' || co.status === 'issued') && (
          <div className="workgate workgate--compact" role="status">
            <div className="workgate-title">NOT APPROVED — do not proceed</div>
            <p className="workgate-text">
              {co.status === 'draft'
                ? 'This change order has not been sent to the client.'
                : 'Sent to the client and awaiting their signature.'}
            </p>
          </div>
        )}

        {/* The three figures, always visible. */}
        <section className="co-figures" aria-label="Contract figures">
          <div>
            <span>Original contract</span>
            <strong>{formatCents(figures.originalCents)}</strong>
          </div>
          {figures.priorChangesCents !== 0 && (
            <div>
              <span>Previously approved changes</span>
              <strong>{formatCents(figures.priorChangesCents)}</strong>
            </div>
          )}
          <div className={figures.thisChangeCents < 0 ? 'co-fig-credit' : ''}>
            <span>This change</span>
            <strong>
              {figures.thisChangeCents > 0 ? '+' : ''}
              {formatCents(figures.thisChangeCents)}
            </strong>
          </div>
          <div className="co-fig-new">
            <span>New contract total</span>
            <strong>{formatCents(figures.newContractCents)}</strong>
          </div>
          <div className={`co-fig-drift${drifting ? ' co-fig-drift--warn' : ''}`}>
            <span>Cumulative change vs. original</span>
            <strong>{formatDriftBp(figures.cumulativeDriftBp)}</strong>
            {drifting && (
              <em>This job has moved {formatDriftBp(figures.cumulativeDriftBp)} from its bid.</em>
            )}
          </div>
        </section>
        {isDraft && (
          <p className="field-hint">
            Figures are live while this is a draft. Issuing freezes them exactly as the client will
            sign them.
          </p>
        )}

        {error && <p className="auth-error">{error}</p>}
        {message && <p className="co-message">{message}</p>}

        <section className="settings-section">
          <label className="field-label" htmlFor="co-title">
            Summary (one line)
          </label>
          <input
            id="co-title"
            className="field-input"
            value={title}
            disabled={!isDraft}
            maxLength={200}
            onChange={(e) => {
              setTitle(e.target.value)
              setDirty(true)
            }}
          />
          <div className="co-field-row">
            <div>
              <label className="field-label" htmlFor="co-reason">
                Reason
              </label>
              <select
                id="co-reason"
                className="field-input"
                value={reason}
                disabled={!isDraft}
                onChange={(e) => {
                  setReason(e.target.value)
                  setDirty(true)
                }}
              >
                {CHANGE_ORDER_REASONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="co-days">
                Schedule impact (days)
              </label>
              <input
                id="co-days"
                className="field-input"
                inputMode="numeric"
                value={scheduleDays}
                disabled={!isDraft}
                onChange={(e) => {
                  setScheduleDays(e.target.value)
                  setDirty(true)
                }}
              />
            </div>
          </div>
          <label className="field-label" htmlFor="co-desc">
            Details for the client
          </label>
          <textarea
            id="co-desc"
            className="field-input"
            rows={3}
            value={description}
            disabled={!isDraft}
            onChange={(e) => {
              setDescription(e.target.value)
              setDirty(true)
            }}
          />
          {photoUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- a session-authorized blob URL
            <img className="co-photo" src={photoUrl} alt="Photo captured on site" />
          )}
        </section>

        <section className="settings-section">
          <h2 className="settings-section-title">Lines</h2>
          {lines.length === 0 && <p className="crm-empty">No lines yet.</p>}
          {lines.map((l, i) => {
            const d = drafts[i]
            const ext = d
              ? preview.lineExtendedCents[drafts.slice(0, i).filter(Boolean).length]
              : null
            return (
              <div key={l.key} className={`co-line${l.isCredit ? ' co-line--credit' : ''}`}>
                <div className="co-line-main">
                  <select
                    aria-label="Add or credit"
                    className="field-input co-line-sign"
                    value={l.isCredit ? 'credit' : 'add'}
                    disabled={!isDraft}
                    onChange={(e) => update(l.key, { isCredit: e.target.value === 'credit' })}
                  >
                    <option value="add">Add</option>
                    <option value="credit">Credit</option>
                  </select>
                  <input
                    aria-label="Description"
                    className="field-input co-line-desc"
                    value={l.description}
                    disabled={!isDraft}
                    placeholder="Description"
                    onChange={(e) => update(l.key, { description: e.target.value })}
                  />
                </div>
                <div className="co-line-nums">
                  <input
                    aria-label="Quantity"
                    className="field-input"
                    inputMode="decimal"
                    value={l.quantity}
                    disabled={!isDraft}
                    onChange={(e) => update(l.key, { quantity: e.target.value })}
                  />
                  <select
                    aria-label="Unit"
                    className="field-input"
                    value={l.unit}
                    disabled={!isDraft}
                    onChange={(e) => update(l.key, { unit: e.target.value as EstimateLineUnit })}
                  >
                    {UNITS.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABEL[u] ?? u}
                      </option>
                    ))}
                  </select>
                  <span className="co-x">×</span>
                  <input
                    aria-label="Unit price"
                    className="field-input"
                    inputMode="decimal"
                    value={l.price}
                    placeholder="0.00"
                    disabled={!isDraft}
                    onChange={(e) => update(l.key, { price: e.target.value })}
                  />
                  <select
                    aria-label="Kind"
                    className="field-input"
                    value={l.kind}
                    disabled={!isDraft}
                    onChange={(e) => update(l.key, { kind: e.target.value as EstimateLineKind })}
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                  <label className="co-taxable">
                    <input
                      type="checkbox"
                      checked={l.taxable}
                      disabled={!isDraft}
                      onChange={(e) => update(l.key, { taxable: e.target.checked })}
                    />{' '}
                    taxable
                  </label>
                  <strong className="co-line-amount">
                    {ext === null || ext === undefined ? '—' : formatCents(ext)}
                  </strong>
                  {isDraft && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        setLines((ls) => ls.filter((x) => x.key !== l.key))
                        setDirty(true)
                      }}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          {isDraft && (
            <div className="est-document-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setLines((ls) => [...ls, blankLine(false)])
                  setDirty(true)
                }}
              >
                + Add line
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setLines((ls) => [...ls, blankLine(true)])
                  setDirty(true)
                }}
              >
                − Add credit
              </button>
            </div>
          )}

          <dl className="co-totals">
            <div>
              <dt>Subtotal</dt>
              <dd>{formatCents(totals.subtotalCents)}</dd>
            </div>
            {(totals.taxCents !== 0 || co.tax_rate_bp !== 0) && (
              <div>
                <dt>Tax ({co.tax_rate_bp / 100}%)</dt>
                <dd>{formatCents(totals.taxCents)}</dd>
              </div>
            )}
            <div className="co-totals-strong">
              <dt>This change</dt>
              <dd>{formatCents(totals.totalCents)}</dd>
            </div>
          </dl>
        </section>

        {isDraft && (
          <section className="settings-section co-actions">
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !dirty}
              onClick={() => run(saveDraft, 'Saved.')}
            >
              {busy ? 'Working…' : dirty ? 'Save draft' : 'Saved'}
            </button>
            {canManage ? (
              <NeedsSignal>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || lines.length === 0}
                  onClick={() =>
                    run(async () => {
                      if (dirty) await saveDraft()
                      const r = await call('POST', { action: 'issue' })
                      if (r.documentError)
                        setError(`Issued, but the PDF was not generated: ${r.documentError}`)
                      await load()
                    }, 'Issued. Share it with the client below to collect a signature.')
                  }
                >
                  Issue for signature
                </button>
              </NeedsSignal>
            ) : (
              <p className="field-hint">An owner or admin issues change orders to the client.</p>
            )}
            {canManage && (
              <button
                type="button"
                className="btn-link"
                disabled={busy}
                onClick={() => {
                  const why = window.prompt('Why is this change order being voided?')
                  if (why === null) return
                  void run(async () => {
                    await call('POST', { action: 'void', reason: why })
                    await load()
                  }, 'Voided.')
                }}
              >
                Void draft
              </button>
            )}
            <p className="field-hint">
              Issuing freezes the lines and the contract figures and creates the PDF the client
              signs.
            </p>
          </section>
        )}

        {!isDraft && (
          <section className="settings-section">
            <h2 className="settings-section-title">Client document</h2>
            {detail.document ? (
              <div className="est-document-actions">
                <span>
                  {detail.document.number_text} · issued{' '}
                  {new Date(co.issued_at ?? '').toLocaleDateString()}
                </span>
                <button type="button" className="btn-secondary" onClick={() => openPdf(false)}>
                  View PDF
                </button>
                <button type="button" className="btn-secondary" onClick={() => openPdf(true)}>
                  Download
                </button>
              </div>
            ) : (
              canManage && (
                <NeedsSignal>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await call('POST', { action: 'document' })
                        await load()
                      }, 'PDF generated.')
                    }
                  >
                    Generate PDF
                  </button>
                </NeedsSignal>
              )
            )}

            {detail.document && co.status === 'issued' && (
              <SharePanel
                documentId={detail.document.id}
                documentNumber={detail.document.number_text}
                companyName={detail.companyName}
                clientName={detail.client?.name}
                clientEmail={detail.client?.emails?.[0]}
                clientPhone={detail.client?.phones?.[0]}
                isOwnerOrAdmin={canManage}
              />
            )}
            {detail.document && (
              <SignaturePanel
                documentId={detail.document.id}
                isOwnerOrAdmin={canManage}
                onChanged={() => void load()}
              />
            )}

            {co.status === 'issued' && canManage && (
              <div className="est-document-actions">
                <button
                  type="button"
                  className="btn-link"
                  disabled={busy}
                  onClick={() => {
                    const why = window.prompt('Record why the client declined (optional):')
                    if (why === null) return
                    void run(async () => {
                      await call('POST', { action: 'decline', reason: why })
                      await load()
                    }, 'Marked declined.')
                  }}
                >
                  Client declined
                </button>
                <button
                  type="button"
                  className="btn-link"
                  disabled={busy}
                  onClick={() => {
                    const why = window.prompt('Why is this change order being withdrawn?')
                    if (why === null) return
                    void run(async () => {
                      await call('POST', { action: 'void', reason: why })
                      await load()
                    }, 'Voided.')
                  }}
                >
                  Withdraw (void)
                </button>
              </div>
            )}
            {(co.status === 'void' || co.status === 'declined') && co.void_reason && (
              <p className="field-hint">Reason recorded: {co.void_reason}</p>
            )}
          </section>
        )}
      </main>
    </>
  )
}
