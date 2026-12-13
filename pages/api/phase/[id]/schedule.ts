import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { parseSchedulePatch, schedulePhase } from '@/lib/workflow-server'

/**
 * PUT { scheduled_date, scheduled_end_date, assignee_ids } — put a phase on the
 * schedule and say who is on it. Owner/admin only. Null dates take it off.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PUT') {
    res.setHeader('Allow', 'PUT')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const phaseId = routeParam(req, 'id')
  if (!phaseId) return res.status(400).json({ error: 'Invalid phase id.' })

  const patch = parseSchedulePatch(req.body)
  if (typeof patch === 'string') return res.status(400).json({ error: patch })

  const r = await schedulePhase(getServiceRoleClient(), {
    companyId: caller.companyId,
    phaseId,
    patch,
    actorId: caller.id,
  })
  if (!r.ok) return res.status(r.status).json({ error: r.error })
  return res.status(200).json({ ok: true })
}
