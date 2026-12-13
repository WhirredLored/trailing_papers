import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import {
  deletePhase,
  loadPhase,
  parsePhasePatch,
  passWorkGate,
  updatePhase,
} from '@/lib/phase-server'
import { advanceProject } from '@/lib/workflow-server'

/**
 * PATCH  — crew may change status and notes; owner/admin anything. A status
 *          change passes the work gate (warn, record, never block).
 * DELETE — soft delete; refused while the phase has logged time. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PATCH' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'PATCH, DELETE')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(
    req,
    res,
    req.method === 'DELETE' ? ['owner', 'admin'] : undefined,
  )
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()
  const phase = await loadPhase(db, { companyId: caller.companyId, id })
  if (!phase) return res.status(404).json({ error: 'Phase not found.' })

  if (req.method === 'DELETE') {
    const out = await deletePhase(db, { companyId: caller.companyId, actorId: caller.id, phase })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ ok: true })
  }

  const patch = parsePhasePatch(req.body, caller.role)
  if (typeof patch === 'string') {
    return res.status(patch.startsWith('Only an owner') ? 403 : 400).json({ error: patch })
  }
  if (patch.status && patch.status !== phase.status) {
    const gate = await passWorkGate(db, req, caller, phase.project_id, 'phase_log')
    if (!gate.proceed) return res.status(gate.status).json(gate.body)
  }
  const out = await updatePhase(db, { companyId: caller.companyId, phase, patch })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  if (patch.status && patch.status !== phase.status && patch.status !== 'not_started') {
    await advanceProject(db, {
      companyId: caller.companyId,
      projectId: phase.project_id,
      event: patch.status === 'complete' ? 'finished' : 'work',
      actorId: caller.id,
    })
  }
  return res.status(200).json({ phase: out.phase })
}
