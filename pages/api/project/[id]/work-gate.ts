import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { accessFromRequest } from '@/lib/signature-server'
import { acknowledgeWorkGate, type WorkGateContext } from '@/lib/change-order-server'

const CONTEXTS: WorkGateContext[] = ['project_view', 'field_capture', 'phase_log', 'time_entry']

/**
 * POST { context } — "I saw NOT APPROVED and I am proceeding anyway."
 *
 * Warn, never block (C12 item 4). This route only records the acknowledgement,
 * with who, when, where from, and exactly which unsigned change orders were on
 * the banner at that moment.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const projectId = routeParam(req, 'id')
  if (!projectId) return res.status(400).json({ error: 'Invalid project id.' })

  const context = (req.body?.context ?? 'project_view') as WorkGateContext
  if (!CONTEXTS.includes(context)) return res.status(400).json({ error: 'Unknown context.' })

  const db = getServiceRoleClient()
  const { data: project } = await db
    .from('project')
    .select('id')
    .eq('id', projectId)
    .eq('company_id', caller.companyId)
    .maybeSingle()
  if (!project) return res.status(404).json({ error: 'Project not found.' })

  const access = accessFromRequest(req)
  const result = await acknowledgeWorkGate(db, {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    actorEmail: caller.email,
    context,
    ip: access.ip,
    userAgent: access.userAgent,
  })
  if (!result.ok) return res.status(result.status).json({ error: result.error })
  return res.status(200).json({ acknowledged: result.acknowledged, eventId: result.eventId })
}
