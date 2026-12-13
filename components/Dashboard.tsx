import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents, type Cents } from '@/lib/money'
import { localIsoDate, AGING_BUCKETS } from '@/lib/invoice'
import type { Nudge, OverHoursItem, ScheduledPhase, WaitingItem } from '@/lib/workflow'

/**
 * Today, for the owner: your clock, what needs you (each with the one action
 * that clears it), what's on, who owes you, what's waiting and what's over.
 * Every figure comes from GET /api/dashboard; nothing is computed here but the
 * running clock's minutes and the sum of the late aging buckets.
 */

type Clock = {
  userId: string
  userName: string
  phaseName: string
  projectId: string
  projectTitle: string
  startedAt: string
}
type Data = {
  today: string
  onToday: ScheduledPhase[]
  onTheClock: Clock[]
  waiting: WaitingItem[]
  aging: { buckets: Record<string, number>; totalCents: number }
  overHours: OverHoursItem[]
  nudges: Nudge[]
}

function hours(min: number) {
  return `${(min / 60).toFixed(1)} h`
}

function elapsed(startedAt: string, now: number) {
  const m = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 60000))
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
}

export default function Dashboard({ userId }: { userId: string | null }) {
  const router = useRouter()
  const [d, setD] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [stopping, setStopping] = useState(false)

  const load = useCallback(async () => {
    const h = await authHeaders()
    if (!h) return
    const r = await fetch(`/api/dashboard?today=${localIsoDate()}`, { headers: h }).catch(() => null)
    const b = r ? await r.json().catch(() => ({})) : {}
    if (!r?.ok) {
      setError(b.error ?? 'Could not load today. Check your signal.')
      return
    }
    setError(null)
    setD(b)
  }, [])

  useEffect(() => {
    void load()
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [load])

  if (error && !d) return <p className="wiz-error">{error}</p>
  if (!d) return <p className="crm-empty">Loading today…</p>

  const mine = d.onTheClock.find((c) => c.userId === userId) ?? null
  const others = d.onTheClock.filter((c) => c.userId !== userId)
  const late = AGING_BUCKETS.filter((b) => b !== 'current').reduce((s, b) => s + (d.aging.buckets[b] ?? 0), 0)

  async function stop(c: Clock) {
    // With no signal, the job's phase board stops it and queues the stop.
    if (!navigator.onLine) return void router.push(`/projects/${c.projectId}`)
    setStopping(true)
    const h = await authHeaders()
    const r = h ? await fetch('/api/time-entry/timer', { method: 'DELETE', headers: h }).catch(() => null) : null
    setStopping(false)
    if (!r?.ok) return void router.push(`/projects/${c.projectId}`)
    await load()
  }

  return (
    <div className="dash">
      {mine ? (
        <div className="dash-clock" data-clock="mine">
          <Link href={`/projects/${mine.projectId}`} className="dash-clock-body">
            <span className="dash-kicker">On the clock</span>
            <span className="dash-clock-time">{elapsed(mine.startedAt, now)}</span>
            <span className="dash-clock-what">
              {mine.projectTitle} · {mine.phaseName}
            </span>
          </Link>
          <button type="button" className="dash-clock-stop" onClick={() => void stop(mine)} disabled={stopping}>
            {stopping ? '…' : 'Stop'}
          </button>
        </div>
      ) : null}

      {d.nudges.length > 0 ? (
        <section aria-label="Needs you">
          <h2 className="dash-title">Needs you · {d.nudges.length}</h2>
          <div className="dash-list">
            {d.nudges.map((n) => (
              <div key={n.key} className="dash-item dash-item--nudge" data-nudge={n.kind}>
                <div className="dash-item-main">
                  <strong>{n.title}</strong>
                  <span>{n.detail}</span>
                </div>
                <Link href={n.href} className="dash-action">
                  {n.actionLabel}
                </Link>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section aria-label="On today">
        <h2 className="dash-title">On today</h2>
        <div className="dash-list">
          {d.onToday.length === 0 && others.length === 0 ? (
            <div className="dash-item">
              <span className="dash-empty">Nothing scheduled.</span>
              <Link href="/schedule" className="dash-action">
                Schedule
              </Link>
            </div>
          ) : null}
          {d.onToday.map((p) => (
            <Link key={p.id} href={`/projects/${p.projectId}`} className="dash-item" data-today-phase={p.id}>
              <div className="dash-item-main">
                <strong>{p.projectTitle}</strong>
                <span>{p.name}</span>
              </div>
              {p.assignees.length > 0 ? (
                <span className="dash-meta">{p.assignees.map((a) => a.name).join(', ')}</span>
              ) : null}
            </Link>
          ))}
          {others.map((t) => (
            <Link key={`${t.userId}-${t.startedAt}`} href={`/projects/${t.projectId}`} className="dash-item">
              <div className="dash-item-main">
                <strong>{t.userName} is on the clock</strong>
                <span>
                  {t.projectTitle} · {t.phaseName}
                </span>
              </div>
              <span className="dash-meta">{elapsed(t.startedAt, now)}</span>
            </Link>
          ))}
        </div>
      </section>

      <Link href="/invoices" className="dash-money" aria-label="Who owes me money">
        <div className="dash-tile">
          <span className="dash-kicker">Owed to you</span>
          <strong className="dash-figure" data-aging-total={d.aging.totalCents}>
            {formatCents(d.aging.totalCents as Cents)}
          </strong>
        </div>
        <div className={`dash-tile${late > 0 ? ' dash-tile--late' : ''}`}>
          <span className="dash-kicker">Late</span>
          <strong className="dash-figure" data-late={late}>
            {formatCents(late as Cents)}
          </strong>
        </div>
      </Link>

      {d.waiting.length > 0 ? (
        <section aria-label="Waiting on the client">
          <h2 className="dash-title">Waiting on the client</h2>
          <div className="dash-list">
            {d.waiting.map((w) => (
              <Link key={w.id} href={w.href} className="dash-item" data-waiting={w.id}>
                <div className="dash-item-main">
                  <strong>{w.label}</strong>
                  <span>
                    {w.clientName ?? w.projectTitle} · {formatCents(w.totalCents as Cents)}
                  </span>
                </div>
                <span className={`dash-meta${w.daysWaiting >= 7 ? ' dash-meta--late' : ''}`}>
                  {w.daysWaiting} day{w.daysWaiting === 1 ? '' : 's'}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {d.overHours.length > 0 ? (
        <section aria-label="Over hours">
          <h2 className="dash-title">Over hours</h2>
          <div className="dash-list">
            {d.overHours.map((o) => (
              <Link key={o.phaseId} href={`/projects/${o.projectId}`} className="dash-item" data-over={o.phaseId}>
                <div className="dash-item-main">
                  <strong>
                    {o.projectTitle} · {o.phaseName}
                  </strong>
                  <span>
                    {hours(o.actualMinutes)} of {hours(o.estimatedMinutes)}
                  </span>
                </div>
                <span className="dash-meta dash-meta--late">+{hours(o.overMinutes)}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
