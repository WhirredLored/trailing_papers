import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { loadLaborLines, parseAssignments, saveLaborLineAssignments } from '@/lib/phase-server'

/**
 * GET — the approved estimate's labor lines, each with its hours, current
 *       phase, and a suggestion only where exactly one phase matches.
 * PUT — { assignments: [{ estimate_line_id, phase_id | null }] }. Owner/admin.
 *       Each phase's estimated hours are recomputed from its lines.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, req.method === 'PUT' ? ['owner', 'admin'] : undefined)
  if (!caller) return
  const projectId = routeParam(req, 'id')
  if (!projectId) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()

  const { data: project } = await db
    .from('project')
    .select('id, title')
    .eq('id', projectId)
    .eq('company_id', caller.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return res.status(404).json({ error: 'Project not found.' })

  if (req.method === 'PUT') {
    const assignments = parseAssignments(req.body)
    if (typeof assignments === 'string') return res.status(400).json({ error: assignments })
    const out = await saveLaborLineAssignments(db, {
      companyId: caller.companyId,
      actorId: caller.id,
      projectId,
      assignments,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ saved: out.saved })
  }

  const out = await loadLaborLines(db, { companyId: caller.companyId, projectId })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res
    .status(200)
    .json({ project, estimate: out.estimate, lines: out.lines, phases: out.phases })
}
