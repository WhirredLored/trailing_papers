import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { createManualEntry, loadPhase, parseManualEntry, passWorkGate } from '@/lib/phase-server'

/**
 * POST { phase_id, started_at, ended_at, note?, id?, created_offline?, source? }
 * — "I forgot to start it", or (C17) an entry queued on the phone with no
 * signal: `id` is the phone's idempotency key, so a replayed sync returns 200
 * with the same entry instead of logging it twice.
 * Logged for the caller only. An overlap with the caller's other time (a
 * running timer included) is refused by the database.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const parsed = parseManualEntry(req.body, new Date())
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed })

  const db = getServiceRoleClient()
  const phase = await loadPhase(db, { companyId: caller.companyId, id: parsed.phaseId })
  if (!phase) return res.status(404).json({ error: 'Phase not found.' })

  const gate = await passWorkGate(db, req, caller, phase.project_id, 'time_entry')
  if (!gate.proceed) return res.status(gate.status).json(gate.body)

  const out = await createManualEntry(db, {
    companyId: caller.companyId,
    userId: caller.id,
    phase,
    startedAt: parsed.startedAt,
    endedAt: parsed.endedAt,
    note: parsed.note,
    id: parsed.id,
    source: parsed.source,
    createdOffline: parsed.createdOffline,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(out.duplicate ? 200 : 201).json({ entry: out.entry })
}
