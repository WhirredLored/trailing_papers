import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { loadPhotoSession, updatePhotoSession } from '@/lib/photo-server'

/**
 * GET   — one session (the capture screen reloads it).
 * PATCH — { notes?, weather_note?, end?: true }. Phase, kind and start time
 *         are a record and cannot change (photo_session_guard).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'PATCH') {
    res.setHeader('Allow', 'GET, PATCH')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const session = await loadPhotoSession(db, { companyId: caller.companyId, sessionId: id })
    if (!session) return res.status(404).json({ error: 'Photo session not found.' })
    return res.status(200).json(session)
  }
  const out = await updatePhotoSession(db, {
    companyId: caller.companyId,
    sessionId: id,
    body: (req.body ?? {}) as Record<string, unknown>,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(200).json(out.session)
}
