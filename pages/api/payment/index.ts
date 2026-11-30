import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { recordOfflinePayment, refundPayment } from '@/lib/payment-server'

/**
 * Staff payment actions (C14), owner/admin.
 *
 * GET  ?invoice_id=                          — payments and refunds on an invoice
 * POST { action: 'record', invoice_id, method, amount_cents, reference?, received_on? }
 * POST { action: 'refund', payment_id, amount_cents, reason }
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const invoiceId = typeof req.query.invoice_id === 'string' ? req.query.invoice_id : ''
    if (!invoiceId) return res.status(400).json({ error: 'invoice_id is required.' })
    const { data, error } = await db
      .from('payment')
      .select('*, refunds:payment_refund(*)')
      .eq('company_id', caller.companyId)
      .eq('invoice_id', invoiceId)
      .order('created_at', { ascending: false })
    if (error) return res.status(500).json({ error: error.message })
    return res.status(200).json(data ?? [])
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const b = (req.body ?? {}) as Record<string, unknown>

  if (b.action === 'record') {
    const r = await recordOfflinePayment(db, {
      companyId: caller.companyId,
      invoiceId: String(b.invoice_id ?? ''),
      actorId: caller.id,
      method: b.method as 'check' | 'cash' | 'card_external' | 'other',
      amountCents: Number(b.amount_cents),
      reference: typeof b.reference === 'string' ? b.reference : null,
      receivedOn: typeof b.received_on === 'string' ? b.received_on : null,
    })
    if (!r.ok) return res.status(r.status).json({ error: r.error })
    return res.status(201).json(r.payment)
  }

  if (b.action === 'refund') {
    const r = await refundPayment(db, {
      companyId: caller.companyId,
      paymentId: String(b.payment_id ?? ''),
      actorId: caller.id,
      amountCents: Number(b.amount_cents),
      reason: typeof b.reason === 'string' ? b.reason : '',
    })
    if (!r.ok) return res.status(r.status).json({ error: r.error })
    return res.status(200).json(r)
  }

  return res.status(400).json({ error: 'Unknown action.' })
}
