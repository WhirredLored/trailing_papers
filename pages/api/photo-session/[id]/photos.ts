import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { parseUploadInput, uploadPhoto } from '@/lib/photo-server'

/**
 * POST — one photo into a session: { client_upload_id, photo, thumbnail,
 * sha256, captured_at, lat?, lon?, accuracy_m?, caption?, checklist_label? }.
 *
 * One photo per request, so a weak connection loses at most one photo's
 * progress, and the phone's queue retries each independently. Idempotent on
 * client_upload_id: 201 the first time, 200 with the same photo on a retry.
 */
export const config = {
  // Base64 of a ~3 MB JPEG plus its thumbnail. Kept under the 4.5 MB request
  // limit of serverless hosts.
  api: { bodyParser: { sizeLimit: '4.4mb' } },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const sessionId = routeParam(req, 'id')
  if (!sessionId) return res.status(400).json({ error: 'Missing id.' })

  const parsed = parseUploadInput((req.body ?? {}) as Record<string, unknown>)
  if (!parsed.ok) return res.status(400).json({ error: parsed.error })
  const out = await uploadPhoto(getServiceRoleClient(), {
    companyId: caller.companyId,
    actorId: caller.id,
    sessionId,
    input: parsed.input,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(out.duplicate ? 200 : 201).json(out.photo)
}
