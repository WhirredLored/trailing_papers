import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { generatePacket, parsePacketRequest } from '@/lib/packet-server'

/**
 * C19 — a project's evidence packets. Owner/admin only: an internal packet
 * carries costs and margins, and even a client copy is the whole file on a job.
 *
 * GET  — the packets made so far, newest first.
 * POST — { scope: 'project'|'dates'|'phase', from_date?, to_date?, phase_id?,
 *          include_internal? } makes a new one. PDF via /api/document/[document_id].
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return
  const projectId = routeParam(req, 'id')
  if (!projectId) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const { data, error } = await db
      .from('evidence_packet')
      .select(
        '*, document:document_id ( id, number_text, sha256, byte_size, generated_at ), phase:phase_id ( name )',
      )
      .eq('company_id', caller.companyId)
      .eq('project_id', projectId)
      .not('document_id', 'is', null)
      .order('created_at', { ascending: false })
    if (error) return res.status(500).json({ error: error.message })
    return res.status(200).json({ packets: data ?? [] })
  }

  const parsed = parsePacketRequest((req.body ?? {}) as Record<string, unknown>)
  if (!parsed.ok) return res.status(400).json({ error: parsed.error })
  const out = await generatePacket(db, {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    actorEmail: caller.email,
    request: parsed.value,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(201).json({ packet: out.packet, document: out.document })
}
