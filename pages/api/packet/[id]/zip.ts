import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { buildPacketZip, loadPacket } from '@/lib/packet-server'

/**
 * POST — builds the packet's ZIP (the PDF, the full-resolution photos it shows,
 * and a manifest of SHA-256s) and returns a signed download URL valid for ten
 * minutes. Owner/admin.
 */
export const config = { maxDuration: 300 }

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()
  const found = await loadPacket(db, caller.companyId, id)
  if (!found) return res.status(404).json({ error: 'Packet not found.' })
  try {
    const out = await buildPacketZip(db, found.packet, found.document)
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json({ url: out.url, bytes: out.bytes })
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
