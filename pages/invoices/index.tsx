import { Fragment, useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents } from '@/lib/money'
import { AGING_BUCKETS, localIsoDate, type AgingBucket, type AgingRow } from '@/lib/invoice'

/**
 * Who owes me money (C13): open balances by client, in aging buckets
 * (current / 1–30 / 31–60 / 60+ days past due), with the company total on top.
 */

const BUCKET_LABEL: Record<AgingBucket, string> = {
  current: 'Current',
  '1-30': '1–30 days',
  '31-60': '31–60 days',
  '60+': '60+ days',
}

export default function ReceivablesPage() {
  const [data, setData] = useState<{ byClient: AgingRow[]; company: AgingRow } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) {
      setError('Sign in to see receivables.')
      return
    }
    const res = await fetch(`/api/invoice/aging?today=${localIsoDate()}`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.error ?? 'Could not load receivables.')
    else setData(body)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <>
      <Head>
        <title>Who owes me — PaperTrail</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <h1 className="crm-title">Who owes me</h1>
          <p className="field-hint">
            Open invoice balances by days past due. Credit notes are already netted in.
          </p>
        </div>
        {error && <p className="auth-error">{error}</p>}
        {!data && !error && <p className="settings-loading">Loading…</p>}
        {data && (
          <>
            <section className="co-figures" aria-label="Company aging">
              <div className="co-fig-new">
                <span>Total outstanding</span>
                <strong>{formatCents(data.company.totalCents)}</strong>
              </div>
              {AGING_BUCKETS.map((b) => (
                <div
                  key={b}
                  className={
                    b === '60+' && data.company.buckets[b] > 0
                      ? 'co-fig-drift co-fig-drift--warn'
                      : ''
                  }
                >
                  <span>{BUCKET_LABEL[b]}</span>
                  <strong>{formatCents(data.company.buckets[b])}</strong>
                </div>
              ))}
            </section>

            {data.byClient.length === 0 ? (
              <p className="crm-empty">Nobody owes you anything right now.</p>
            ) : (
              <div className="inv-aging-wrap">
                <table className="inv-aging">
                  <thead>
                    <tr>
                      <th scope="col">Client</th>
                      {AGING_BUCKETS.map((b) => (
                        <th key={b} scope="col" className="text-right">
                          {BUCKET_LABEL[b]}
                        </th>
                      ))}
                      <th scope="col" className="text-right">
                        Total
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byClient.map((row) => (
                      <Fragment key={row.key}>
                        <tr
                          className="inv-aging-client"
                          onClick={() => setOpenKey(openKey === row.key ? null : row.key)}
                        >
                          <td>
                            <button type="button" className="btn-link">
                              {openKey === row.key ? '▾' : '▸'} {row.label}
                            </button>
                          </td>
                          {AGING_BUCKETS.map((b) => (
                            <td key={b} className="text-right">
                              {row.buckets[b] ? formatCents(row.buckets[b]) : '—'}
                            </td>
                          ))}
                          <td className="text-right">
                            <strong>{formatCents(row.totalCents)}</strong>
                          </td>
                        </tr>
                        {openKey === row.key &&
                          row.invoices.map((inv) => (
                            <tr key={inv.id} className="inv-aging-detail">
                              <td colSpan={6}>
                                <Link href={`/invoices/${inv.id}`}>{inv.number_text}</Link> ·{' '}
                                {inv.project_title} · due {inv.due_date}
                                {inv.daysPastDue > 0
                                  ? ` · ${inv.daysPastDue} days late`
                                  : ''} · {formatCents(inv.balance_cents)}
                              </td>
                            </tr>
                          ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </main>
    </>
  )
}
