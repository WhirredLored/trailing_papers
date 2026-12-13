import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { passWorkGate } from '@/lib/phase-server'
import { applyFieldWrite, fieldWriteProject, parseFieldWrite } from '@/lib/sync-server'
import { advanceProject } from '@/lib/workflow-server'

/**
 * POST { client_id, entity: 'phase'|'photo_session', entity_id, field, value,
 * changed_at } — one queued change to a mutable field, made on a phone that
 * had no signal (C17).
 *
 * Last-write-wins by changed_at; the value that loses is kept in the audit log
 * (offline_write.applied / offline_write.superseded) and the response says
 * which happened, so the phone can tell the person. Replaying the same
 * client_id returns the first outcome. Crew may make these changes (they are
 * the C15 crew fields). A status change on a project with unsigned change
 * orders records that the warning could not be shown — never refused.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  const caller = await requireUser(req, res)
  if (!caller) return
  const write = parseFieldWrite(req.body)
  if (typeof write === 'string') return res.status(400).json({ error: write })

  const db = getServiceRoleClient()
  const projectId = await fieldWriteProject(db, {
    companyId: caller.companyId,
    entity: write.entity,
    entityId: write.entityId,
  })
  if (!projectId) return res.status(404).json({ error: 'Not found.' })

  if (write.entity === 'phase' && write.field === 'status') {
    // Recorded once: a replay of an already-applied write skips the gate.
    const { data: receipt } = await db
      .from('sync_receipt')
      .select('client_id')
      .eq('company_id', caller.companyId)
      .eq('client_id', write.clientId)
      .maybeSingle()
    const gate = receipt
      ? ({ proceed: true } as const)
      : await passWorkGate(
          db,
          {
            body: { work_gate_offline: true },
            headers: req.headers,
            socket: req.socket,
          } as unknown as NextApiRequest,
          caller,
          projectId,
          'phase_log',
        )
    if (!gate.proceed) return res.status(gate.status).json(gate.body)
  }

  const out = await applyFieldWrite(db, { companyId: caller.companyId, actorId: caller.id, write })
  if (!out.ok) return res.status(out.status).json({ error: out.error })
  // A phase status that synced late still carries the job along the pipeline.
  if (
    write.entity === 'phase' &&
    write.field === 'status' &&
    out.result.outcome === 'applied' &&
    !out.result.duplicate &&
    (write.value === 'in_progress' || write.value === 'complete' || write.value === 'blocked')
  ) {
    await advanceProject(db, {
      companyId: caller.companyId,
      projectId,
      event: write.value === 'complete' ? 'finished' : 'work',
      actorId: caller.id,
    })
  }
  return res.status(200).json(out.result)
}
