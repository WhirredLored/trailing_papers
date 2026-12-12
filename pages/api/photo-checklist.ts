import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { listChecklist, parseChecklistBody, saveChecklist } from '@/lib/photo-server'

/**
 * GET — the company's guided shot lists, by phase name (seeded on first use).
 * PUT — { phase_name, labels: string[] } replaces one phase's list. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const db = getServiceRoleClient()
  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const out = await listChecklist(db, { companyId: caller.companyId, actorId: caller.id })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ checklist: out.checklist })
  }
  if (req.method === 'PUT') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const parsed = parseChecklistBody((req.body ?? {}) as Record<string, unknown>)
    if (!parsed.ok) return res.status(400).json({ error: parsed.error })
    const out = await saveChecklist(db, {
      companyId: caller.companyId,
      actorId: caller.id,
      phaseName: parsed.phaseName,
      labels: parsed.labels,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ checklist: out.checklist })
  }
  res.setHeader('Allow', 'GET, PUT')
  return res.status(405).json({ error: 'Method not allowed.' })
}
