import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import type { Outcome } from '@/lib/change-order-server'

/**
 * Offline sync (C17) — queued writes to MUTABLE fields.
 *
 * Captured things (photos, sessions, time, change-order drafts) are append-only
 * and sync through their own routes with the phone's id as idempotency key.
 * The few fields that can change after the fact — a phase's status and notes,
 * a photo session's notes and weather — go through apply_field_write():
 * last-write-wins by the time the person made the change, the losing value
 * written to the audit log, a replay returning the first outcome.
 */

type Db = SupabaseClient<Database>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const FIELD_WRITES = {
  phase: ['status', 'notes'],
  photo_session: ['notes', 'weather_note'],
} as const
export type FieldEntity = keyof typeof FIELD_WRITES

export interface FieldWrite {
  clientId: string
  entity: FieldEntity
  entityId: string
  field: string
  value: string | null
  changedAt: string
}

export function parseFieldWrite(body: unknown): FieldWrite | string {
  const b = (body ?? {}) as Record<string, unknown>
  const clientId = typeof b.client_id === 'string' ? b.client_id : ''
  if (!UUID.test(clientId)) return 'client_id is required.'
  const entity = b.entity
  if (entity !== 'phase' && entity !== 'photo_session') return 'Unknown entity.'
  const entityId = typeof b.entity_id === 'string' ? b.entity_id : ''
  if (!UUID.test(entityId)) return 'entity_id is required.'
  const field = typeof b.field === 'string' ? b.field : ''
  if (!(FIELD_WRITES[entity] as readonly string[]).includes(field))
    return 'That field cannot be changed offline.'
  if (b.value !== null && typeof b.value !== 'string') return 'value must be text.'
  const changed = typeof b.changed_at === 'string' ? new Date(b.changed_at) : null
  if (!changed || Number.isNaN(changed.getTime())) return 'changed_at is required.'
  return {
    clientId: clientId.toLowerCase(),
    entity,
    entityId: entityId.toLowerCase(),
    field,
    value: (b.value as string | null) ?? null,
    changedAt: changed.toISOString(),
  }
}

export interface FieldWriteResult {
  outcome: 'applied' | 'superseded'
  duplicate: boolean
  detail: Record<string, unknown>
}

/** Project of the entity, scoped to the caller's company (null if not theirs). */
export async function fieldWriteProject(
  db: Db,
  params: { companyId: string; entity: FieldEntity; entityId: string },
): Promise<string | null> {
  const { data } = await db
    .from(params.entity)
    .select('project_id')
    .eq('id', params.entityId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  return (data as { project_id: string } | null)?.project_id ?? null
}

export async function applyFieldWrite(
  db: Db,
  params: { companyId: string; actorId: string; write: FieldWrite },
): Promise<Outcome<{ result: FieldWriteResult }>> {
  const w = params.write
  const { data, error } = await db.rpc('apply_field_write', {
    p_company_id: params.companyId,
    p_actor: params.actorId,
    p_client_id: w.clientId,
    p_entity: w.entity,
    p_entity_id: w.entityId,
    p_field: w.field,
    p_value: w.value as string,
    p_changed_at: w.changedAt,
  })
  if (error || !data) {
    const code = error?.code
    const status = code === 'P0002' ? 404 : code === '22000' ? 400 : 500
    return { ok: false, status, error: error?.message ?? 'Change not applied.' }
  }
  return { ok: true, result: data as unknown as FieldWriteResult }
}
