import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { plausibleToday } from '@/lib/invoice'
import { weekStart } from '@/lib/workflow'
import { loadWeek } from '@/lib/workflow-server'

/** GET ?start=YYYY-MM-DD — the week (Monday first) holding that date. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const raw = typeof req.query.start === 'string' ? req.query.start : ''
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) ? raw : plausibleToday(undefined)
  try {
    const week = await loadWeek(getServiceRoleClient(), { companyId: caller.companyId, start: weekStart(day) })
    return res.status(200).json({ ...week, canEdit: caller.role === 'owner' || caller.role === 'admin' })
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'Could not load.' })
  }
}
