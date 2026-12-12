import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { routeParam } from '@/lib/api-params'
import { readPublicPhotoBytes } from '@/lib/photo-server'

/**
 * One image of a shared photo set (C16), for the public /v/[token] page.
 * The token is the authorization: the link must be active and the photo must
 * be in its set. Stored files carry no EXIF, so no GPS leaves this way.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const token = routeParam(req, 'token')
  const photoId = routeParam(req, 'photoId')
  if (!token || !photoId) return res.status(404).end()
  const size = req.query.size === 'full' ? 'full' : 'thumb'
  const bytes = await readPublicPhotoBytes(getServiceRoleClient(), {
    rawToken: token,
    photoId,
    size,
  })
  // no-store: a revoked link must stop serving at once, not after a cache expires.
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (!bytes) return res.status(404).end()
  res.setHeader('Content-Type', 'image/jpeg')
  return res.status(200).send(bytes)
}
