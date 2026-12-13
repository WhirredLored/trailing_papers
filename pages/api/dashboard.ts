import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { plausibleToday } from '@/lib/invoice'
import { loadDashboard } from '@/lib/workflow-server'

/**
 * GET ?today=YYYY-MM-DD — the owner's morning: today, waiting on the client,
 * who owes money, what's over hours, and nudges. Owner/admin only (it shows
 * money). The browser's date is accepted only within a day of the server's.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const now = new Date()
  try {
    const d = await loadDashboard(getServiceRoleClient(), {
      companyId: caller.companyId,
      today: plausibleToday(req.query.today, now),
      now,
    })
    return res.status(200).json(d)
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Could not load.' })
  }
}
