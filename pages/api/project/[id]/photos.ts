import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { passWorkGate } from '@/lib/phase-server'
import {
  loadPhotoBoard,
  loadPhotoSession,
  parseSessionInput,
  startPhotoSession,
} from '@/lib/photo-server'

/**
 * GET  — the project's photo timeline: phases, sessions, photos, the
 *        company's shot checklists and the shared sets with their links.
 * POST — { phase_id, kind, notes?, weather_note?, id?, started_at?,
 *        captured_offline? } starts a photo session. With `id` (C17, the
 *        phone's idempotency key) a replayed sync returns 200 and the same row.
 *        Any member. Warns (never blocks) on unsigned change orders (C12).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const projectId = routeParam(req, 'id')
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  if (!projectId) return res.status(400).json({ error: 'Missing id.' })
  const db = getServiceRoleClient()

  if (req.method === 'GET') {
    const out = await loadPhotoBoard(db, {
      companyId: caller.companyId,
      projectId,
      actorId: caller.id,
    })
    if (!out.ok) return res.status(out.status).json({ error: out.error })
    return res.status(200).json(out.board)
  }

  const parsed = parseSessionInput((req.body ?? {}) as Record<string, unknown>)
  if (!parsed.ok) return res.status(400).json({ error: parsed.error })
  // A replayed offline sync: the session exists, and its gate was recorded the first time.
  if (parsed.input.id) {
    const existing = await loadPhotoSession(db, { companyId: caller.companyId, sessionId: parsed.input.id })
    if (existing && existing.project_id === projectId) return res.status(200).json(existing)
  }
  const gate = await passWorkGate(db, req, caller, projectId, 'field_capture')
  if (!gate.proceed) return res.status(gate.status).json(gate.body)
  const out = await startPhotoSession(db, {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    input: parsed.input,
  })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  return res.status(out.duplicate ? 200 : 201).json(out.session)
}
