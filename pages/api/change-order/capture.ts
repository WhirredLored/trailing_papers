import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { fastCaptureChangeOrder } from '@/lib/change-order-server'

/**
 * Fast capture (C12 item 5): photo + one line + rough amount → a draft change
 * order, in one request. The photo arrives already downscaled by the phone
 * (pages/projects/[id]/capture.tsx), so a jobsite upload on weak signal is a
 * few hundred KB, not a 6 MB camera original.
 *
 * Needs a connection, and the page says so (Law 6): a change order is money,
 * and it must exist on the server — with its time stamp — to be evidence.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/*
 * C17: a capture drafted with no signal is queued on the phone and arrives
 * later with client_capture_id (its idempotency key) and captured_offline.
 * A replay returns 200 and the same change order.
 */
export const config = {
  api: { bodyParser: { sizeLimit: '12mb' } },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return

  const body = (req.body ?? {}) as Record<string, unknown>
  const projectId = typeof body.project_id === 'string' ? body.project_id : ''
  if (!projectId) return res.status(400).json({ error: 'project_id is required.' })

  const result = await fastCaptureChangeOrder(getServiceRoleClient(), {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    description: typeof body.description === 'string' ? body.description : '',
    amountCents: typeof body.amount_cents === 'number' ? body.amount_cents : NaN,
    photoDataUrl: typeof body.photo === 'string' ? body.photo : null,
    clientCaptureId:
      typeof body.client_capture_id === 'string' && UUID.test(body.client_capture_id)
        ? body.client_capture_id.toLowerCase()
        : null,
    capturedOffline: body.captured_offline === true,
  })
  if (!result.ok) return res.status(result.status).json({ error: result.error })
  return res
    .status(result.duplicate ? 200 : 201)
    .json({ id: result.changeOrder.id, number: result.changeOrder.number })
}
