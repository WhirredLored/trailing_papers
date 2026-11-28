import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { CHANGE_ORDER_PHOTOS_BUCKET } from '@/lib/change-order-server'

/** The fast-capture photo, streamed through a session check (no bearer URLs). */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' })
  const caller = await requireUser(req, res)
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Invalid id.' })

  const db = getServiceRoleClient()
  const { data: co } = await db
    .from('change_order')
    .select('capture_photo_path')
    .eq('id', id)
    .eq('company_id', caller.companyId)
    .maybeSingle()
  if (!co?.capture_photo_path) return res.status(404).json({ error: 'No photo.' })

  const { data, error } = await db.storage
    .from(CHANGE_ORDER_PHOTOS_BUCKET)
    .download(co.capture_photo_path)
  if (error || !data) return res.status(502).json({ error: 'Photo could not be read.' })
  const bytes = Buffer.from(await data.arrayBuffer())
  res.setHeader('Content-Type', data.type || 'image/jpeg')
  res.setHeader('Cache-Control', 'private, max-age=3600')
  res.status(200).send(bytes)
}
