import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { authHeaders } from '@/lib/supabase-browser'
import { humanStatus } from '@/lib/labels'
import type { ProjectBoard } from '@/lib/phase'
import Icon from './Icon'
import OfflineSave from './OfflineSave'

/**
 * The top of a job: what it is, where it stands, and the three things done on
 * site — clock in, take photos, write up a change — one tap each. The clock
 * hands off to the phase board, which owns the timer (work gate, offline queue),
 * so there is exactly one way a timer starts.
 */
type Project = {
  id: string
  title: string
  status: string
  property: { address_line1: string | null; client: { name: string } | null } | null
}

/** The phase a "Clock in" means: the one under way, else the next not started. */
export function currentPhase(phases: ProjectBoard['phases']) {
  return (
    phases.find((p) => p.status === 'in_progress') ??
    phases.find((p) => p.status === 'not_started') ??
    phases.find((p) => p.status === 'blocked') ??
    null
  )
}

function hrs(min: number | null | undefined) {
  if (min === null || min === undefined) return '—'
  const h = min / 60
  return Number.isInteger(h) ? String(h) : h.toFixed(1)
}

export default function JobHub({
  project,
  onClock,
  onPhoto,
}: {
  project: Project
  onClock: (phaseId: string | null) => void
  onPhoto: () => void
}) {
  const [board, setBoard] = useState<ProjectBoard | null>(null)

  const load = useCallback(async () => {
    const h = await authHeaders()
    if (!h) return
    const r = await fetch(`/api/project/${project.id}/phases`, { headers: h }).catch(() => null)
    if (r?.ok) setBoard(await r.json())
  }, [project.id])

  useEffect(() => {
    void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    const onTimer = () => void load()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pt-timer-changed', onTimer)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pt-timer-changed', onTimer)
    }
  }, [load])

  const phases = board?.phases ?? []
  const done = phases.filter((p) => p.status === 'complete').length
  const next = currentPhase(phases)
  const runningHere =
    board?.running && board.running.projectId === project.id ? board.running : null
  const est = board?.rollup.estimatedMinutes ?? null
  const actual = board?.rollup.totalActualMinutes ?? 0
  const pct = phases.length ? Math.round((done / phases.length) * 100) : 0
  const where = [project.property?.client?.name, project.property?.address_line1]
    .filter(Boolean)
    .join(' · ')

  return (
    <section className="hub" aria-label="Job">
      <span className={`hub-chip hub-chip--${project.status}`}>{humanStatus(project.status)}</span>
      <h1 className="hub-title">{project.title}</h1>
      {where ? <p className="hub-where">{where}</p> : null}

      <div className="hub-actions">
        <button
          type="button"
          className={`hub-action hub-action--primary${runningHere ? ' hub-action--running' : ''}`}
          onClick={() => onClock(runningHere ? null : (next?.id ?? null))}
          data-hub="clock"
        >
          <Icon name="clock" size={32} strokeWidth={2.2} />
          {runningHere ? 'On the clock' : 'Clock in'}
        </button>
        <button type="button" className="hub-action" onClick={onPhoto} data-hub="photo">
          <Icon name="camera" size={32} strokeWidth={2.2} />
          Photo
        </button>
        <Link href={`/projects/${project.id}/capture`} className="hub-action" data-hub="change">
          <Icon name="change" size={32} strokeWidth={2.2} />
          Change
        </Link>
      </div>

      {phases.length > 0 ? (
        <div className="hub-progress">
          <div className="hub-progress-head">
            <span>
              {done} of {phases.length} phases done
              {next ? (
                <>
                  {' · '}
                  <strong>{runningHere?.phaseName ?? next.name}</strong>
                </>
              ) : null}
            </span>
            <span>
              {hrs(actual)} / {hrs(est)} h
            </span>
          </div>
          <div className="hub-bar" aria-hidden="true">
            <div style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : board ? (
        <p className="hub-where">No phases yet — add them on the Phases tab.</p>
      ) : null}

      <OfflineSave projectId={project.id} title={project.title} />
    </section>
  )
}
