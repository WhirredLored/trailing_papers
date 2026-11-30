import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { verifyStripeSignature } from '@/lib/stripe'
import { handleStripeEvent, liveStripeDeps, type StripeEvent } from '@/lib/payment-server'

/**
 * Stripe webhook (C14) — a Connect endpoint, so events from contractors'
 * connected accounts arrive here with `account` set.
 *
 * Law 9: the signature is verified against the RAW request body, so Next's body
 * parser is off for this route. Law 5: handleStripeEvent() claims the event id in
 * the same transaction that applies it, so a redelivery — or two at once — is a
 * no-op and still answers 200 (Stripe stops retrying). Anything that fails
 * answers 500 so Stripe retries; nothing has been half-applied, because the
 * claim rolled back with the effect.
 */
export const config = {
  api: { bodyParser: false },
}

async function rawBody(req: NextApiRequest): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buf.length
    if (size > 1_000_000) throw new Error('Payload too large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  let body: Buffer
  try {
    body = await rawBody(req)
  } catch {
    return res.status(413).json({ error: 'Payload too large.' })
  }

  const secret = process.env.STRIPE_WEBHOOK_SECRET ?? ''
  const header = req.headers['stripe-signature']
  const verified = verifyStripeSignature(body, typeof header === 'string' ? header : null, secret)
  if (!verified.ok) {
    return res.status(400).json({ error: `Signature verification failed: ${verified.reason}` })
  }

  let event: StripeEvent
  try {
    event = JSON.parse(body.toString('utf8')) as StripeEvent
  } catch {
    return res.status(400).json({ error: 'Body is not JSON.' })
  }
  if (typeof event.id !== 'string' || !event.id.startsWith('evt_') || !event.data?.object) {
    return res.status(400).json({ error: 'Not a Stripe event.' })
  }

  try {
    const outcome = await handleStripeEvent(getServiceRoleClient(), event, liveStripeDeps)
    return res.status(200).json({ received: true, outcome })
  } catch (err) {
    console.error('[stripe webhook]', event.id, event.type, err)
    return res.status(500).json({ error: 'Processing failed; Stripe will retry.' })
  }
}
