import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { authHeaders } from '@/lib/supabase-browser'
import {
  PHASE_STATUSES,
  elapsedMinutes,
  formatClock,
  formatMinutes,
  formatVarianceBp,
  validateManualTimes,
  variance as computeVariance,
  type EntryRow,
  type PhaseRow,
  type PhaseStatus,
  type ProjectBoard,
  type TemplateWithItems,
  type Variance,
} from '@/lib/phase'
import type { UnsignedChangeOrder } from '@/components/WorkGateBanner'

/**
 * Phases and hours on a project (C15) — built for a phone in a gloved hand.
 *
 * One big start/stop per phase, the running clock always visible, a "forgot to
 * start it" path, and estimated vs actual up top where it cannot be missed: that
 * comparison is what makes the next estimate accurate.
 *
 * The timer lives in the database. Closing the app, reloading or switching
 * phones never loses it; this component only ever reads it back.
 */

interface Props {
  projectId: string
  canManage: boolean
  currentUserId: string | null
}

export interface Gate {
  unsigned: UnsignedChangeOrder[]
  retry: () => Promise<void>
}

async function call(path: string, init: { method: string; body?: unknown }) {
  const headers = await authHeaders()
  if (!headers) throw new Error('Your session expired. Sign in again.')
  const res = await fetch(path, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { ok: res.ok, status: res.status, body }
}

function todayLocal(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export default function PhaseBoard({ projectId, canManage, currentUserId }: Props) {
  const [board, setBoard] = useState<ProjectBoard | null>(null)
  const [skewMs, setSkewMs] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [gate, setGate] = useState<Gate | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await call(`/api/project/${projectId}/phases`, { method: 'GET' })
      if (!r.ok) throw new Error((r.body.error as string) ?? 'Could not load phases.')
      const b = r.body as unknown as ProjectBoard
      setSkewMs(new Date(b.serverNow).getTime() - Date.now())
      setBoard(b)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load phases.')
    }
  }, [projectId])

  useEffect(() => {
    void load()
    // Coming back to the app (unlocking the phone) re-reads the timer, so a
    // timer started or stopped on another device is never shown stale.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [load])

  const running = board?.running ?? null
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])

  /**
   * Run a write that may hit the work gate. A 409 carrying work_gate shows the
   * NOT APPROVED warning; "proceed anyway" retries with the acknowledgement,
   * which the server records before it writes.
   */
  async function gated(
    key: string,
    path: string,
    method: string,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    setBusy(key)
    setError(null)
    try {
      const r = await call(path, { method, body })
      if (r.status === 409 && Array.isArray(r.body.work_gate)) {
        setGate({
          unsigned: r.body.work_gate as UnsignedChangeOrder[],
          retry: async () => {
            setGate(null)
            await gated(key, path, method, { ...body, work_gate_acknowledged: true })
          },
        })
        return false
      }
      if (!r.ok) throw new Error((r.body.error as string) ?? 'That did not save.')
      await load()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save.')
      return false
    } finally {
      setBusy(null)
    }
  }

  async function plain(
    key: string,
    path: string,
    method: string,
    body?: unknown,
  ): Promise<boolean> {
    setBusy(key)
    setError(null)
    try {
      const r = await call(path, { method, body })
      if (!r.ok) throw new Error((r.body.error as string) ?? 'That did not save.')
      await load()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save.')
      return false
    } finally {
      setBusy(null)
    }
  }

  const serverNow = new Date(now + skewMs)

  // Live actuals: the board's figures were computed at load; a running timer
  // on this project keeps counting here.
  const phases = useMemo(() => {
    if (!board) return []
    return board.phases.map((p) => {
      if (!running || running.entry.phase_id !== p.id || !board) return p
      const atLoad = elapsedMinutes(running.entry.started_at, new Date(board.serverNow))
      const nowMin = elapsedMinutes(running.entry.started_at, serverNow)
      const est = p.variance.estimatedMinutes
      return { ...p, variance: computeVariance(est, p.variance.actualMinutes - atLoad + nowMin) }
    })
    // serverNow changes every tick; that is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, running, now, skewMs])

  if (!board) return <p className="settings-loading">{error ?? 'Loading phases...'}</p>

  const runningHere = running && running.projectId === projectId
  const runningSeconds = running
    ? Math.max(0, (serverNow.getTime() - new Date(running.entry.started_at).getTime()) / 1000)
    : 0

  return (
    <div className="ph-board">
      {gate && <GateDialog gate={gate} onCancel={() => setGate(null)} />}

      <Rollup phases={phases} />

      {running && (
        <div className={`ph-running${runningHere ? '' : ' ph-running--elsewhere'}`} role="status">
          <div>
            <div className="ph-running-label">
              {runningHere ? 'Clock running' : 'Clock running on another project'}
            </div>
            <div className="ph-running-phase">
              {running.phaseName ?? 'Phase'}
              {!runningHere && running.projectTitle ? (
                <>
                  {' '}
                  · <Link href={`/projects/${running.projectId}`}>{running.projectTitle}</Link>
                </>
              ) : null}
            </div>
            <div className="ph-clock" aria-live="off">
              {formatClock(runningSeconds)}
            </div>
          </div>
          <button
            type="button"
            className="ph-btn ph-btn--stop"
            disabled={busy !== null}
            onClick={() => void plain('stop', '/api/time-entry/timer', 'DELETE')}
          >
            {busy === 'stop' ? 'Stopping…' : 'Stop'}
          </button>
        </div>
      )}

      {error && <p className="auth-error">{error}</p>}

      {phases.length === 0 ? (
        <NoPhases projectId={projectId} canManage={canManage} onApplied={load} />
      ) : (
        <ol className="ph-list">
          {phases.map((p) => (
            <PhaseCard
              key={p.id}
              phase={p}
              canManage={canManage}
              isRunning={Boolean(running && running.entry.phase_id === p.id)}
              runningElsewhereName={
                running && running.entry.phase_id !== p.id
                  ? (running.phaseName ?? 'another phase')
                  : null
              }
              busy={busy}
              onStart={() =>
                void gated(`start:${p.id}`, '/api/time-entry/timer', 'POST', { phase_id: p.id })
              }
              onStop={() => void plain('stop', '/api/time-entry/timer', 'DELETE')}
              onStatus={(status) =>
                void gated(`status:${p.id}`, `/api/phase/${p.id}`, 'PATCH', { status })
              }
              onSave={(patch) => plain(`save:${p.id}`, `/api/phase/${p.id}`, 'PATCH', patch)}
              onDelete={() => void plain(`delete:${p.id}`, `/api/phase/${p.id}`, 'DELETE')}
            />
          ))}
        </ol>
      )}

      {phases.length > 0 && (
        <ManualEntry
          phases={phases}
          serverNow={serverNow}
          busy={busy === 'manual'}
          onSubmit={(body) => gated('manual', '/api/time-entry', 'POST', body)}
        />
      )}

      {canManage && phases.length > 0 && (
        <div className="settings-section ph-admin">
          <h3 className="settings-section-title">Plan</h3>
          <div className="ph-admin-links">
            {board.hasBaseEstimate ? (
              <Link href={`/projects/${projectId}/phase-hours`} className="btn-secondary">
                Assign estimate hours to phases
                {board.assignedLineCount > 0 ? ` (${board.assignedLineCount} lines assigned)` : ''}
              </Link>
            ) : (
              <span className="field-hint">
                Estimated hours can come from the approved estimate once the client signs it. Until
                then, type them in per phase.
              </span>
            )}
            <Link href="/settings/phases" className="btn-secondary">
              Edit phase templates
            </Link>
          </div>
          <AddPhase projectId={projectId} onAdded={load} />
          <ApplyTemplate projectId={projectId} onApplied={load} hasPhases />
        </div>
      )}

      <EntryList
        entries={board.entries}
        currentUserId={currentUserId}
        canManage={canManage}
        busy={busy}
        onDelete={(id) => void plain(`entry:${id}`, `/api/time-entry/${id}`, 'DELETE')}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------

function varianceText(v: Variance): string {
  if (v.state === 'no_estimate') return 'no estimate'
  if (v.varianceBp === null)
    return v.varianceMinutes === 0 ? 'on estimate' : `${formatMinutes(v.varianceMinutes ?? 0)} over`
  const word = v.state === 'over' ? 'over' : v.state === 'under' ? 'under' : 'on estimate'
  return `${formatVarianceBp(v.varianceBp)} · ${word}`
}

function Bar({ v }: { v: Variance }) {
  if (v.estimatedMinutes === null || v.estimatedMinutes === 0) return null
  const pct = Math.min(100, (v.actualMinutes / v.estimatedMinutes) * 100)
  const over = v.actualMinutes > v.estimatedMinutes
  return (
    <div className="ph-bar" aria-hidden="true">
      <div className={`ph-bar-fill ph-bar-fill--${v.state}`} style={{ width: `${pct}%` }} />
      {over && <div className="ph-bar-over" />}
    </div>
  )
}

function Rollup({ phases }: { phases: PhaseRow[] }) {
  // Recompute from the live phase figures so a running clock moves the total.
  let est = 0
  let actOnEst = 0
  let unest = 0
  let anyEst = false
  for (const p of phases) {
    if (p.variance.estimatedMinutes === null) unest += p.variance.actualMinutes
    else {
      anyEst = true
      est += p.variance.estimatedMinutes
      actOnEst += p.variance.actualMinutes
    }
  }
  const v = computeVariance(anyEst ? est : null, anyEst ? actOnEst : unest)
  return (
    <section
      className={`ph-rollup ph-rollup--${v.state}`}
      aria-label="Estimated versus actual hours"
    >
      <div className="ph-rollup-figs">
        <div>
          <span>Estimated</span>
          <strong>{v.estimatedMinutes === null ? '—' : formatMinutes(v.estimatedMinutes)}</strong>
        </div>
        <div>
          <span>Actual</span>
          <strong>{formatMinutes(actOnEst + unest)}</strong>
        </div>
        <div className="ph-rollup-var">
          <span>Variance</span>
          <strong>{varianceText(v)}</strong>
        </div>
      </div>
      <Bar v={v} />
      {anyEst && unest > 0 && (
        <p className="field-hint">
          {formatMinutes(unest)} logged on phases with no estimate — shown, not counted as over.
        </p>
      )}
    </section>
  )
}

function PhaseCard(props: {
  phase: PhaseRow
  canManage: boolean
  isRunning: boolean
  runningElsewhereName: string | null
  busy: string | null
  onStart: () => void
  onStop: () => void
  onStatus: (s: PhaseStatus) => void
  onSave: (patch: Record<string, unknown>) => Promise<boolean>
  onDelete: () => void
}) {
  const { phase: p, canManage, isRunning, runningElsewhereName, busy } = props
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(p.name)
  const [hours, setHours] = useState(p.estimated_hours === null ? '' : String(p.estimated_hours))
  const [date, setDate] = useState(p.scheduled_date ?? '')
  const [notes, setNotes] = useState(p.notes ?? '')

  async function save() {
    const patch: Record<string, unknown> = { notes }
    if (canManage) {
      patch.name = name
      patch.scheduled_date = date || null
      if (!p.hours_from_estimate) patch.estimated_hours = hours === '' ? null : hours
    }
    if (await props.onSave(patch)) setEditing(false)
  }

  const v = p.variance
  return (
    <li className={`ph-card ph-card--${p.status}${isRunning ? ' ph-card--running' : ''}`}>
      <div className="ph-card-head">
        <div className="ph-card-title">
          <strong>{p.name}</strong>
          {p.scheduled_date && <span className="field-hint"> · {p.scheduled_date}</span>}
        </div>
        <select
          className="field-input ph-status"
          value={p.status}
          aria-label={`Status of ${p.name}`}
          disabled={busy !== null}
          onChange={(e) => props.onStatus(e.target.value as PhaseStatus)}
        >
          {PHASE_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      <div className="ph-card-figs">
        <span>
          Est{' '}
          <strong>{v.estimatedMinutes === null ? '—' : formatMinutes(v.estimatedMinutes)}</strong>
          {p.hours_from_estimate && <em> from estimate</em>}
        </span>
        <span>
          Actual <strong>{formatMinutes(v.actualMinutes)}</strong>
        </span>
        <span className={`ph-var ph-var--${v.state}`}>{varianceText(v)}</span>
      </div>
      <Bar v={v} />

      {isRunning ? (
        <button
          type="button"
          className="ph-btn ph-btn--stop"
          disabled={busy !== null}
          onClick={props.onStop}
        >
          {busy === 'stop' ? 'Stopping…' : `Stop ${p.name}`}
        </button>
      ) : (
        <button
          type="button"
          className={`ph-btn ${runningElsewhereName ? 'ph-btn--switch' : 'ph-btn--start'}`}
          disabled={busy !== null}
          onClick={props.onStart}
        >
          {busy === `start:${p.id}`
            ? 'Starting…'
            : runningElsewhereName
              ? `Switch to ${p.name}`
              : `Start ${p.name}`}
          {runningElsewhereName && busy !== `start:${p.id}` && (
            <span className="ph-btn-sub">stops {runningElsewhereName}</span>
          )}
        </button>
      )}

      {p.notes && !editing && <p className="ph-notes">{p.notes}</p>}

      {editing ? (
        <div className="ph-edit">
          {canManage && (
            <>
              <label className="field-label">
                Name
                <input
                  className="field-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="field-label">
                Estimated hours
                <input
                  className="field-input"
                  inputMode="decimal"
                  value={hours}
                  disabled={p.hours_from_estimate}
                  onChange={(e) => setHours(e.target.value)}
                />
                {p.hours_from_estimate && (
                  <span className="field-hint">
                    Set by the estimate lines assigned to this phase.
                  </span>
                )}
              </label>
              <label className="field-label">
                Scheduled
                <input
                  type="date"
                  className="field-input"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
            </>
          )}
          <label className="field-label">
            Notes
            <textarea
              className="field-input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <div className="ph-edit-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={busy !== null}
              onClick={() => void save()}
            >
              Save
            </button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
            {canManage && (
              <button
                type="button"
                className="btn-danger-outline"
                disabled={busy !== null || p.entryCount > 0}
                title={p.entryCount > 0 ? 'Time has been logged on this phase.' : undefined}
                onClick={props.onDelete}
              >
                Delete phase
              </button>
            )}
          </div>
        </div>
      ) : (
        <button type="button" className="ph-link" onClick={() => setEditing(true)}>
          {canManage ? 'Edit' : 'Notes'}
        </button>
      )}
    </li>
  )
}

function ManualEntry(props: {
  phases: PhaseRow[]
  serverNow: Date
  busy: boolean
  onSubmit: (body: Record<string, unknown>) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [phaseId, setPhaseId] = useState(props.phases[0]?.id ?? '')
  const [date, setDate] = useState(todayLocal())
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  if (!open) {
    return (
      <button type="button" className="ph-forgot" onClick={() => setOpen(true)}>
        Forgot to start the clock? Add time by hand
      </button>
    )
  }

  async function submit() {
    setProblem(null)
    if (!start || !end) return setProblem('Enter a start and an end time.')
    const startedAt = new Date(`${date}T${start}`).toISOString()
    // An end earlier than the start means the work ran past midnight.
    let endDate = new Date(`${date}T${end}`)
    if (endDate.getTime() <= new Date(startedAt).getTime())
      endDate = new Date(endDate.getTime() + 86_400_000)
    const endedAt = endDate.toISOString()
    const reason = validateManualTimes(startedAt, endedAt, props.serverNow)
    if (reason) return setProblem(reason)
    const ok = await props.onSubmit({
      phase_id: phaseId,
      started_at: startedAt,
      ended_at: endedAt,
      note,
    })
    if (ok) {
      setStart('')
      setEnd('')
      setNote('')
      setOpen(false)
    }
  }

  return (
    <div className="settings-section ph-manual">
      <h3 className="settings-section-title">Add time by hand</h3>
      <label className="field-label">
        Phase
        <select
          className="field-input"
          value={phaseId}
          onChange={(e) => setPhaseId(e.target.value)}
        >
          {props.phases.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <div className="ph-manual-row">
        <label className="field-label">
          Date
          <input
            type="date"
            className="field-input"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="field-label">
          Start
          <input
            type="time"
            className="field-input"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className="field-label">
          End
          <input
            type="time"
            className="field-input"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      <label className="field-label">
        Note (optional)
        <input className="field-input" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem && <p className="auth-error">{problem}</p>}
      <div className="ph-edit-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={props.busy}
          onClick={() => void submit()}
        >
          {props.busy ? 'Saving…' : 'Log time'}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function EntryList(props: {
  entries: EntryRow[]
  currentUserId: string | null
  canManage: boolean
  busy: string | null
  onDelete: (id: string) => void
}) {
  if (props.entries.length === 0) return null
  return (
    <div className="settings-section">
      <h3 className="settings-section-title">Time logged</h3>
      <ul className="ph-entries">
        {props.entries.map((e) => {
          const mine = e.user_id === props.currentUserId
          const day = new Date(e.started_at).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
          })
          const from = new Date(e.started_at).toLocaleTimeString(undefined, {
            hour: 'numeric',
            minute: '2-digit',
          })
          const to = e.ended_at
            ? new Date(e.ended_at).toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
              })
            : 'now'
          return (
            <li key={e.id} className="ph-entry">
              <div>
                <strong>{e.phase_name ?? 'Phase'}</strong> ·{' '}
                {e.ended_at ? formatMinutes(e.duration_minutes ?? 0) : 'running'}
                <div className="field-hint">
                  {day}, {from}–{to} · {mine ? 'you' : (e.user_name ?? 'crew')}
                  {e.source === 'manual' ? ' · added by hand' : ''}
                  {e.note ? ` · ${e.note}` : ''}
                </div>
              </div>
              {e.ended_at && (mine || props.canManage) && (
                <button
                  type="button"
                  className="btn-danger-sm"
                  disabled={props.busy !== null}
                  onClick={() => {
                    if (
                      window.confirm('Delete this time entry? It stays in the record as deleted.')
                    ) {
                      props.onDelete(e.id)
                    }
                  }}
                >
                  Delete
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function GateDialog({ gate, onCancel }: { gate: Gate; onCancel: () => void }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="workgate" role="alertdialog" aria-label="Change orders not approved">
      <div className="workgate-title">NOT APPROVED — do not proceed</div>
      <p className="workgate-text">
        {gate.unsigned.length === 1
          ? 'A change order on this job is'
          : `${gate.unsigned.length} change orders on this job are`}{' '}
        not signed by the client. Work done on {gate.unsigned.length === 1 ? 'it' : 'them'} now may
        not be paid for.
      </p>
      <ul className="workgate-list">
        {gate.unsigned.map((co) => (
          <li key={co.id}>
            <Link href={`/change-orders/${co.id}`}>
              CO #{co.number} — {co.title}
            </Link>
          </li>
        ))}
      </ul>
      <div className="ph-edit-actions">
        <button
          type="button"
          className="workgate-btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void gate.retry().finally(() => setBusy(false))
          }}
        >
          {busy ? 'Recording…' : 'I understand — proceeding anyway'}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function useTemplates() {
  const [templates, setTemplates] = useState<TemplateWithItems[] | null>(null)
  useEffect(() => {
    void (async () => {
      const r = await call('/api/phase-template', { method: 'GET' }).catch(() => null)
      if (r?.ok) setTemplates((r.body as { templates: TemplateWithItems[] }).templates)
    })()
  }, [])
  return templates
}

function ApplyTemplate(props: {
  projectId: string
  onApplied: () => Promise<void>
  hasPhases: boolean
}) {
  const templates = useTemplates()
  const [templateId, setTemplateId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = templateId || templates?.[0]?.id || ''

  if (!templates) return null
  if (templates.length === 0) {
    return (
      <p className="field-hint">
        No phase templates. <Link href="/settings/phases">Create one</Link>.
      </p>
    )
  }

  async function apply() {
    if (
      props.hasPhases &&
      !window.confirm('Add this template’s phases after the ones already here?')
    )
      return
    setBusy(true)
    setError(null)
    try {
      const r = await call(`/api/project/${props.projectId}/phases`, {
        method: 'POST',
        body: { template_id: chosen },
      })
      if (!r.ok) throw new Error((r.body.error as string) ?? 'Template not applied.')
      await props.onApplied()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Template not applied.')
    } finally {
      setBusy(false)
    }
  }

  const t = templates.find((x) => x.id === chosen)
  return (
    <div className="ph-apply">
      <label className="field-label">
        {props.hasPhases ? 'Add phases from a template' : 'Start from a template'}
        <select
          className="field-input"
          value={chosen}
          onChange={(e) => setTemplateId(e.target.value)}
        >
          {templates.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} ({x.items.length} phases)
            </option>
          ))}
        </select>
      </label>
      {t && <p className="field-hint">{t.items.map((i) => i.name).join(' → ')}</p>}
      <button
        type="button"
        className={props.hasPhases ? 'btn-secondary' : 'btn-sign'}
        disabled={busy}
        onClick={() => void apply()}
      >
        {busy ? 'Applying…' : 'Apply template'}
      </button>
      {error && <p className="auth-error">{error}</p>}
    </div>
  )
}

function AddPhase(props: { projectId: string; onAdded: () => Promise<void> }) {
  const [name, setName] = useState('')
  const [hours, setHours] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function add() {
    setBusy(true)
    setError(null)
    try {
      const r = await call(`/api/project/${props.projectId}/phases`, {
        method: 'POST',
        body: { name, estimated_hours: hours },
      })
      if (!r.ok) throw new Error((r.body.error as string) ?? 'Phase not added.')
      setName('')
      setHours('')
      await props.onAdded()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Phase not added.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ph-add">
      <label className="field-label">
        Add a phase
        <input
          className="field-input"
          placeholder="e.g. Gutter reset"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="field-label">
        Est. hours
        <input
          className="field-input"
          inputMode="decimal"
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="btn-secondary"
        disabled={busy || !name.trim()}
        onClick={() => void add()}
      >
        {busy ? 'Adding…' : 'Add'}
      </button>
      {error && <p className="auth-error">{error}</p>}
    </div>
  )
}

function NoPhases(props: {
  projectId: string
  canManage: boolean
  onApplied: () => Promise<void>
}) {
  if (!props.canManage) {
    return (
      <p className="crm-empty">No phases on this project yet. An owner or admin sets them up.</p>
    )
  }
  return (
    <div className="settings-section">
      <p className="crm-empty">No phases yet. Start from a template, or add your own.</p>
      <ApplyTemplate projectId={props.projectId} onApplied={props.onApplied} hasPhases={false} />
      <AddPhase projectId={props.projectId} onAdded={props.onApplied} />
    </div>
  )
}
