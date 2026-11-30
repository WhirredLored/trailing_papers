import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { routeParam } from '@/lib/api-params'
import { createCheckoutForToken } from '@/lib/payment-server'

/**
 * Pay now (C14) — the client's invoice link posts here and is redirected to
 * Stripe Checkout on the contractor's own account.
 *
 * A plain form POST answered with a 303, so the zero-JavaScript invoice page
 * (pages/v/[token].tsx) needs no script to take a payment. The amount is the
 * invoice's balance read on the server, never a number from the form.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const token = routeParam(req, 'token')
  if (!token) return res.status(400).json({ error: 'Invalid link.' })
  const method = (req.body?.method ?? req.query.method) === 'ach' ? 'ach' : 'card'

  const result = await createCheckoutForToken(getServiceRoleClient(), { rawToken: token, method })
  if (!result.ok) {
    res.setHeader(
      'Location',
      `/v/${token}?pay_error=${encodeURIComponent(result.error.slice(0, 200))}`,
    )
    return res.status(303).end()
  }
  res.setHeader('Location', result.url)
  return res.status(303).end()
}
