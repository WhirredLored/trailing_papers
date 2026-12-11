import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { deleteTemplate, parseTemplateBody, saveTemplate } from '@/lib/phase-server'

/**
 * PUT    — { name, items: string[] } replaces a template's name and phases.
 * DELETE — soft-deletes it. Projects it was applied to keep their copies.
 * Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'PUT' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'PUT, DELETE')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()

  if (req.method === 'DELETE') {
    const out = await deleteTemplate(db, { companyId: caller.companyId, actorId: caller.id, id })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ ok: true })
  }

  const parsed = parseTemplateBody(req.body)
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed })
  const out = await saveTemplate(db, {
    companyId: caller.companyId,
    actorId: caller.id,
    id,
    ...parsed,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(200).json({ id: out.id })
}
