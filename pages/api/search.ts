import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { searchTerm } from '@/lib/workflow'
import { search } from '@/lib/workflow-server'

/** GET ?q= — clients, properties, projects and document numbers in the caller's company. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const term = searchTerm(req.query.q)
  if (!term) return res.status(200).json({ hits: [] })
  try {
    const hits = await search(getServiceRoleClient(), { companyId: caller.companyId, term })
    return res.status(200).json({ hits })
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Search failed.' })
  }
}
