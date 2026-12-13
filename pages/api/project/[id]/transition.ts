import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { transitionProject } from '@/lib/workflow-server'

/**
 * POST { to } — move a project along the pipeline. Owner/admin only. The
 * database re-checks the move under a row lock (transition_project) and records
 * an audit event; an illegal move is a 409 with the reason.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const projectId = routeParam(req, 'id')
  if (!projectId) return res.status(400).json({ error: 'Invalid project id.' })

  const r = await transitionProject(getServiceRoleClient(), {
    companyId: caller.companyId,
    projectId,
    to: req.body?.to,
    actorId: caller.id,
  })
  if (!r.ok) return res.status(r.status).json({ error: r.error })
  return res.status(200).json({ from: r.from, to: r.to })
}
