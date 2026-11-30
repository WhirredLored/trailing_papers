import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import {
  closeChangeOrder,
  generateChangeOrderDocument,
  issueChangeOrder,
  loadChangeOrder,
  parseChangeOrderLines,
  saveChangeOrderDraft,
  type DraftFields,
} from '@/lib/change-order-server'

/**
 * GET   — the change order, its lines, base estimate, prior approved changes
 * PATCH { fields, lines } — save a draft (any role); totals recomputed here
 * POST  { action: 'issue' | 'document' | 'void' | 'decline', reason? } — owner/admin
 */
export const config = {
  api: { bodyParser: { sizeLimit: '1mb' } },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Invalid change order id.' })
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const detail = await loadChangeOrder(db, { companyId: caller.companyId, id })
    if (!detail) return res.status(404).json({ error: 'Change order not found.' })
    const { data: company } = await db
      .from('company')
      .select('name, legal_name')
      .eq('id', caller.companyId)
      .maybeSingle()
    // Internal cost lives on the lines; staff may see it, the client document never does.
    return res.status(200).json({
      ...detail,
      companyName: (company?.legal_name ?? '').trim() || company?.name || 'Contractor',
      role: caller.role,
    })
  }

  if (req.method === 'PATCH') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const body = (req.body ?? {}) as { fields?: Record<string, unknown>; lines?: unknown }
    const parsed = parseChangeOrderLines(body.lines ?? [])
    if (!parsed.ok) return res.status(400).json({ error: parsed.error })
    const f = body.fields ?? {}
    const fields: DraftFields = {}
    if (typeof f.title === 'string') fields.title = f.title
    if (typeof f.reason === 'string') fields.reason = f.reason as DraftFields['reason']
    if (f.description === null || typeof f.description === 'string')
      fields.description = f.description as string | null
    if (typeof f.schedule_impact_days === 'number')
      fields.schedule_impact_days = f.schedule_impact_days
    const result = await saveChangeOrderDraft(db, {
      companyId: caller.companyId,
      id,
      actorId: caller.id,
      fields,
      lines: parsed.lines,
    })
    if (!result.ok) return res.status(result.status).json({ error: result.error })
    return res.status(200).json(result.changeOrder)
  }

  if (req.method === 'POST') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    const body = (req.body ?? {}) as { action?: string; reason?: string }
    const params = { companyId: caller.companyId, id, actorId: caller.id }

    switch (body.action) {
      case 'issue': {
        const result = await issueChangeOrder(db, params)
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json(result)
      }
      case 'document': {
        const result = await generateChangeOrderDocument(db, params)
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json(result)
      }
      case 'void':
      case 'decline': {
        const result = await closeChangeOrder(db, {
          ...params,
          status: body.action === 'void' ? 'void' : 'declined',
          reason: typeof body.reason === 'string' ? body.reason : null,
        })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json(result.changeOrder)
      }
      default:
        return res.status(400).json({ error: 'Unknown action.' })
    }
  }

  res.setHeader('Allow', 'GET, PATCH, POST')
  return res.status(405).json({ error: 'Method not allowed.' })
}
