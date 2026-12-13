import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { loadPipeline } from '@/lib/workflow-server'

/** GET — every live project with its status and the moves it may make now. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  try {
    const cards = await loadPipeline(getServiceRoleClient(), caller.companyId)
    // Crew see the board but cannot move cards.
    const canMove = caller.role === 'owner' || caller.role === 'admin'
    return res.status(200).json({
      canMove,
      cards: canMove ? cards : cards.map((c) => ({ ...c, targets: [] })),
    })
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Could not load.' })
  }
}
