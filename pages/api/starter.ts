import type { NextApiRequest, NextApiResponse } from 'next'
import { requireUser } from '@/lib/auth-server'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { installStarter } from '@/lib/starter-server'
import { TRADES, type TradeKey } from '@/lib/starter-pricebook'

/**
 * POST { trades: TradeKey[] } — load the starter pricebook, assemblies, phase templates
 * and shot lists for those trades into the caller's company. Owner/admin only. Never
 * overwrites anything that already exists.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' })
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return

  const valid = new Set(TRADES.map((t) => t.key))
  const raw: unknown = req.body?.trades
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((t) => valid.has(t as TradeKey))) {
    return res.status(400).json({ error: 'Pick at least one trade.' })
  }

  try {
    const result = await installStarter(getServiceRoleClient(), {
      companyId: caller.companyId,
      userId: caller.id,
      trades: [...new Set(raw as TradeKey[])],
    })
    return res.status(200).json(result)
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Install failed.' })
  }
}
