import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { applyTemplate, createPhase, loadProjectBoard } from '@/lib/phase-server'

/**
 * GET  — the project's phases with estimated vs actual, recent time, and the
 *        caller's running timer (wherever it is).
 * POST — { template_id } applies a template (copies its phases), or
 *        { name, estimated_hours? } adds an ad-hoc phase. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const projectId = routeParam(req, 'id')
  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    if (!projectId) return res.status(400).json({ error: 'Missing id.' })
    const out = await loadProjectBoard(getServiceRoleClient(), {
      companyId: caller.companyId,
      projectId,
      userId: caller.id,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json(out.board)
  }
  if (req.method === 'POST') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    if (!projectId) return res.status(400).json({ error: 'Missing id.' })
    const db = getServiceRoleClient()
    const body = (req.body ?? {}) as {
      template_id?: unknown
      name?: unknown
      estimated_hours?: unknown
    }

    if (typeof body.template_id === 'string' && body.template_id.length > 0) {
      const out = await applyTemplate(db, {
        companyId: caller.companyId,
        actorId: caller.id,
        projectId,
        templateId: body.template_id,
      })
      if (!out.ok) return res.status(out.status).json({ error: out.error })
      return res.status(201).json({ phases: out.phases })
    }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 1 || name.length > 200)
      return res.status(400).json({ error: 'A phase needs a name.' })
    let estimatedHours: number | null = null
    if (
      body.estimated_hours !== undefined &&
      body.estimated_hours !== null &&
      body.estimated_hours !== ''
    ) {
      const n = Number(body.estimated_hours)
      if (!Number.isFinite(n) || n < 0 || n > 99_999) {
        return res.status(400).json({ error: 'Estimated hours must be a number of hours.' })
      }
      estimatedHours = Math.round(n * 100) / 100
    }
    const out = await createPhase(db, {
      companyId: caller.companyId,
      actorId: caller.id,
      projectId,
      name,
      estimatedHours,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(201).json({ phase: out.phase })
  }
  res.setHeader('Allow', 'GET, POST')
  return res.status(405).json({ error: 'Method not allowed.' })
}
