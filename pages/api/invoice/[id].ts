import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import {
  closeInvoice,
  deleteInvoiceDraft,
  generateInvoiceDocument,
  issueInvoice,
  loadInvoice,
  sendInvoiceReminder,
} from '@/lib/invoice-server'

/**
 * GET    — the invoice, its lines, credit notes, reminder history, document
 * DELETE — discard a DRAFT (no number was ever allocated to it)
 * POST   { action: 'issue' | 'document' | 'void' | 'write_off' | 'remind', reason?, channel?, message? }
 *
 * Everything except GET is owner/admin: these move money or put documents in
 * front of a client.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Invalid invoice id.' })
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const detail = await loadInvoice(db, { companyId: caller.companyId, id })
    if (!detail) return res.status(404).json({ error: 'Invoice not found.' })
    const { data: company } = await db.from('company').select('name, legal_name').eq('id', caller.companyId).maybeSingle()
    return res.status(200).json({
      ...detail,
      role: caller.role,
      companyName: (company?.legal_name ?? '').trim() || company?.name || 'Contractor',
    })
  }

  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const params = { companyId: caller.companyId, id, actorId: caller.id }

  if (req.method === 'DELETE') {
    const r = await deleteInvoiceDraft(db, params)
    if (!r.ok) return res.status(r.status).json({ error: r.error })
    return res.status(200).json({ ok: true })
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, DELETE, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  const body = (req.body ?? {}) as {
    action?: string
    reason?: string
    channel?: string
    message?: string
    issue_date?: string
  }
  switch (body.action) {
    case 'issue': {
      const r = await issueInvoice(db, { ...params, issueDate: body.issue_date })
      if (!r.ok) return res.status(r.status).json({ error: r.error })
      return res.status(200).json(r)
    }
    case 'document': {
      const r = await generateInvoiceDocument(db, params)
      if (!r.ok) return res.status(r.status).json({ error: r.error })
      return res.status(200).json(r)
    }
    case 'void':
    case 'write_off': {
      const r = await closeInvoice(db, {
        ...params,
        status: body.action === 'void' ? 'void' : 'written_off',
        reason: typeof body.reason === 'string' ? body.reason : '',
      })
      if (!r.ok) return res.status(r.status).json({ error: r.error })
      return res.status(200).json(r.invoice)
    }
    case 'remind': {
      const r = await sendInvoiceReminder(db, {
        ...params,
        channel: body.channel === 'logged' ? 'logged' : 'email',
        message: typeof body.message === 'string' ? body.message : null,
      })
      if (!r.ok) return res.status(r.status).json({ error: r.error })
      return res.status(200).json(r.reminder)
    }
    default:
      return res.status(400).json({ error: 'Unknown action.' })
  }
}
