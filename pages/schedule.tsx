import { useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import { localIsoDate } from '@/lib/invoice'
import { addDays, coversDay, type ScheduledPhase } from '@/lib/workflow'

/**
 * A week of scheduled phases across every job, Monday first. Deliberately
 * minimal: a phase gets a start date, an optional end date and the people on
 * it. No dependencies, no levelling, no clash detection.
 */

type Team = { id: string; name: string; role: string }
type Week = {
  days: string[]
  phases: ScheduledPhase[]
  unscheduled: ScheduledPhase[]
  team: Team[]
  canEdit: boolean
}

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function dayLabel(d: string, i: number) {
  return `${DOW[i]} ${MON[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`
}

export default function SchedulePage() {
  const router = useRouter()
  const [anchor, setAnchor] = useState<string>(() => localIsoDate())
  const [week, setWeek] = useState<Week | null>(null)
  // A one-person company has nobody to assign: hide the people picker and labels.
  const solo = (week?.team.length ?? 0) <= 1
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<ScheduledPhase | null>(null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [people, setPeople] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const today = localIsoDate()

  const load = useCallback(async () => {
    const h = await authHeaders()
    if (!h) {
      void router.replace('/auth/login?next=/schedule')
      return
    }
    const r = await fetch(`/api/schedule?start=${anchor}`, { headers: h })
    const b = await r.json().catch(() => ({}))
    if (!r.ok) {
      setError(b.error ?? 'Could not load the schedule. Check your signal.')
      return
    }
    setWeek(b)
  }, [anchor, router])

  useEffect(() => {
    void load()
  }, [load])

  function open(p: ScheduledPhase) {
    setEditing(p)
    setStart(p.scheduledDate ?? anchor)
    setEnd(p.scheduledEndDate ?? '')
    setPeople(p.assignees.map((a) => a.id))
    setError(null)
  }

  async function save(clear = false) {
    if (!editing) return
    setSaving(true)
    setError(null)
    const h = await authHeaders()
    const r = h
      ? await fetch(`/api/phase/${editing.id}/schedule`, {
          method: 'PUT',
          headers: h,
          body: JSON.stringify(
            clear
              ? { scheduled_date: null, scheduled_end_date: null, assignee_ids: [] }
              : { scheduled_date: start || null, scheduled_end_date: end || null, assignee_ids: people },
          ),
        })
      : null
    const b = r ? await r.json().catch(() => ({})) : {}
    setSaving(false)
    if (!r?.ok) {
      setError(b.error ?? 'Could not save.')
      return
    }
    setEditing(null)
    await load()
  }

  return (
    <>
      <Head>
        <title>Schedule — PaperTrail</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <h1 className="crm-title">Schedule</h1>
          <div className="sch-nav">
            <button type="button" className="btn-secondary" onClick={() => setAnchor(addDays(week?.days[0] ?? anchor, -7))}>
              ‹ Prev
            </button>
            <button type="button" className="btn-secondary" onClick={() => setAnchor(today)}>
              This week
            </button>
            <button type="button" className="btn-secondary" onClick={() => setAnchor(addDays(week?.days[0] ?? anchor, 7))}>
              Next ›
            </button>
          </div>
        </div>
        {error && !editing ? (
          <p className="wiz-error" role="alert">
            {error}
          </p>
        ) : null}
        {!week ? (
          <p className="crm-empty">Loading…</p>
        ) : (
          <>
            <ol className="sch-week">
              {week.days.map((d, i) => {
                const list = week.phases.filter((p) => coversDay(p, d))
                return (
                  <li key={d} className={`sch-day${d === today ? ' sch-day--today' : ''}`} data-day={d}>
                    <h2 className="sch-day-title">{dayLabel(d, i)}</h2>
                    {list.length === 0 ? <p className="sch-none">Nothing scheduled</p> : null}
                    {list.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`sch-item sch-item--${p.status}`}
                        onClick={() => (week.canEdit ? open(p) : void router.push(`/projects/${p.projectId}`))}
                      >
                        <strong>{p.projectTitle}</strong>
                        <span>{p.name}</span>
                        {solo ? null : (
                          <span className="sch-people">
                            {p.assignees.length ? p.assignees.map((a) => a.name).join(', ') : 'Nobody assigned'}
                          </span>
                        )}
                      </button>
                    ))}
                  </li>
                )
              })}
            </ol>

            {week.canEdit && week.unscheduled.length > 0 ? (
              <section className="sch-unscheduled">
                <h2 className="sch-day-title">Not scheduled yet</h2>
                {week.unscheduled.map((p) => (
                  <button key={p.id} type="button" className="sch-item" onClick={() => open(p)}>
                    <strong>{p.projectTitle}</strong>
                    <span>{p.name}</span>
                  </button>
                ))}
              </section>
            ) : null}
          </>
        )}

        {editing ? (
          <div className="sch-sheet" role="dialog" aria-label={`Schedule ${editing.name}`}>
            <div className="sch-sheet-body">
              <p className="wiz-kicker">{editing.projectTitle}</p>
              <h2 className="wiz-title" style={{ fontSize: '1.4rem' }}>
                {editing.name}
              </h2>
              <label className="field-label" htmlFor="sch-start">
                Start
              </label>
              <input id="sch-start" type="date" className="field-input" value={start} onChange={(e) => setStart(e.target.value)} />
              <label className="field-label" htmlFor="sch-end">
                Through (optional, for multi-day phases)
              </label>
              <input id="sch-end" type="date" className="field-input" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
              {solo ? null : <p className="field-label">Who’s on it</p>}
              {solo ? null : week?.team.map((t) => (
                <label key={t.id} className="sch-person">
                  <input
                    type="checkbox"
                    checked={people.includes(t.id)}
                    onChange={(e) =>
                      setPeople((cur) => (e.target.checked ? [...cur, t.id] : cur.filter((x) => x !== t.id)))
                    }
                  />
                  {t.name}
                </label>
              ))}
              {error ? (
                <p className="wiz-error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="wiz-actions">
                <button type="button" className="wiz-btn wiz-btn--back" onClick={() => setEditing(null)} disabled={saving}>
                  Cancel
                </button>
                <button type="button" className="wiz-btn wiz-btn--next" onClick={() => void save()} disabled={saving || !start}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
              {editing.scheduledDate ? (
                <button type="button" className="auth-link sch-clear" onClick={() => void save(true)} disabled={saving}>
                  Take it off the schedule
                </button>
              ) : null}
              <Link href={`/projects/${editing.projectId}`} className="auth-link sch-clear">
                Open the job
              </Link>
            </div>
          </div>
        ) : null}
      </main>
    </>
  )
}
