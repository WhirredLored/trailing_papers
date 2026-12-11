import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import {
  loadPhase,
  loadRunningTimer,
  passWorkGate,
  startTimer,
  stopTimer,
} from '@/lib/phase-server'

/**
 * The caller's one timer. It lives in the database, not the page, so closing
 * the app or reloading never loses it.
 *
 * GET    — the running timer, or null.
 * POST   — { phase_id, note? } starts one; a timer already running elsewhere
 *          is stopped at the same instant (the switch). Passes the work gate.
 * DELETE — stops it. Idempotent.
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
    return res
      .status(200)
      .json({ started: out.started, stopped: out.stopped, unchanged: out.unchanged })
  }

  if (req.method === 'DELETE') {
    const out = await stopTimer(db, { companyId: caller.companyId, userId: caller.id })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ stopped: out.stopped })
  }

  res.setHeader('Allow', 'GET, POST, DELETE')
  return res.status(405).json({ error: 'Method not allowed.' })
}
