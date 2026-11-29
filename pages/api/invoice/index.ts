import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { createInvoiceDraft, loadBillingContext, type DraftRequest } from '@/lib/invoice-server'

/**
 * GET  ?project_id=  — the project's billing context: contract, billed, groups
 *                      and units available to bill, suggested deposit, invoices.
 *                      Any role may read.
 * POST { project_id, request } — create a draft (owner/admin). Amounts are
 *                      computed on the server from the contract; the request
 *                      only says WHAT to bill (kind, percents, selected lines).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const projectId = typeof req.query.project_id === 'string' ? req.query.project_id : ''
    if (!projectId) return res.status(400).json({ error: 'project_id is required.' })
    const ctx = await loadBillingContext(db, { companyId: caller.companyId, projectId })
    if (!ctx) return res.status(404).json({ error: 'Project not found.' })
    return res.status(200).json({
      estimate: ctx.estimate ? { id: ctx.estimate.id, version: ctx.estimate.version } : null,
      basis: ctx.basis,
      groups: ctx.groups,
      units: ctx.units,
      suggestedDepositCents: ctx.suggestedDepositCents,
      // Lines are fetched per invoice; the list stays light.
      invoices: ctx.invoices.map((i) =>
        Object.fromEntries(Object.entries(i).filter(([k]) => k !== 'lines')),
      ),
      paymentTermsDays: ctx.company.payment_terms_days,
    })
  }

  if (req.method === 'POST') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const body = (req.body ?? {}) as { project_id?: unknown; request?: DraftRequest }
    if (typeof body.project_id !== 'string' || !body.request || typeof body.request !== 'object') {
      return res.status(400).json({ error: 'project_id and request are required.' })
    }
    const result = await createInvoiceDraft(db, {
      companyId: caller.companyId,
      projectId: body.project_id,
      actorId: caller.id,
      request: body.request,
    })
    if (!result.ok) return res.status(result.status).json({ error: result.error })
    return res.status(201).json(result.invoice)
  }

  res.setHeader('Allow', 'GET, POST')
  return res.status(405).json({ error: 'Method not allowed.' })
}
