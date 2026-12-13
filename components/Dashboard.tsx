import { useEffect, useState } from 'react'
import Link from 'next/link'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, type Cents } from '@/lib/money'
import { localIsoDate, AGING_BUCKETS } from '@/lib/invoice'
import type { Nudge, OverHoursItem, ScheduledPhase, WaitingItem } from '@/lib/workflow'

/**
 * The owner's morning: what's on today, what's waiting on the client, who owes
 * money, what's over hours — and the nudges, each with the one action that
 * clears it. Every figure comes from GET /api/dashboard; nothing is computed here.
 */

type AgingRow = {
  buckets: Record<string, number>
  totalCents: number
  invoices: Array<{ id: string; number_text: string | null; client_name: string | null; balance_cents: number; daysPastDue: number }>
}
type Data = {
  today: string
  onToday: ScheduledPhase[]
  onTheClock: Array<{ userName: string; phaseName: string; projectId: string; projectTitle: string; startedAt: string }>
  waiting: WaitingItem[]
  aging: AgingRow
  overHours: OverHoursItem[]
  nudges: Nudge[]
}

const BUCKET_LABEL: Record<string, string> = {
  current: 'Not yet due',
  '1-30': '1–30 days late',
  '31-60': '31–60 days late',
  '60+': 'Over 60 days late',
}

function hours(min: number) {
  return `${(min / 60).toFixed(1)} h`
}

export default function Dashboard() {
  const [d, setD] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const h = await authHeaders()
      if (!h) return
      const r = await fetch(`/api/dashboard?today=${localIsoDate()}`, { headers: h }).catch(() => null)
      const b = r ? await r.json().catch(() => ({})) : {}
      if (!r?.ok) {
        setError(b.error ?? 'Could not load today’s summary. Check your signal.')
        return
      }
      setD(b)
    })()
  }, [])

  if (error) return <p className="wiz-error">{error}</p>
  if (!d) return <p className="crm-empty">Loading today…</p>

  return (
    <div className="dash">
      {d.nudges.length > 0 ? (
        <section className="dash-card dash-card--nudges" aria-label="Needs attention">
          <h2 className="dash-title">Needs attention</h2>
          {d.nudges.map((n) => (
            <div key={n.key} className={`dash-nudge dash-nudge--${n.kind}`} data-nudge={n.kind}>
              <strong>{n.title}</strong>
              <p>{n.detail}</p>
              <Link href={n.href} className="dash-action">
                {n.actionLabel} →
              </Link>
            </div>
          ))}
        </section>
      ) : null}

      <section className="dash-card" aria-label="Today">
        <h2 className="dash-title">On today</h2>
        {d.onToday.length === 0 && d.onTheClock.length === 0 ? (
          <p className="dash-empty">
            Nothing scheduled. <Link href="/schedule">Open the schedule</Link>
          </p>
        ) : null}
        {d.onToday.map((p) => (
          <Link key={p.id} href={`/projects/${p.projectId}`} className="dash-row" data-today-phase={p.id}>
            <span>
              <strong>{p.projectTitle}</strong> · {p.name}
            </span>
            <span className="dash-sub">{p.assignees.map((a) => a.name).join(', ') || 'Nobody assigned'}</span>
          </Link>
        ))}
        {d.onTheClock.map((t, i) => (
          <Link key={i} href={`/projects/${t.projectId}`} className="dash-row">
            <span>
              ⏱ <strong>{t.userName}</strong> on {t.projectTitle} · {t.phaseName}
            </span>
          </Link>
        ))}
      </section>

      <section className="dash-card" aria-label="Waiting on the client">
        <h2 className="dash-title">Waiting on the client</h2>
        {d.waiting.length === 0 ? <p className="dash-empty">Nothing unsigned.</p> : null}
        {d.waiting.map((w) => (
          <Link key={w.id} href={w.href} className="dash-row" data-waiting={w.id}>
            <span>
              <strong>{w.label}</strong>
              <span className="dash-sub">
                {w.clientName ?? '—'} · {w.projectTitle} · {formatCents(w.totalCents as Cents)}
              </span>
            </span>
            <span className={`dash-days${w.daysWaiting >= 7 ? ' dash-days--late' : ''}`}>
              {w.daysWaiting} day{w.daysWaiting === 1 ? '' : 's'}
            </span>
          </Link>
        ))}
      </section>

      <section className="dash-card" aria-label="Who owes me money">
        <h2 className="dash-title">
          Who owes me money <span className="dash-total" data-aging-total={d.aging.totalCents}>{formatCents(d.aging.totalCents as Cents)}</span>
        </h2>
        <div className="dash-aging">
          {AGING_BUCKETS.map((b) => (
            <div key={b} className={`dash-bucket${b !== 'current' && (d.aging.buckets[b] ?? 0) > 0 ? ' dash-bucket--late' : ''}`}>
              <span>{BUCKET_LABEL[b]}</span>
              <strong data-bucket={b}>{formatCents((d.aging.buckets[b] ?? 0) as Cents)}</strong>
            </div>
          ))}
        </div>
        {d.aging.invoices.slice(0, 5).map((i) => (
          <Link key={i.id} href={`/invoices/${i.id}`} className="dash-row">
            <span>
              <strong>{i.number_text}</strong> · {i.client_name ?? '—'}
            </span>
            <span className="dash-sub">
              {formatCents(i.balance_cents as Cents)}
              {i.daysPastDue > 0 ? ` · ${i.daysPastDue} days late` : ''}
            </span>
          </Link>
        ))}
      </section>

      <section className="dash-card" aria-label="Over hours">
        <h2 className="dash-title">Over hours</h2>
        {d.overHours.length === 0 ? <p className="dash-empty">Every phase is within its estimate.</p> : null}
        {d.overHours.map((o) => (
          <Link key={o.phaseId} href={`/projects/${o.projectId}`} className="dash-row" data-over={o.phaseId}>
            <span>
              <strong>{o.projectTitle}</strong> · {o.phaseName}
              <span className="dash-sub">
                {hours(o.actualMinutes)} of {hours(o.estimatedMinutes)}
              </span>
            </span>
            <span className="dash-days dash-days--late">+{hours(o.overMinutes)}</span>
          </Link>
        ))}
      </section>
    </div>
  )
}
