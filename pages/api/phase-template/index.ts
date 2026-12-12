import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { listTemplates, parseTemplateBody, saveTemplate } from '@/lib/phase-server'

/**
 * GET  — the company's phase templates (seeds the default on first use).
 * POST — { name, items: string[] } creates one. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const out = await listTemplates(getServiceRoleClient(), {
      companyId: caller.companyId,
      actorId: caller.id,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ templates: out.templates })
  }
  if (req.method === 'POST') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const parsed = parseTemplateBody(req.body)
    if (typeof parsed === 'string') return res.status(400).json({ error: parsed })
    const out = await saveTemplate(getServiceRoleClient(), {
      companyId: caller.companyId,
      actorId: caller.id,
      id: null,
      ...parsed,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(201).json({ id: out.id })
  }
  res.setHeader('Allow', 'GET, POST')
  return res.status(405).json({ error: 'Method not allowed.' })
}
