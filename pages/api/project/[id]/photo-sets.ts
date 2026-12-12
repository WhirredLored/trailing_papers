import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { createPhotoSet, parsePhotoSetInput } from '@/lib/photo-server'

/**
 * POST — { title, photo_ids, allow_internal_ids?, include_location?,
 * expires_in_days? } freezes a selection into a client-shareable set behind a
 * revocable C10 link. Internal-only photos are refused unless each is also in
 * allow_internal_ids (create_photo_set enforces it). Owner/admin.
 *
 * The raw token is returned once and never stored; revoke via
 * POST /api/share/[linkId]/revoke.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const projectId = routeParam(req, 'id')
  if (!projectId) return res.status(400).json({ error: 'Missing id.' })
  const parsed = parsePhotoSetInput((req.body ?? {}) as Record<string, unknown>)
  if (!parsed.ok) return res.status(400).json({ error: parsed.error })

  const out = await createPhotoSet(getServiceRoleClient(), {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    input: parsed.input,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })

  const origin =
    process.env.NEXT_PUBLIC_APP_URL ||
    (req.headers['x-forwarded-proto'] && req.headers.host
      ? `${req.headers['x-forwarded-proto']}://${req.headers.host}`
      : req.headers.host
        ? `http://${req.headers.host}`
        : '')
  return res.status(201).json({
    setId: out.setId,
    linkId: out.linkId,
    shareUrl: `${origin}/v/${out.rawToken}`,
  })
}
