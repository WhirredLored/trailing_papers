import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { createChangeOrder, isReason, loadProjectContract } from '@/lib/change-order-server'

/**
 * GET  ?project_id=  — the project's change orders, its contract picture
 *                      (original, approved changes, contract total, drift) and
 *                      the unsigned list that drives the work gate.
 * POST { project_id, title, reason? } — start a change order from the builder.
 *
 * Any role: crew on site are exactly who discovers a change. Issuing it to the
 * client is owner/admin only (see [id].ts).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const caller = await requireUser(req, res)
  if (!caller) return
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : ''
    if (!projectId) return res.status(400).json({ error: 'project_id is required.' })
    // Tenancy: the service-role client bypasses RLS, so this filter is the control.
    const { data: project } = await db
      .from('project')
      .select('id')
      .eq('id', projectId)
      .eq('company_id', caller.companyId)
      .is('deleted_at', null)
      .maybeSingle()
    if (!project) return res.status(404).json({ error: 'Project not found.' })
    return res
      .status(200)
      .json(await loadProjectContract(db, { companyId: caller.companyId, projectId }))
  }

  if (req.method === 'POST') {
    const body = (req.body ?? {}) as Record<string, unknown>
    const projectId = typeof body.project_id === 'string' ? body.project_id : ''
    const title = typeof body.title === 'string' ? body.title : ''
    if (!projectId) return res.status(400).json({ error: 'project_id is required.' })
    if (body.reason !== undefined && !isReason(body.reason))
      return res.status(400).json({ error: 'Unknown reason.' })
    const result = await createChangeOrder(db, {
      companyId: caller.companyId,
      projectId,
      actorId: caller.id,
      title,
      reason: isReason(body.reason) ? body.reason : 'other',
    })
    if (!result.ok) return res.status(result.status).json({ error: result.error })
    return res.status(201).json(result.changeOrder)
  }

  res.setHeader('Allow', 'GET, POST')
  return res.status(405).json({ error: 'Method not allowed.' })
}
