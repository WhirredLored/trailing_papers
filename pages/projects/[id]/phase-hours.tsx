import { useCallback, useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import { formatMinutes, hoursToMinutes, type Phase } from '@/lib/phase'

/**
 * Estimate hours → phases (C15 item 3).
 *
 * Each labor line on the approved estimate counts toward one phase. Where the
 * line's group or wording names exactly one phase it is pre-selected as a
 * suggestion; where it names two, or none, nothing is guessed — the contractor
 * picks. Nothing is saved until Save, and each phase's estimated hours are then
 * recomputed on the server from the lines assigned to it.
 */

interface LaborLine {
  id: string
  description: string
  group_label: string | null
  quantity: number
  unit: string
  hours: number | null
  phase_id: string | null
  suggested_phase_id: string | null
  candidate_phase_ids: string[]
}

interface Payload {
  project: { id: string; title: string }
  estimate: { id: string; version: number } | null
  lines: LaborLine[]
  phases: Phase[]
}

export default function PhaseHoursPage() {
  const router = useRouter()
  const projectId = typeof router.query.id === 'string' ? router.query.id : ''
  const [data, setData] = useState<Payload | null>(null)
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!projectId) return
    const headers = await authHeaders()
    if (!headers) return setError('Your session expired. Sign in again.')
    const res = await fetch(`/api/project/${projectId}/phase-lines`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return setError(body.error ?? 'Could not load the estimate lines.')
    const payload = body as Payload
    setData(payload)
    // Saved assignment first; otherwise the unambiguous suggestion; otherwise blank.
    const initial: Record<string, string> = {}
    for (const l of payload.lines) initial[l.id] = l.phase_id ?? l.suggested_phase_id ?? ''
    setChoice(initial)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  const phaseName = useMemo(() => new Map((data?.phases ?? []).map((p) => [p.id, p.name])), [data])

  const totals = useMemo(() => {
    const t = new Map<string, number>()
    for (const l of data?.lines ?? []) {
      const pid = choice[l.id]
      if (!pid || l.hours === null) continue
      t.set(pid, (t.get(pid) ?? 0) + (hoursToMinutes(l.hours) ?? 0))
    }
    return t
  }, [data, choice])

  async function save() {
    if (!data) return
    setBusy(true)
    setError(null)
    setSaved(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const assignments = data.lines.map((l) => ({
        estimate_line_id: l.id,
        phase_id: choice[l.id] || null,
      }))
      const res = await fetch(`/api/project/${projectId}/phase-lines`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ assignments }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Assignments not saved.')
      setSaved('Saved. Each phase now carries the hours of the lines assigned to it.')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assignments not saved.')
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <main className="crm-shell">
        <p className="settings-loading">{error ?? 'Loading...'}</p>
      </main>
    )
  }

  const unassigned = data.lines.filter((l) => !choice[l.id]).length

  return (
    <>
      <Head>
        <title>Estimate hours by phase — {data.project.title}</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <Link href={`/projects/${projectId}`} className="crm-back-link">
            ← Back to project
          </Link>
          <h1 className="crm-title">Estimate hours by phase</h1>
          <p className="field-hint">
            {data.project.title}
            {data.estimate ? ` · approved estimate v${data.estimate.version}` : ''}
          </p>
        </div>

        {!data.estimate ? (
          <p className="crm-empty">
            This project has no approved estimate yet. Hours come from the estimate the client
            signed; until then, type estimated hours on each phase.
          </p>
        ) : data.phases.length === 0 ? (
          <p className="crm-empty">Add phases to the project first.</p>
        ) : data.lines.length === 0 ? (
          <p className="crm-empty">The approved estimate has no labor lines.</p>
        ) : (
          <>
            <section className="co-figures" aria-label="Hours per phase">
              {data.phases.map((p) => (
                <div key={p.id}>
                  <span>{p.name}</span>
                  <strong>{formatMinutes(totals.get(p.id) ?? 0)}</strong>
                </div>
              ))}
            </section>
            <p className="field-hint">
              Only labor priced by the hour carries hours. A day-rate or per-square labor line can
              still be assigned so it is accounted for, but adds no hours — there is no honest
              conversion.
              {unassigned > 0
                ? ` ${unassigned} line${unassigned === 1 ? '' : 's'} not assigned.`
                : ''}
            </p>

            <ul className="ph-lines">
              {data.lines.map((l) => {
                const ambiguous =
                  !l.phase_id && !l.suggested_phase_id && l.candidate_phase_ids.length > 1
                const suggested =
                  !l.phase_id && l.suggested_phase_id && choice[l.id] === l.suggested_phase_id
                return (
                  <li key={l.id} className={`ph-line${choice[l.id] ? '' : ' ph-line--open'}`}>
                    <div className="ph-line-desc">
                      <strong>{l.description}</strong>
                      <div className="field-hint">
                        {l.group_label ? `${l.group_label} · ` : ''}
                        {l.quantity} {l.unit}
                        {l.hours === null
                          ? ' · no hours'
                          : ` · ${formatMinutes(hoursToMinutes(l.hours) ?? 0)}`}
                        {suggested ? ' · suggested' : ''}
                        {ambiguous
                          ? ` · could be ${l.candidate_phase_ids.map((id) => phaseName.get(id)).join(' or ')} — pick one`
                          : ''}
                      </div>
                    </div>
                    <select
                      className="field-input ph-line-select"
                      aria-label={`Phase for ${l.description}`}
                      value={choice[l.id] ?? ''}
                      onChange={(e) => setChoice((c) => ({ ...c, [l.id]: e.target.value }))}
                    >
                      <option value="">— not assigned —</option>
                      {data.phases.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </li>
                )
              })}
            </ul>

            {error && <p className="auth-error">{error}</p>}
            {saved && <p className="co-message">{saved}</p>}
            <button
              type="button"
              className="btn-sign btn-sign--block"
              disabled={busy}
              onClick={() => void save()}
            >
              {busy ? 'Saving…' : 'Save assignments'}
            </button>
          </>
        )}
      </main>
    </>
  )
}
