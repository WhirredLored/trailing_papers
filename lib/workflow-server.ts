import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import { formatCents, type Cents } from '@/lib/money'
import { companyAging } from '@/lib/invoice-server'
import {
  autoMoves,
  factsFromRow,
  legalTargets,
  type PipelineEvent,
  isProjectStatus,
  type PipelineCard,
  type ProjectStatus,
} from '@/lib/pipeline'
import {
  computeNudges,
  onToday,
  overHours,
  waitingOnClient,
  weekDays,
  type IssuedDoc,
  type Nudge,
  type OverHoursItem,
  type ScheduledPhase,
  type WaitingItem,
} from '@/lib/workflow'

/**
 * C18 — pipeline, schedule, dashboard, search. Server side: the service-role
 * client, with the caller's company filtered explicitly on every query.
 */

type Db = SupabaseClient<Database>
export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

export type { PipelineCard }

type ProjectJoin = {
  address_line1: string | null
  city: string | null
  client: { name: string } | null
} | null

export async function loadPipeline(db: Db, companyId: string): Promise<PipelineCard[]> {
  const { data, error } = await db
    .from('project')
    .select('id, title, status, updated_at, property:property_id ( address_line1, city, client:client_id ( name ) )')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
  if (error) throw new Error(error.message)

  // The database computes the facts, so the board offers exactly what the
  // guard trigger will accept.
  return Promise.all(
    (data ?? []).map(async (p) => {
      const { data: f, error: fe } = await db.rpc('project_transition_facts', { p_project_id: p.id })
      if (fe) throw new Error(fe.message)
      const facts = factsFromRow((f ?? {}) as Record<string, unknown>)
      const prop = p.property as unknown as ProjectJoin
      const status = p.status as ProjectStatus
      return {
        id: p.id,
        title: p.title,
        status,
        address: prop ? [prop.address_line1, prop.city].filter(Boolean).join(', ') : null,
        clientName: prop?.client?.name ?? null,
        facts,
        targets: legalTargets(status, facts),
      }
    }),
  )
}

export async function transitionProject(
  db: Db,
  params: { companyId: string; projectId: string; to: unknown; actorId: string },
): Promise<Outcome<{ from: ProjectStatus; to: ProjectStatus }>> {
  if (!isProjectStatus(params.to)) return { ok: false, status: 400, error: 'Unknown status.' }
  const { data, error } = await db.rpc('transition_project', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_to: params.to,
    p_actor: params.actorId,
  })
  if (error) {
    const status = error.code === 'P0002' ? 404 : error.code === '23514' ? 409 : 500
    return { ok: false, status, error: error.message }
  }
  const r = data as { from: ProjectStatus; to: ProjectStatus }
  return { ok: true, from: r.from, to: r.to }
}

/**
 * Carry a project along the pipeline after something happened on it (see
 * autoMoves). Best effort: the work that triggered it has already been saved,
 * so a failure here is logged and swallowed rather than undoing or failing it.
 * Each step goes through transition_project(), which re-checks the rules and
 * writes the audit row, so an automatic move is recorded like a manual one.
 */
export async function advanceProject(
  db: Db,
  params: { companyId: string; projectId: string; event: PipelineEvent; actorId: string },
): Promise<ProjectStatus[]> {
  try {
    const { data: p } = await db
      .from('project')
      .select('status')
      .eq('id', params.projectId)
      .eq('company_id', params.companyId)
      .is('deleted_at', null)
      .maybeSingle()
    if (!p || !isProjectStatus(p.status)) return []
    const { data: f, error } = await db.rpc('project_transition_facts', { p_project_id: params.projectId })
    if (error) throw new Error(error.message)
    const moves = autoMoves(p.status, params.event, factsFromRow((f ?? {}) as Record<string, unknown>))
    const done: ProjectStatus[] = []
    for (const to of moves) {
      const r = await transitionProject(db, { ...params, to })
      if (!r.ok) break
      done.push(to)
    }
    return done
  } catch (e) {
    console.error('advanceProject', params.projectId, e)
    return []
  }
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export interface TeamMember {
  id: string
  name: string
  role: string
}

export async function loadTeam(db: Db, companyId: string): Promise<TeamMember[]> {
  const { data } = await db
    .from('app_user')
    .select('id, full_name, role')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .order('full_name')
  return (data ?? []).map((u) => ({ id: u.id, name: u.full_name || 'Unnamed', role: u.role }))
}

/** Scheduled phases that touch [from, to] (inclusive), with their people. */
export async function loadScheduledPhases(
  db: Db,
  params: { companyId: string; from: string; to: string },
): Promise<ScheduledPhase[]> {
  const { data, error } = await db
    .from('phase')
    .select(
      'id, name, status, project_id, scheduled_date, scheduled_end_date, sort_order, project:project_id ( title, status, deleted_at ), phase_assignee ( user_id, app_user:user_id ( full_name ) )',
    )
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .not('scheduled_date', 'is', null)
    .lte('scheduled_date', params.to)
    .order('scheduled_date')
    .order('sort_order')
  if (error) throw new Error(error.message)
  return (data ?? [])
    .filter((p) => {
      const proj = p.project as unknown as { deleted_at: string | null; status: string } | null
      if (!proj || proj.deleted_at || proj.status === 'lost') return false
      const end = p.scheduled_end_date ?? p.scheduled_date!
      return end >= params.from
    })
    .map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      projectId: p.project_id,
      projectTitle: (p.project as unknown as { title: string }).title,
      scheduledDate: p.scheduled_date,
      scheduledEndDate: p.scheduled_end_date,
      assignees: ((p.phase_assignee ?? []) as unknown as Array<{
        user_id: string
        app_user: { full_name: string | null } | null
      }>).map((a) => ({ id: a.user_id, name: a.app_user?.full_name || 'Unnamed' })),
    }))
}

/** Open phases with no date, on projects that are signed and not finished. */
export async function loadUnscheduled(db: Db, companyId: string): Promise<ScheduledPhase[]> {
  const { data, error } = await db
    .from('phase')
    .select('id, name, status, project_id, sort_order, project:project_id ( title, status, deleted_at )')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .is('scheduled_date', null)
    .neq('status', 'complete')
    .order('sort_order')
  if (error) throw new Error(error.message)
  return (data ?? [])
    .filter((p) => {
      const proj = p.project as unknown as { status: string; deleted_at: string | null } | null
      return proj && !proj.deleted_at && ['approved', 'scheduled', 'in_progress'].includes(proj.status)
    })
    .map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      projectId: p.project_id,
      projectTitle: (p.project as unknown as { title: string }).title,
      scheduledDate: null,
      scheduledEndDate: null,
      assignees: [],
    }))
}

export async function loadWeek(db: Db, params: { companyId: string; start: string }) {
  const days = weekDays(params.start)
  const [phases, team, unscheduled] = await Promise.all([
    loadScheduledPhases(db, { companyId: params.companyId, from: days[0]!, to: days[6]! }),
    loadTeam(db, params.companyId),
    loadUnscheduled(db, params.companyId),
  ])
  return { days, phases, team, unscheduled }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

export interface SchedulePatch {
  scheduledDate: string | null
  scheduledEndDate: string | null
  assigneeIds: string[]
}

export function parseSchedulePatch(body: unknown): SchedulePatch | string {
  const b = (body ?? {}) as Record<string, unknown>
  const start = b.scheduled_date ?? null
  const end = b.scheduled_end_date ?? null
  const ids = b.assignee_ids ?? []
  if (start !== null && (typeof start !== 'string' || !ISO_DAY.test(start))) return 'Start date must be YYYY-MM-DD.'
  if (end !== null && (typeof end !== 'string' || !ISO_DAY.test(end))) return 'End date must be YYYY-MM-DD.'
  if (end !== null && start === null) return 'Set a start date before an end date.'
  if (start !== null && end !== null && (end as string) < (start as string)) return 'The end date is before the start.'
  if (!Array.isArray(ids) || ids.length > 25 || !ids.every((i) => typeof i === 'string' && /^[0-9a-f-]{36}$/i.test(i))) {
    return 'Assignees must be a list of user ids.'
  }
  return {
    scheduledDate: start as string | null,
    scheduledEndDate: end === start ? null : (end as string | null),
    assigneeIds: [...new Set(ids as string[])],
  }
}

/** Put a phase on the schedule (or take it off) and set who is on it. */
export async function schedulePhase(
  db: Db,
  params: { companyId: string; phaseId: string; patch: SchedulePatch; actorId: string },
): Promise<Outcome<object>> {
  const { data: phase } = await db
    .from('phase')
    .select('id, project_id')
    .eq('id', params.phaseId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!phase) return { ok: false, status: 404, error: 'Phase not found.' }

  const { error: ue } = await db
    .from('phase')
    .update({
      scheduled_date: params.patch.scheduledDate,
      scheduled_end_date: params.patch.scheduledEndDate,
    })
    .eq('id', params.phaseId)
    .eq('company_id', params.companyId)
  if (ue) return { ok: false, status: ue.code === '23514' ? 400 : 500, error: ue.message }

  const { data: current } = await db
    .from('phase_assignee')
    .select('user_id')
    .eq('phase_id', params.phaseId)
    .eq('company_id', params.companyId)
  const have = new Set((current ?? []).map((r) => r.user_id))
  const want = new Set(params.patch.assigneeIds)
  const drop = [...have].filter((id) => !want.has(id))
  const add = [...want].filter((id) => !have.has(id))
  if (drop.length) {
    const { error } = await db
      .from('phase_assignee')
      .delete()
      .eq('phase_id', params.phaseId)
      .eq('company_id', params.companyId)
      .in('user_id', drop)
    if (error) return { ok: false, status: 500, error: error.message }
  }
  if (add.length) {
    const { error } = await db.from('phase_assignee').insert(
      add.map((user_id) => ({
        phase_id: params.phaseId,
        user_id,
        company_id: params.companyId,
        created_by: params.actorId,
      })),
    )
    if (error) return { ok: false, status: error.code === '23503' ? 400 : 500, error: error.message }
  }
  if (params.patch.scheduledDate) {
    await advanceProject(db, {
      companyId: params.companyId,
      projectId: phase.project_id,
      event: 'scheduled',
      actorId: params.actorId,
    })
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export interface Dashboard {
  today: string
  onToday: ScheduledPhase[]
  onTheClock: Array<{ userId: string; userName: string; phaseName: string; projectId: string; projectTitle: string; startedAt: string }>
  waiting: WaitingItem[]
  aging: Awaited<ReturnType<typeof companyAging>>['company']
  agingByClient: Awaited<ReturnType<typeof companyAging>>['byClient']
  overHours: OverHoursItem[]
  nudges: Nudge[]
}

type ProjClient = { title: string; property: { client: { name: string } | null } | null } | null

export async function loadDashboard(
  db: Db,
  params: { companyId: string; today: string; now: Date },
): Promise<Dashboard> {
  const { companyId, today, now } = params

  const [scheduled, timers, estimates, cos, aging, phases] = await Promise.all([
    loadScheduledPhases(db, { companyId, from: today, to: today }),
    db
      .from('time_entry')
      .select('started_at, user_id, project_id, phase!time_entry_phase_fk ( name ), project:project_id ( title )')
      .eq('company_id', companyId)
      .is('deleted_at', null)
      .is('ended_at', null),
    db
      .from('estimate')
      .select('id, version, title, issued_at, total_cents, project_id, project:project_id ( title, deleted_at, property:property_id ( client:client_id ( name ) ) )')
      .eq('company_id', companyId)
      .eq('status', 'issued')
      .is('deleted_at', null),
    db
      .from('change_order')
      .select('id, number, title, issued_at, total_cents, project_id, project:project_id ( title, deleted_at, property:property_id ( client:client_id ( name ) ) )')
      .eq('company_id', companyId)
      .eq('status', 'issued'),
    companyAging(db, { companyId, today }),
    db
      .from('phase')
      .select('id, name, project_id, estimated_hours, project:project_id ( title, status, deleted_at )')
      .eq('company_id', companyId)
      .is('deleted_at', null)
      .not('estimated_hours', 'is', null),
  ])

  // An empty section must mean "nothing there", never "the query failed".
  for (const r of [timers, estimates, cos, phases]) if (r.error) throw new Error(r.error.message)

  // ── Waiting on the client ─────────────────────────────────────────────────
  const liveProject = (p: unknown) => {
    const proj = p as { deleted_at?: string | null } | null
    return Boolean(proj) && !proj!.deleted_at
  }
  const estRows = (estimates.data ?? []).filter((e) => e.issued_at && liveProject(e.project))
  const coRows = (cos.data ?? []).filter((c) => c.issued_at && liveProject(c.project))

  const issued: IssuedDoc[] = [
    ...estRows.map((e) => {
      const p = e.project as unknown as ProjClient
      return {
        kind: 'estimate' as const,
        id: e.id,
        label: e.title ? `Estimate v${e.version} — ${e.title}` : `Estimate v${e.version}`,
        projectId: e.project_id,
        projectTitle: p?.title ?? '',
        clientName: p?.property?.client?.name ?? null,
        issuedAt: e.issued_at!,
        totalCents: e.total_cents,
      }
    }),
    ...coRows.map((c) => {
      const p = c.project as unknown as ProjClient
      return {
        kind: 'change_order' as const,
        id: c.id,
        label: `Change Order #${c.number} — ${c.title}`,
        projectId: c.project_id,
        projectTitle: p?.title ?? '',
        clientName: p?.property?.client?.name ?? null,
        issuedAt: c.issued_at!,
        totalCents: c.total_cents,
      }
    }),
  ]

  // ── Over hours ────────────────────────────────────────────────────────────
  const phaseRows = (phases.data ?? []).filter((p) => {
    const proj = p.project as unknown as { status: string; deleted_at: string | null } | null
    return proj && !proj.deleted_at && !['closed', 'lost'].includes(proj.status)
  })
  const phaseIds = phaseRows.map((p) => p.id)
  const { data: entries } = phaseIds.length
    ? await db
        .from('time_entry')
        .select('phase_id, started_at, ended_at, duration_minutes')
        .eq('company_id', companyId)
        .is('deleted_at', null)
        .in('phase_id', phaseIds)
    : { data: [] }
  const over = overHours(
    phaseRows.map((p) => ({
      id: p.id,
      name: p.name,
      projectId: p.project_id,
      projectTitle: (p.project as unknown as { title: string }).title,
      estimatedHours: p.estimated_hours,
    })),
    (entries ?? []).map((e) => ({
      phaseId: e.phase_id,
      startedAt: e.started_at,
      endedAt: e.ended_at,
      durationMinutes: e.duration_minutes,
    })),
    now,
  )

  // ── Nudges ────────────────────────────────────────────────────────────────
  const estIds = estRows.map((e) => e.id)
  const views = new Map<string, number>()
  if (estIds.length) {
    const { data: docs } = await db
      .from('document')
      .select('id, related_id')
      .eq('company_id', companyId)
      .eq('kind', 'estimate')
      .in('related_id', estIds)
    const docToEst = new Map((docs ?? []).map((d) => [d.id, d.related_id]))
    if (docToEst.size) {
      const { data: links } = await db
        .from('share_link')
        .select('document_id, view_count')
        .eq('company_id', companyId)
        .in('document_id', [...docToEst.keys()])
      for (const l of links ?? []) {
        const est = l.document_id ? docToEst.get(l.document_id) : undefined
        if (est) views.set(est, (views.get(est) ?? 0) + l.view_count)
      }
    }
  }
  const coProjectIds = [...new Set(coRows.map((c) => c.project_id))]
  const { data: coEntries } = coProjectIds.length
    ? await db
        .from('time_entry')
        .select('project_id, started_at, ended_at')
        .eq('company_id', companyId)
        .is('deleted_at', null)
        .in('project_id', coProjectIds)
    : { data: [] }

  const nudges = computeNudges(
    {
      estimates: issued
        .filter((d) => d.kind === 'estimate')
        .map((d) => ({
          id: d.id,
          label: d.label,
          projectTitle: d.projectTitle,
          clientName: d.clientName,
          issuedAt: d.issuedAt,
          views: views.get(d.id) ?? 0,
        })),
      changeOrders: coRows.map((c) => ({
        id: c.id,
        number: c.number,
        title: c.title,
        projectId: c.project_id,
        projectTitle: (c.project as unknown as ProjClient)?.title ?? '',
        issuedAt: c.issued_at!,
      })),
      entries: (coEntries ?? []).map((t) => ({ projectId: t.project_id, startedAt: t.started_at, endedAt: t.ended_at })),
      invoices: aging.company.invoices.map((i) => ({
        id: i.id,
        numberText: i.number_text,
        clientName: i.client_name,
        dueDate: i.due_date,
        balanceCents: i.balance_cents,
        status: i.status,
        kind: i.kind,
      })),
    },
    today,
    (c) => formatCents(c as Cents),
  )

  // time_entry.user_id references auth.users, not app_user, so names are a
  // second lookup rather than an embed.
  const clockUserIds = [...new Set((timers.data ?? []).map((t) => t.user_id))]
  const { data: clockUsers } = clockUserIds.length
    ? await db.from('app_user').select('id, full_name').eq('company_id', companyId).in('id', clockUserIds)
    : { data: [] }
  const nameOf = new Map((clockUsers ?? []).map((u) => [u.id, u.full_name]))

  return {
    today,
    onToday: onToday(scheduled, today),
    onTheClock: (timers.data ?? []).map((t) => ({
      userId: t.user_id,
      userName: nameOf.get(t.user_id) || 'Someone',
      phaseName: (t.phase as unknown as { name: string } | null)?.name ?? '',
      projectId: t.project_id,
      projectTitle: (t.project as unknown as { title: string } | null)?.title ?? '',
      startedAt: t.started_at,
    })),
    waiting: waitingOnClient(issued, today),
    aging: aging.company,
    agingByClient: aging.byClient,
    overHours: over,
    nudges,
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export interface SearchHit {
  kind: 'client' | 'property' | 'project' | 'document'
  id: string
  label: string
  detail: string | null
  href: string
}

const DOC_HREF: Record<string, (id: string) => string> = {
  estimate: (id) => `/estimates/${id}`,
  change_order: (id) => `/change-orders/${id}`,
  invoice: (id) => `/invoices/${id}`,
}

/** `term` must come from searchTerm(): it is placed inside a PostgREST filter. */
export async function search(db: Db, params: { companyId: string; term: string }): Promise<SearchHit[]> {
  const like = `%${params.term}%`
  const c = params.companyId
  const [clients, properties, projects, documents, invoices] = await Promise.all([
    db
      .from('client')
      .select('id, name, company_name')
      .eq('company_id', c)
      .is('deleted_at', null)
      .or(`name.ilike.${like},company_name.ilike.${like}`)
      .limit(8),
    db
      .from('property')
      .select('id, address_line1, city, client:client_id ( name )')
      .eq('company_id', c)
      .is('deleted_at', null)
      .or(`address_line1.ilike.${like},city.ilike.${like}`)
      .limit(8),
    db
      .from('project')
      .select('id, title, status')
      .eq('company_id', c)
      .is('deleted_at', null)
      .ilike('title', like)
      .limit(8),
    db
      .from('document')
      .select('id, kind, related_id, number_text, version')
      .eq('company_id', c)
      .in('kind', ['estimate', 'change_order', 'invoice'])
      .ilike('number_text', like)
      .limit(8),
    db
      .from('invoice')
      .select('id, number_text, title')
      .eq('company_id', c)
      .not('number_text', 'is', null)
      .ilike('number_text', like)
      .limit(8),
  ])

  const hits: SearchHit[] = []
  for (const r of clients.data ?? []) {
    hits.push({ kind: 'client', id: r.id, label: r.name, detail: r.company_name, href: `/clients/${r.id}` })
  }
  for (const r of properties.data ?? []) {
    hits.push({
      kind: 'property',
      id: r.id,
      label: [r.address_line1, r.city].filter(Boolean).join(', '),
      detail: (r.client as unknown as { name: string } | null)?.name ?? null,
      href: `/properties/${r.id}`,
    })
  }
  for (const r of projects.data ?? []) {
    hits.push({ kind: 'project', id: r.id, label: r.title, detail: r.status, href: `/projects/${r.id}` })
  }
  const seen = new Set<string>()
  for (const r of documents.data ?? []) {
    const href = r.related_id ? DOC_HREF[r.kind]?.(r.related_id) : undefined
    if (!href || seen.has(href)) continue
    seen.add(href)
    hits.push({ kind: 'document', id: r.id, label: r.number_text, detail: r.kind.replace('_', ' '), href })
  }
  for (const r of invoices.data ?? []) {
    const href = `/invoices/${r.id}`
    if (seen.has(href)) continue
    seen.add(href)
    hits.push({ kind: 'document', id: r.id, label: r.number_text!, detail: r.title, href })
  }
  return hits
}
