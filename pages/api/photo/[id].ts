import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { deletePhoto, readPhotoBytes, updatePhoto } from '@/lib/photo-server'

/**
 * GET    — the image, streamed through a session check (?size=thumb|full).
 * PATCH  — { caption?, internal_only? } (internal_only: owner/admin).
 * DELETE — soft delete. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const id = routeParam(req, 'id')
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    if (!id) return res.status(400).json({ error: 'Missing id.' })
    const size = req.query.size === 'full' ? 'full' : 'thumb'
    const bytes = await readPhotoBytes(db, { companyId: caller.companyId, photoId: id, size })
    if (!bytes) return res.status(404).json({ error: 'Photo not found.' })
    res.setHeader('Content-Type', 'image/jpeg')
    // The bytes behind an id never change (photo_guard), so a private cache is safe.
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable')
    return res.status(200).send(bytes)
  }
  if (req.method === 'PATCH') {
    const caller = await requireUser(req, res)
    if (!caller) return
    if (!id) return res.status(400).json({ error: 'Missing id.' })
    const out = await updatePhoto(db, {
      companyId: caller.companyId,
      photoId: id,
      body: (req.body ?? {}) as Record<string, unknown>,
      canManage: caller.role === 'owner' || caller.role === 'admin',
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json(out.photo)
  }
  if (req.method === 'DELETE') {
    const caller = await requireUser(req, res, ['owner', 'admin'])
    if (!caller) return
    if (!id) return res.status(400).json({ error: 'Missing id.' })
    const out = await deletePhoto(db, {
      companyId: caller.companyId,
      photoId: id,
      actorId: caller.id,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ ok: true })
  }
  res.setHeader('Allow', 'GET, PATCH, DELETE')
  return res.status(405).json({ error: 'Method not allowed.' })
}
