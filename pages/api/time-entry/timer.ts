import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import {
  loadPhase,
  loadRunningTimer,
  passWorkGate,
  startTimer,
  stopTimer,
  stopTimerAt,
} from '@/lib/phase-server'
import { advanceProject } from '@/lib/workflow-server'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The caller's one timer. It lives in the database, not the page, so closing
 * the app or reloading never loses it.
 *
 * GET    — the running timer, or null.
 * POST   — { phase_id, note? } starts one; a timer already running elsewhere
 *          is stopped at the same instant (the switch). Passes the work gate.
 * DELETE — stops it. Idempotent. With { entry_id, ended_at } (C17, a stop
 *          tapped with no signal and synced later) it stops that entry at
 *          that time, if it is still running; replays change nothing.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const caller = await requireUser(req, res)
  if (!caller) return
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const running = await loadRunningTimer(db, { companyId: caller.companyId, userId: caller.id })
    return res.status(200).json({ running, serverNow: new Date().toISOString() })
  }

  if (req.method === 'POST') {
    const body = (req.body ?? {}) as { phase_id?: unknown; note?: unknown }
    if (typeof body.phase_id !== 'string' || body.phase_id.length === 0) {
      return res.status(400).json({ error: 'Pick a phase.' })
    }
    const note =
      typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 2000) : null
    const phase = await loadPhase(db, { companyId: caller.companyId, id: body.phase_id })
    if (!phase) return res.status(404).json({ error: 'Phase not found.' })

    const gate = await passWorkGate(db, req, caller, phase.project_id, 'time_entry')
    if (!gate.proceed) return res.status(gate.status).json(gate.body)

    const out = await startTimer(db, {
      companyId: caller.companyId,
      userId: caller.id,
      phaseId: phase.id,
      note,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    await advanceProject(db, {
      companyId: caller.companyId,
      projectId: phase.project_id,
      event: 'work',
      actorId: caller.id,
    })
    return res
      .status(200)
      .json({ started: out.started, stopped: out.stopped, unchanged: out.unchanged })
  }

  // A stopped clock may be the last thing keeping a finished job from Complete.
  const finishedOn = (projectId: string) =>
    advanceProject(db, {
      companyId: caller.companyId,
      projectId,
      event: 'finished',
      actorId: caller.id,
    })

  if (req.method === 'DELETE') {
    const body = (req.body ?? {}) as { entry_id?: unknown; ended_at?: unknown }
    if (body.entry_id !== undefined) {
      if (typeof body.entry_id !== 'string' || !UUID.test(body.entry_id))
        return res.status(400).json({ error: 'Invalid entry id.' })
      if (typeof body.ended_at !== 'string' || Number.isNaN(new Date(body.ended_at).getTime()))
        return res.status(400).json({ error: 'Invalid stop time.' })
      const at = await stopTimerAt(db, {
        companyId: caller.companyId,
        userId: caller.id,
        entryId: body.entry_id.toLowerCase(),
        endedAt: body.ended_at,
      })
      if (!at.ok) return res.status(at.status).json({ error: at.error })
      if (at.stopped) await finishedOn(at.stopped.project_id)
      return res.status(200).json({ stopped: at.stopped, already_stopped: at.alreadyStopped })
    }
    const out = await stopTimer(db, { companyId: caller.companyId, userId: caller.id })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    if (out.stopped) await finishedOn(out.stopped.project_id)
    return res.status(200).json({ stopped: out.stopped })
  }

  res.setHeader('Allow', 'GET, POST, DELETE')
  return res.status(405).json({ error: 'Method not allowed.' })
}
