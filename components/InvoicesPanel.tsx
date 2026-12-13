import Link from 'next/link'
import { humanStatus } from '@/lib/labels'
import { useRouter } from 'next/router'
import { useCallback, useEffect, useState } from 'react'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, parseCents } from '@/lib/money'
import type { BillableGroup, ContractBasis } from '@/lib/invoice'

/**
 * Invoicing on a project's Money tab (C13).
 *
 * The panel only ever says WHAT to bill — which kind, which percents, which
 * lines. Every amount is computed on the server from the contract, and the
 * database refuses any invoice that would bill past the contract total.
 */

interface Unit {
  key: string
  label: string
  groupKey: string
  valueCents: number
  billedCents: number
}

interface Billing {
  estimate: { id: string; version: number } | null
  basis: ContractBasis | null
  groups: BillableGroup[]
  units: Unit[]
  suggestedDepositCents: number
  invoices: Tables<'invoice'>[]
  paymentTermsDays: number
}

const KIND_LABEL: Record<string, string> = {
  deposit: 'Deposit',
  progress: 'Progress',
  final: 'Final',
  standalone: 'Standalone',
  credit_note: 'Credit note',
}

export default function InvoicesPanel({
  projectId,
  canManage,
}: {
  projectId: string
  canManage: boolean
}) {
  const router = useRouter()
  const [data, setData] = useState<Billing | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'none' | 'percent' | 'lines' | 'standalone'>('none')
  const [percents, setPercents] = useState<Record<string, string>>({})
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [standTitle, setStandTitle] = useState('')
  const [standDesc, setStandDesc] = useState('')
  const [standAmount, setStandAmount] = useState('')

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/invoice?project_id=${projectId}`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.error ?? 'Could not load invoices.')
    else {
      const b = body as Billing
      setData(b)
      setPercents(
        Object.fromEntries(
          b.groups.map((g) => [
            g.key,
            g.valueCents === 0
              ? '0'
              : String(Math.round((g.billedCents / g.valueCents) * 10000) / 100),
          ]),
        ),
      )
    }
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function create(request: unknown) {
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch('/api/invoice', {
        method: 'POST',
        headers,
        body: JSON.stringify({ project_id: projectId, request }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not create the invoice.')
      await router.push(`/invoices/${body.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the invoice.')
      setBusy(false)
    }
  }

  if (!data) return <p className="settings-loading">{error ?? 'Loading invoices...'}</p>

  const b = data.basis
  const remaining = b ? b.contractTotalCents - b.billedCents : 0
  const billedPct =
    b && b.contractTotalCents > 0
      ? Math.round((b.billedCents / b.contractTotalCents) * 1000) / 10
      : 0

  return (
    <div className="inv-panel">
      <div className="crm-section-header" style={{ marginTop: '1.5rem' }}>
        <h2 className="settings-section-title">Invoices</h2>
        <Link href="/invoices" className="btn-link">
          All receivables →
        </Link>
      </div>

      {b ? (
        <section className="co-figures" aria-label="Billing position">
          <div>
            <span>Contract total</span>
            <strong>{formatCents(b.contractTotalCents)}</strong>
          </div>
          <div>
            <span>Billed to date ({billedPct}%)</span>
            <strong>{formatCents(b.billedCents)}</strong>
          </div>
          <div className="co-fig-new">
            <span>Left to bill</span>
            <strong>{formatCents(remaining)}</strong>
          </div>
        </section>
      ) : (
        <p className="crm-empty">
          Invoices against the contract start once an estimate is approved.
        </p>
      )}

      {error && <p className="auth-error">{error}</p>}

      {canManage && (
        <div className="est-document-actions">
          {b && data.suggestedDepositCents > 0 && (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => create({ kind: 'deposit' })}
            >
              Bill deposit ({formatCents(data.suggestedDepositCents)})
            </button>
          )}
          {b && remaining > 0 && (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => setMode(mode === 'percent' ? 'none' : 'percent')}
              >
                Progress by % complete
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => setMode(mode === 'lines' ? 'none' : 'lines')}
              >
                Progress by lines
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => create({ kind: 'final' })}
              >
                Final invoice ({formatCents(remaining)})
              </button>
            </>
          )}
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() => setMode(mode === 'standalone' ? 'none' : 'standalone')}
          >
            Standalone invoice
          </button>
        </div>
      )}

      {mode === 'percent' && b && (
        <div className="inv-form">
          <p className="field-hint">
            Enter cumulative percent complete. Each group bills up to that percent of its contract
            value, less what it has already billed; the deposit is applied in proportion.
          </p>
          {data.groups.map((g) => (
            <div key={g.key} className="inv-row">
              <label htmlFor={`pct-${g.key}`}>
                {g.label}
                <span className="field-hint">
                  {' '}
                  {formatCents(g.valueCents)} · billed {formatCents(g.billedCents)}
                </span>
              </label>
              <input
                id={`pct-${g.key}`}
                className="field-input inv-pct"
                inputMode="decimal"
                value={percents[g.key] ?? ''}
                onChange={(e) => setPercents((p) => ({ ...p, [g.key]: e.target.value }))}
              />
              <span>%</span>
            </div>
          ))}
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() =>
              create({
                kind: 'progress',
                mode: 'percent',
                percents: Object.fromEntries(
                  Object.entries(percents).map(([k, v]) => [k, Number(v)]),
                ),
              })
            }
          >
            Draft progress invoice
          </button>
        </div>
      )}

      {mode === 'lines' && b && (
        <div className="inv-form">
          <p className="field-hint">
            Bill selected lines in full. Lines already billed are not shown.
          </p>
          {data.units
            .filter((u) => u.valueCents - u.billedCents !== 0)
            .map((u) => (
              <label key={u.key} className="inv-row">
                <input
                  type="checkbox"
                  checked={picked[u.key] ?? false}
                  onChange={(e) => setPicked((p) => ({ ...p, [u.key]: e.target.checked }))}
                />{' '}
                {u.label}{' '}
                <span className="field-hint">{formatCents(u.valueCents - u.billedCents)}</span>
              </label>
            ))}
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !Object.values(picked).some(Boolean)}
            onClick={() =>
              create({
                kind: 'progress',
                mode: 'lines',
                keys: Object.keys(picked).filter((k) => picked[k]),
              })
            }
          >
            Draft progress invoice
          </button>
        </div>
      )}

      {mode === 'standalone' && (
        <div className="inv-form">
          <p className="field-hint">
            For work outside the contract (a service call, an extra not worth a change order).
          </p>
          <input
            className="field-input"
            placeholder="Title"
            value={standTitle}
            onChange={(e) => setStandTitle(e.target.value)}
          />
          <input
            className="field-input"
            placeholder="Description"
            value={standDesc}
            onChange={(e) => setStandDesc(e.target.value)}
          />
          <input
            className="field-input"
            inputMode="decimal"
            placeholder="$0.00"
            value={standAmount}
            onChange={(e) => setStandAmount(e.target.value)}
          />
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => {
              let cents: number
              try {
                cents = parseCents(standAmount)
              } catch {
                setError('Enter a dollar amount.')
                return
              }
              void create({
                kind: 'standalone',
                title: standTitle,
                lines: [{ description: standDesc, amount_cents: cents }],
              })
            }}
          >
            Draft standalone invoice
          </button>
        </div>
      )}

      {data.invoices.length === 0 ? (
        <p className="crm-empty">No invoices yet.</p>
      ) : (
        <div className="crm-list">
          {data.invoices.map((inv) => (
            <Link key={inv.id} href={`/invoices/${inv.id}`} className="crm-list-item">
              <span className="crm-list-title">
                {inv.number_text ?? 'Draft'} — {KIND_LABEL[inv.kind]} ·{' '}
                {formatCents(inv.total_cents)}
              </span>
              <span className="crm-list-subtitle">
                <span className={`est-status est-status--${inv.status}`}>
                  {humanStatus(inv.status)}
                </span>
                {inv.kind !== 'credit_note' && inv.status !== 'draft' && inv.status !== 'void'
                  ? ` · balance ${formatCents(inv.balance_cents ?? 0)}${inv.due_date ? ` · due ${inv.due_date}` : ''}`
                  : ''}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
