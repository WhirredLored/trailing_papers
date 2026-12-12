import type { NextApiRequest } from 'next'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@/types/supabase'
import type { AuthUser } from '@/lib/auth-server'
import { accessFromRequest } from '@/lib/signature-server'
import {
  acknowledgeWorkGate,
  loadProjectContract,
  type Outcome,
  type ProjectContract,
  type WorkGateContext,
} from '@/lib/change-order-server'
import {
  actualMinutesByPhase,
  hoursToMinutes,
  isPhaseStatus,
  lineHours,
  projectVariance,
  suggestPhase,
  validateManualTimes,
  variance,
  type EntryRow,
  type Phase,
  type PhaseRow,
  type PhaseStatus,
  type ProjectBoard,
  type RunningTimer,
  type TemplateWithItems,
  type TimeEntry,
} from '@/lib/phase'

/**
 * Phases and hours (C15) — server side.
 *
 * Every function takes the service-role client and the caller's company and
 * filters on it explicitly; RLS is the boundary for anything a browser reads
 * directly, and these queries never trust a company id from the request body.
 * The read-then-write paths (timers, applying a template, assigning lines) are
 * Postgres functions that lock what they read.
 */

type Db = SupabaseClient<Database>

export type { Phase, TimeEntry, TemplateWithItems, PhaseRow, EntryRow, RunningTimer, ProjectBoard }

function dbError(
  error: { message: string; code?: string } | null,
  fallback: string,
): { ok: false; status: number; error: string } {
  const code = error?.code
  if (code === '23P01') {
    return {
      ok: false,
      status: 409,
      error:
        'That overlaps time you already logged. One person can only be on one clock at a time.',
    }
  }
  if (code === '23514') return { ok: false, status: 400, error: 'Those times are not valid.' }
  const status = code === 'P0002' ? 404 : code === '42501' || code === '22000' ? 409 : 500
  return { ok: false, status, error: error?.message ?? fallback }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export async function listTemplates(
  db: Db,
  params: { companyId: string; actorId: string },
): Promise<Outcome<{ templates: TemplateWithItems[] }>> {
  // First use seeds the exterior sequence (C15 item 2). A no-op once any
  // template has ever existed for the company.
  const seeded = await db.rpc('ensure_default_phase_template', {
    p_company_id: params.companyId,
    p_actor: params.actorId,
  })
  if (seeded.error) return dbError(seeded.error, 'Could not load templates.')

  const { data, error } = await db
    .from('phase_template')
    .select('id, name, created_at, phase_template_item(id, name, sort_order, created_at)')
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
  if (error) return dbError(error, 'Could not load templates.')

  const templates = (data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    items: [...(t.phase_template_item ?? [])]
      .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
      .map((i) => ({ id: i.id, name: i.name, sort_order: i.sort_order })),
  }))
  return { ok: true, templates }
}

export function parseTemplateBody(body: unknown): { name: string; items: string[] } | string {
  const b = (body ?? {}) as { name?: unknown; items?: unknown }
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (name.length < 1 || name.length > 200) return 'Give the template a name.'
  if (!Array.isArray(b.items)) return 'A template needs a list of phases.'
  const items = b.items
    .map((i) => (typeof i === 'string' ? i.trim() : ''))
    .filter((i) => i.length > 0)
  if (items.length === 0) return 'A template needs at least one phase.'
  if (items.length > 50) return 'A template can have at most 50 phases.'
  if (items.some((i) => i.length > 200)) return 'Phase names are limited to 200 characters.'
  return { name, items }
}

/**
 * Create a template, or replace an existing one's name and phase list.
 * Editing a template never touches projects it was applied to — they hold
 * copies (C15 item 2).
 */
export async function saveTemplate(
  db: Db,
  params: { companyId: string; actorId: string; id: string | null; name: string; items: string[] },
): Promise<Outcome<{ id: string }>> {
  let id = params.id
  if (id) {
    const { data, error } = await db
      .from('phase_template')
      .update({ name: params.name })
      .eq('id', id)
      .eq('company_id', params.companyId)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle()
    if (error) return dbError(error, 'Template not saved.')
    if (!data) return { ok: false, status: 404, error: 'Template not found.' }
    const del = await db
      .from('phase_template_item')
      .delete()
      .eq('template_id', id)
      .eq('company_id', params.companyId)
    if (del.error) return dbError(del.error, 'Template not saved.')
  } else {
    const { data, error } = await db
      .from('phase_template')
      .insert({ company_id: params.companyId, name: params.name, created_by: params.actorId })
      .select('id')
      .single()
    if (error || !data) return dbError(error, 'Template not created.')
    id = data.id
  }
  const { error } = await db.from('phase_template_item').insert(
    params.items.map((name, i) => ({
      template_id: id!,
      company_id: params.companyId,
      name,
      sort_order: i,
      created_by: params.actorId,
    })),
  )
  if (error) return dbError(error, 'Template phases not saved.')
  return { ok: true, id: id! }
}

export async function deleteTemplate(
  db: Db,
  params: { companyId: string; actorId: string; id: string },
): Promise<Outcome<object>> {
  const { data, error } = await db
    .from('phase_template')
    .update({ deleted_at: new Date().toISOString(), deleted_by: params.actorId })
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .select('id')
    .maybeSingle()
  if (error) return dbError(error, 'Template not deleted.')
  if (!data) return { ok: false, status: 404, error: 'Template not found.' }
  return { ok: true }
}

export async function applyTemplate(
  db: Db,
  params: { companyId: string; actorId: string; projectId: string; templateId: string },
): Promise<Outcome<{ phases: Phase[] }>> {
  const { data, error } = await db.rpc('apply_phase_template', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_template_id: params.templateId,
    p_actor: params.actorId,
  })
  if (error) return dbError(error, 'Template not applied.')
  return { ok: true, phases: (data ?? []) as Phase[] }
}

// ---------------------------------------------------------------------------
// The project board: phases, hours, variance, the caller's running timer
// ---------------------------------------------------------------------------

export async function loadRunningTimer(
  db: Db,
  params: { companyId: string; userId: string },
): Promise<RunningTimer | null> {
  const { data } = await db
    .from('time_entry')
    .select('*, phase(name), project(title)')
    .eq('company_id', params.companyId)
    .eq('user_id', params.userId)
    .is('ended_at', null)
    .is('deleted_at', null)
    .maybeSingle()
  if (!data) return null
  const { phase, project, ...entry } = data as TimeEntry & {
    phase: { name: string } | null
    project: { title: string } | null
  }
  return {
    entry,
    phaseName: phase?.name ?? null,
    projectId: entry.project_id,
    projectTitle: project?.title ?? null,
  }
}

export async function loadProjectBoard(
  db: Db,
  params: { companyId: string; projectId: string; userId: string; now?: Date },
): Promise<Outcome<{ board: ProjectBoard }>> {
  const now = params.now ?? new Date()
  const { data: project } = await db
    .from('project')
    .select('id')
    .eq('id', params.projectId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return { ok: false, status: 404, error: 'Project not found.' }

  const [phasesRes, entriesRes, base, running] = await Promise.all([
    db
      .from('phase')
      .select('*')
      .eq('company_id', params.companyId)
      .eq('project_id', params.projectId)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true }),
    db
      .from('time_entry')
      .select('*')
      .eq('company_id', params.companyId)
      .eq('project_id', params.projectId)
      .is('deleted_at', null)
      .order('started_at', { ascending: false }),
    db
      .from('estimate')
      .select('id')
      .eq('company_id', params.companyId)
      .eq('project_id', params.projectId)
      .eq('status', 'approved')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle(),
    loadRunningTimer(db, { companyId: params.companyId, userId: params.userId }),
  ])
  if (phasesRes.error) return dbError(phasesRes.error, 'Could not load phases.')
  if (entriesRes.error) return dbError(entriesRes.error, 'Could not load time entries.')

  const phases = phasesRes.data ?? []
  const entries = entriesRes.data ?? []

  const userIds = [...new Set(entries.map((e) => e.user_id))]
  const names = new Map<string, string | null>()
  if (userIds.length > 0) {
    const { data: users } = await db
      .from('app_user')
      .select('id, full_name')
      .eq('company_id', params.companyId)
      .in('id', userIds)
    for (const u of users ?? []) names.set(u.id, u.full_name)
  }

  const phaseIds = phases.map((p) => p.id)
  let assignedLineCount = 0
  if (phaseIds.length > 0) {
    const { count } = await db
      .from('phase_estimate_line')
      .select('estimate_line_id', { count: 'exact', head: true })
      .eq('company_id', params.companyId)
      .in('phase_id', phaseIds)
    assignedLineCount = count ?? 0
  }

  const actual = actualMinutesByPhase(
    entries.map((e) => ({
      phaseId: e.phase_id,
      startedAt: e.started_at,
      endedAt: e.ended_at,
      durationMinutes: e.duration_minutes,
    })),
    now,
  )
  const entryCounts = new Map<string, number>()
  for (const e of entries) entryCounts.set(e.phase_id, (entryCounts.get(e.phase_id) ?? 0) + 1)

  const rows: PhaseRow[] = phases.map((p) => ({
    ...p,
    variance: variance(hoursToMinutes(p.estimated_hours), actual.get(p.id) ?? 0),
    entryCount: entryCounts.get(p.id) ?? 0,
  }))
  const phaseNames = new Map(phases.map((p) => [p.id, p.name]))

  return {
    ok: true,
    board: {
      phases: rows,
      rollup: projectVariance(rows.map((r) => r.variance)),
      entries: entries.slice(0, 100).map((e) => ({
        ...e,
        user_name: names.get(e.user_id) ?? null,
        phase_name: phaseNames.get(e.phase_id) ?? null,
      })),
      running: running,
      hasBaseEstimate: Boolean(base.data),
      assignedLineCount,
      serverNow: now.toISOString(),
    },
  }
}

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

export interface PhasePatch {
  name?: string
  status?: PhaseStatus
  estimated_hours?: number | null
  scheduled_date?: string | null
  notes?: string | null
  sort_order?: number
}

/** Crew may move a phase along and leave notes; shaping the plan is owner/admin. */
const CREW_FIELDS = new Set(['status', 'notes'])

export function parsePhasePatch(body: unknown, role: AuthUser['role']): PhasePatch | string {
  const b = (body ?? {}) as Record<string, unknown>
  const patch: PhasePatch = {}
  for (const key of Object.keys(b)) {
    if (key === 'work_gate_acknowledged' || key === 'work_gate_offline') continue
    if (
      !['name', 'status', 'estimated_hours', 'scheduled_date', 'notes', 'sort_order'].includes(key)
    ) {
      return `Unknown field: ${key}.`
    }
    if (role === 'crew' && !CREW_FIELDS.has(key)) return 'Only an owner or admin can change that.'
  }
  if ('name' in b) {
    const name = typeof b.name === 'string' ? b.name.trim() : ''
    if (name.length < 1 || name.length > 200) return 'A phase needs a name.'
    patch.name = name
  }
  if ('status' in b) {
    if (!isPhaseStatus(b.status)) return 'Unknown status.'
    patch.status = b.status
  }
  if ('estimated_hours' in b) {
    if (b.estimated_hours === null || b.estimated_hours === '') patch.estimated_hours = null
    else {
      const n = Number(b.estimated_hours)
      if (!Number.isFinite(n) || n < 0 || n > 99_999)
        return 'Estimated hours must be a number of hours.'
      patch.estimated_hours = Math.round(n * 100) / 100
    }
  }
  if ('scheduled_date' in b) {
    const d = b.scheduled_date
    if (d === null || d === '') patch.scheduled_date = null
    else if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) patch.scheduled_date = d
    else return 'Scheduled date must be a date.'
  }
  if ('notes' in b) {
    if (b.notes === null || b.notes === '') patch.notes = null
    else if (typeof b.notes === 'string' && b.notes.length <= 5000) patch.notes = b.notes
    else return 'Notes are limited to 5000 characters.'
  }
  if ('sort_order' in b) {
    const n = Number(b.sort_order)
    if (!Number.isInteger(n) || n < 0 || n > 10_000) return 'Invalid order.'
    patch.sort_order = n
  }
  if (Object.keys(patch).length === 0) return 'No changes.'
  return patch
}

export async function loadPhase(
  db: Db,
  params: { companyId: string; id: string },
): Promise<Phase | null> {
  const { data } = await db
    .from('phase')
    .select('*')
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  return data ?? null
}

export async function createPhase(
  db: Db,
  params: {
    companyId: string
    actorId: string
    projectId: string
    name: string
    estimatedHours: number | null
  },
): Promise<Outcome<{ phase: Phase }>> {
  const { data: project } = await db
    .from('project')
    .select('id')
    .eq('id', params.projectId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return { ok: false, status: 404, error: 'Project not found.' }

  const { data: last } = await db
    .from('phase')
    .select('sort_order')
    .eq('project_id', params.projectId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()

  const { data, error } = await db
    .from('phase')
    .insert({
      company_id: params.companyId,
      project_id: params.projectId,
      name: params.name,
      estimated_hours: params.estimatedHours,
      sort_order: (last?.sort_order ?? -1) + 1,
      created_by: params.actorId,
    })
    .select('*')
    .single()
  if (error || !data) return dbError(error, 'Phase not created.')
  return { ok: true, phase: data }
}

export async function updatePhase(
  db: Db,
  params: { companyId: string; phase: Phase; patch: PhasePatch },
): Promise<Outcome<{ phase: Phase }>> {
  if ('estimated_hours' in params.patch && params.phase.hours_from_estimate) {
    return {
      ok: false,
      status: 409,
      error:
        'These hours come from the estimate. Change which estimate lines belong to this phase instead.',
    }
  }
  const { data, error } = await db
    .from('phase')
    .update(params.patch)
    .eq('id', params.phase.id)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .select('*')
    .single()
  if (error || !data) return dbError(error, 'Phase not saved.')
  return { ok: true, phase: data }
}

/**
 * Soft delete (Law 8). A phase with logged time is refused: removing it would
 * silently drop those hours from estimate-vs-actual.
 */
export async function deletePhase(
  db: Db,
  params: { companyId: string; actorId: string; phase: Phase },
): Promise<Outcome<object>> {
  const { count } = await db
    .from('time_entry')
    .select('id', { count: 'exact', head: true })
    .eq('phase_id', params.phase.id)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
  if ((count ?? 0) > 0) {
    return {
      ok: false,
      status: 409,
      error:
        'Time has been logged on this phase. Delete those entries first if this phase really should go.',
    }
  }
  const { error } = await db
    .from('phase')
    .update({ deleted_at: new Date().toISOString(), deleted_by: params.actorId })
    .eq('id', params.phase.id)
    .eq('company_id', params.companyId)
  if (error) return dbError(error, 'Phase not deleted.')
  // Its estimate lines go back to unassigned.
  await db.from('phase_estimate_line').delete().eq('phase_id', params.phase.id)
  await db.rpc('recompute_phase_estimates', {
    p_company_id: params.companyId,
    p_project_id: params.phase.project_id,
  })
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Estimate lines → phases (C15 item 3)
// ---------------------------------------------------------------------------

export interface LaborLineRow {
  id: string
  description: string
  group_label: string | null
  quantity: number
  unit: string
  hours: number | null
  phase_id: string | null
  suggested_phase_id: string | null
  candidate_phase_ids: string[]
}

export async function loadLaborLines(
  db: Db,
  params: { companyId: string; projectId: string },
): Promise<
  Outcome<{
    estimate: { id: string; version: number } | null
    lines: LaborLineRow[]
    phases: Phase[]
  }>
> {
  const { data: base } = await db
    .from('estimate')
    .select('id, version')
    .eq('company_id', params.companyId)
    .eq('project_id', params.projectId)
    .eq('status', 'approved')
    .is('deleted_at', null)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle()

  const { data: phases, error: phErr } = await db
    .from('phase')
    .select('*')
    .eq('company_id', params.companyId)
    .eq('project_id', params.projectId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: true })
  if (phErr) return dbError(phErr, 'Could not load phases.')
  if (!base) return { ok: true, estimate: null, lines: [], phases: phases ?? [] }

  const { data: lines, error } = await db
    .from('estimate_line')
    .select(
      'id, description, group_label, quantity, unit, kind, is_optional, is_selected, sort_order',
    )
    .eq('estimate_id', base.id)
    .eq('company_id', params.companyId)
    .eq('kind', 'labor')
    .order('sort_order', { ascending: true })
  if (error) return dbError(error, 'Could not load estimate lines.')

  const ids = (lines ?? []).map((l) => l.id)
  const assigned = new Map<string, string>()
  if (ids.length > 0) {
    const { data: rows } = await db
      .from('phase_estimate_line')
      .select('estimate_line_id, phase_id')
      .eq('company_id', params.companyId)
      .in('estimate_line_id', ids)
    for (const r of rows ?? []) assigned.set(r.estimate_line_id, r.phase_id)
  }

  const refs = (phases ?? []).map((p) => ({ id: p.id, name: p.name }))
  return {
    ok: true,
    estimate: base,
    phases: phases ?? [],
    lines: (lines ?? []).map((l) => {
      const s = suggestPhase({ description: l.description, groupLabel: l.group_label }, refs)
      return {
        id: l.id,
        description: l.description,
        group_label: l.group_label,
        quantity: Number(l.quantity),
        unit: l.unit,
        hours: lineHours({
          kind: l.kind,
          unit: l.unit,
          quantity: Number(l.quantity),
          isOptional: l.is_optional,
          isSelected: l.is_selected,
        }),
        phase_id: assigned.get(l.id) ?? null,
        suggested_phase_id: s.phaseId,
        candidate_phase_ids: s.candidateIds,
      }
    }),
  }
}

export function parseAssignments(
  body: unknown,
): Array<{ estimate_line_id: string; phase_id: string | null }> | string {
  const list = (body as { assignments?: unknown })?.assignments
  if (!Array.isArray(list) || list.length > 500) return 'Send a list of assignments.'
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const out: Array<{ estimate_line_id: string; phase_id: string | null }> = []
  for (const item of list) {
    const a = item as { estimate_line_id?: unknown; phase_id?: unknown }
    if (typeof a.estimate_line_id !== 'string' || !uuid.test(a.estimate_line_id))
      return 'Invalid line.'
    if (a.phase_id !== null && (typeof a.phase_id !== 'string' || !uuid.test(a.phase_id)))
      return 'Invalid phase.'
    out.push({ estimate_line_id: a.estimate_line_id, phase_id: a.phase_id })
  }
  return out
}

export async function saveLaborLineAssignments(
  db: Db,
  params: {
    companyId: string
    actorId: string
    projectId: string
    assignments: Array<{ estimate_line_id: string; phase_id: string | null }>
  },
): Promise<Outcome<{ saved: number }>> {
  const { data, error } = await db.rpc('set_phase_estimate_lines', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_actor: params.actorId,
    p_assignments: params.assignments as unknown as Json,
  })
  if (error) return dbError(error, 'Assignments not saved.')
  return { ok: true, saved: data ?? 0 }
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

export async function startTimer(
  db: Db,
  params: { companyId: string; userId: string; phaseId: string; note: string | null },
): Promise<Outcome<{ started: TimeEntry; stopped: TimeEntry | null; unchanged: boolean }>> {
  const { data, error } = await db.rpc('start_phase_timer', {
    p_company_id: params.companyId,
    p_user_id: params.userId,
    p_phase_id: params.phaseId,
    p_note: (params.note ?? null) as unknown as string,
  })
  if (error || !data) return dbError(error, 'Timer not started.')
  const r = data as unknown as { started: TimeEntry; stopped: TimeEntry | null; unchanged: boolean }
  return { ok: true, started: r.started, stopped: r.stopped, unchanged: r.unchanged }
}

export async function stopTimer(
  db: Db,
  params: { companyId: string; userId: string },
): Promise<Outcome<{ stopped: TimeEntry | null }>> {
  const { data, error } = await db.rpc('stop_phase_timer', {
    p_company_id: params.companyId,
    p_user_id: params.userId,
  })
  if (error) return dbError(error, 'Timer not stopped.')
  // A composite-returning function gives back a row of nulls when it returns null.
  const row = data as unknown as TimeEntry | null
  return { ok: true, stopped: row && row.id ? row : null }
}

/**
 * C17: stop one specific running entry at the moment the phone recorded,
 * replayed from the offline queue. Idempotent: an entry already finished
 * (by this replay or by a stop made elsewhere) is left exactly as it is.
 * The time is clamped between one second after the start and now, so a
 * phone clock running ahead cannot end an entry in the future.
 */
export async function stopTimerAt(
  db: Db,
  params: { companyId: string; userId: string; entryId: string; endedAt: string },
): Promise<Outcome<{ stopped: TimeEntry | null; alreadyStopped: boolean }>> {
  const { data: entry, error } = await db
    .from('time_entry')
    .select('*')
    .eq('company_id', params.companyId)
    .eq('user_id', params.userId)
    .eq('id', params.entryId)
    .maybeSingle()
  if (error) return dbError(error, 'Timer not stopped.')
  if (!entry) return { ok: false, status: 404, error: 'Timer not found.' }
  if (entry.ended_at !== null || entry.deleted_at !== null) {
    return { ok: true, stopped: null, alreadyStopped: true }
  }
  const asked = new Date(params.endedAt).getTime()
  const floor = new Date(entry.started_at).getTime() + 1000
  const endedAt = new Date(Math.max(floor, Math.min(Date.now(), asked))).toISOString()
  const { data: rows, error: upErr } = await db
    .from('time_entry')
    .update({ ended_at: endedAt })
    .eq('id', entry.id)
    .is('ended_at', null)
    .select('*')
  if (upErr) return dbError(upErr, 'Timer not stopped.')
  const row = (rows ?? [])[0] as TimeEntry | undefined
  return { ok: true, stopped: row ?? null, alreadyStopped: !row }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ManualEntryInput {
  phaseId: string
  startedAt: string
  endedAt: string
  note: string | null
  /** C17: the phone's id for this entry — the idempotency key for a queued sync. */
  id: string | null
  /** C17: a timer run on the phone with no signal, synced as a finished entry. */
  source: 'manual' | 'timer'
  createdOffline: boolean
}

export function parseManualEntry(body: unknown, now: Date): ManualEntryInput | string {
  const b = (body ?? {}) as Record<string, unknown>
  let id: string | null = null
  if (b.id !== undefined && b.id !== null) {
    if (typeof b.id !== 'string' || !UUID_RE.test(b.id)) return 'Invalid entry id.'
    id = b.id.toLowerCase()
  }
  const createdOffline = b.created_offline === true
  // Only a timer kept on the phone offline arrives finished with source "timer".
  const source = b.source === 'timer' && createdOffline ? 'timer' : 'manual'
  if (typeof b.phase_id !== 'string' || b.phase_id.length === 0) return 'Pick a phase.'
  if (typeof b.started_at !== 'string' || typeof b.ended_at !== 'string')
    return 'Enter a start and an end time.'
  const reason = validateManualTimes(b.started_at, b.ended_at, now)
  if (reason) return reason
  let note: string | null = null
  if (typeof b.note === 'string' && b.note.trim().length > 0) {
    if (b.note.length > 2000) return 'Notes are limited to 2000 characters.'
    note = b.note.trim()
  }
  return {
    phaseId: b.phase_id,
    startedAt: new Date(b.started_at).toISOString(),
    endedAt: new Date(b.ended_at).toISOString(),
    note,
    id,
    source,
    createdOffline,
  }
}

export async function createManualEntry(
  db: Db,
  params: {
    companyId: string
    userId: string
    phase: Phase
    startedAt: string
    endedAt: string
    note: string | null
    id?: string | null
    source?: 'manual' | 'timer'
    createdOffline?: boolean
  },
): Promise<Outcome<{ entry: TimeEntry; duplicate: boolean }>> {
  // A queued entry that already synced is returned, not logged twice. Checked
  // before the insert: a replay would otherwise "overlap" its own first copy.
  if (params.id) {
    const { data: existing } = await db
      .from('time_entry')
      .select('*')
      .eq('id', params.id)
      .maybeSingle()
    if (existing) {
      if (existing.company_id !== params.companyId || existing.user_id !== params.userId) {
        return { ok: false, status: 409, error: 'That entry id is already in use.' }
      }
      return { ok: true, entry: existing, duplicate: true }
    }
  }
  const { data, error } = await db
    .from('time_entry')
    .insert({
      ...(params.id ? { id: params.id } : {}),
      company_id: params.companyId,
      project_id: params.phase.project_id,
      phase_id: params.phase.id,
      user_id: params.userId,
      started_at: params.startedAt,
      ended_at: params.endedAt,
      note: params.note,
      source: params.source ?? 'manual',
      created_offline: params.createdOffline ?? false,
      created_by: params.userId,
    })
    .select('*')
    .single()
  if (error?.code === '23505' && params.id) {
    const { data: raced } = await db
      .from('time_entry')
      .select('*')
      .eq('id', params.id)
      .maybeSingle()
    if (raced && raced.company_id === params.companyId && raced.user_id === params.userId) {
      return { ok: true, entry: raced, duplicate: true }
    }
  }
  if (error || !data) return dbError(error, 'Time not logged.')
  return { ok: true, entry: data, duplicate: false }
}

/** Soft delete with attribution (Law 8). Crew may delete only their own. */
export async function deleteEntry(
  db: Db,
  params: { companyId: string; caller: AuthUser; id: string },
): Promise<Outcome<object>> {
  const { data: entry } = await db
    .from('time_entry')
    .select('id, user_id, ended_at')
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!entry) return { ok: false, status: 404, error: 'Time entry not found.' }
  if (params.caller.role === 'crew' && entry.user_id !== params.caller.id) {
    return { ok: false, status: 403, error: 'You can only delete your own time.' }
  }
  if (entry.ended_at === null) {
    return { ok: false, status: 409, error: 'That timer is still running. Stop it first.' }
  }
  const { error } = await db
    .from('time_entry')
    .update({ deleted_at: new Date().toISOString(), deleted_by: params.caller.id })
    .eq('id', params.id)
    .eq('company_id', params.companyId)
  if (error) return dbError(error, 'Time entry not deleted.')
  return { ok: true }
}

// ---------------------------------------------------------------------------
// The work gate (C12 item 4, called here per C15): warn, never block
// ---------------------------------------------------------------------------

export type GateResult =
  | { proceed: true }
  | {
      proceed: false
      status: number
      body: { error: string; work_gate?: ProjectContract['unsigned'] }
    }

/**
 * Before time is logged or a phase moves on a project with unsigned change
 * orders, the person must see "NOT APPROVED" and choose to continue. The first
 * request comes back 409 with the list; the retry carries
 * work_gate_acknowledged and is recorded as evidence before the write happens.
 */
export async function passWorkGate(
  db: Db,
  req: NextApiRequest,
  caller: AuthUser,
  projectId: string,
  context: Extract<WorkGateContext, 'phase_log' | 'time_entry' | 'field_capture'>,
): Promise<GateResult> {
  const contract = await loadProjectContract(db, { companyId: caller.companyId, projectId })
  if (contract.unsigned.length === 0) return { proceed: true }
  // C17: work captured with no signal could not have shown the warning. It is
  // never refused (warn, never block); the sync records that it happened.
  const offline = req.body?.work_gate_offline === true
  if (!offline && req.body?.work_gate_acknowledged !== true) {
    return {
      proceed: false,
      status: 409,
      body: {
        error: 'NOT APPROVED — this project has change orders the client has not signed.',
        work_gate: contract.unsigned,
      },
    }
  }
  const access = accessFromRequest(req)
  const ack = await acknowledgeWorkGate(db, {
    companyId: caller.companyId,
    projectId,
    actorId: caller.id,
    actorEmail: caller.email,
    context,
    ip: access.ip,
    userAgent: access.userAgent,
    offline,
  })
  if (!ack.ok) return { proceed: false, status: ack.status, body: { error: ack.error } }
  return { proceed: true }
}
