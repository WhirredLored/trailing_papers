import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { stripeConfigured } from '@/lib/stripe'
import {
  getPaymentAccount,
  refreshAccountStatus,
  startOnboarding,
  updateSurcharge,
} from '@/lib/payment-server'

/**
 * The contractor's payment setup (C14).
 *
 * GET                                  — status (refreshed from Stripe when connected)
 * POST { action: 'connect' }           — Stripe-hosted onboarding link (owner only)
 * PATCH { card_surcharge_enabled, card_surcharge_bp, acknowledged } — owner/admin
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const refreshed = await refreshAccountStatus(db, caller.companyId)
    const account = refreshed.ok ? refreshed.account : await getPaymentAccount(db, caller.companyId)
    return res.status(200).json({
      account,
      stripeConfigured: stripeConfigured(),
      refreshError: refreshed.ok ? null : refreshed.error,
    })
  }

  if (req.method === 'POST') {
    // Connecting a payout account is the owner's call alone.
    const caller = await requireUser(req, res, ['owner'])
    if (!caller) return
    if (req.body?.action !== 'connect') return res.status(400).json({ error: 'Unknown action.' })
    const { data: company } = await db
      .from('company')
      .select('email')
      .eq('id', caller.companyId)
      .single()
    const r = await startOnboarding(db, {
      companyId: caller.companyId,
      email: company?.email ?? caller.email,
    })
    if (!r.ok) return res.status(r.status).json({ error: r.error })
    return res.status(200).json({ url: r.url })
  }

  if (req.method === 'PATCH') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const b = (req.body ?? {}) as Record<string, unknown>
    const r = await updateSurcharge(db, {
      companyId: caller.companyId,
      actorId: caller.id,
      enabled: b.card_surcharge_enabled === true,
      bp: typeof b.card_surcharge_bp === 'number' ? b.card_surcharge_bp : 0,
      acknowledged: b.acknowledged === true,
    })
    if (!r.ok) return res.status(r.status).json({ error: r.error })
    return res.status(200).json({ account: r.account })
  }

  res.setHeader('Allow', 'GET, POST, PATCH')
  return res.status(405).json({ error: 'Method not allowed.' })
}
