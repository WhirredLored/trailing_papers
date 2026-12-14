import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { loadPacket, verifyPacket } from '@/lib/packet-server'

/**
 * GET — checks a packet two ways: the stored PDF against its recorded SHA-256
 * (the authority), and a fresh render from today's records against the stored
 * file. A fresh render that differs means a record dated before the packet's
 * cut-off was changed afterwards. Owner/admin.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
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
    return res.status(200).json(await verifyPacket(db, found.packet, found.document))
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
