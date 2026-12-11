import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { deleteEntry } from '@/lib/phase-server'

/** DELETE — soft delete with attribution. Crew may delete only their own time. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'DELETE') {
    res.setHeader('Allow', 'DELETE')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Missing id.' })
  const out = await deleteEntry(getServiceRoleClient(), { companyId: caller.companyId, caller, id })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(200).json({ ok: true })
}
