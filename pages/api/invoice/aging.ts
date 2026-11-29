import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { companyAging } from '@/lib/invoice-server'
import { plausibleToday } from '@/lib/invoice'

/** "Who owes me money": open balances by client and company-wide, in aging buckets. Owner/admin. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  res.setHeader('Cache-Control', 'no-store')
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const today = plausibleToday(req.query.today)
  return res
    .status(200)
    .json(await companyAging(getServiceRoleClient(), { companyId: caller.companyId, today }))
}
