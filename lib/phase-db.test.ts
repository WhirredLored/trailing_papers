/**
 * C15 acceptance against the live project — phases, templates, timers, hours.
 *
 * HOW TO RUN
 *   npm run test:phases
 *
 * Seeds BOTH tenants (CLAUDE.md), each with an approved estimate carrying labor
 * lines. Tenant A runs everything: the default template seeds once and applies
 * by copy; estimate lines map to phases and set their hours; timers start,
 * switch, stop and survive a "reload" (a fresh client reads them back); manual
 * entries are refused when they overlap the same person's time; the board's
 * variance matches the arithmetic; and an unsigned change order trips the work
 * gate, whose acknowledgement is recorded. Tenant B proves the server paths
 * refuse cross-company ids.
 *
 * Teardown is in foreign-key order and THROWS on anything left behind:
 *   change orders → audit → phases/time (purge_project_phases) → templates →
 *   estimates → project/property/client → users → company
 */

import { randomUUID } from 'node:crypto'
import type { NextApiRequest } from 'next'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import type { AuthUser } from './auth-server'
import { asJson, rowToDraft, snapshot, termsOf } from './estimate-server'
import {
  applyTemplate,
  createManualEntry,
  createPhase,
  deleteEntry,
  deletePhase,
  listTemplates,
  loadLaborLines,
  loadPhase,
  loadProjectBoard,
  loadRunningTimer,
  passWorkGate,
  saveLaborLineAssignments,
  saveTemplate,
  startTimer,
  stopTimer,
  updatePhase,
} from './phase-server'
import { variance } from './phase'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[phase-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `c15-${Date.now()}`

  interface Tenant {
    companyId: string
    projectId: string
    estimateId: string
    lines: Record<string, string>
    owner: AuthUser
    crew: AuthUser
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  const userIds: string[] = []

  async function makeUser(
    companyId: string,
    role: 'owner' | 'crew',
    label: string,
  ): Promise<AuthUser> {
    const email = `${TAG}-${label}-${role}@example.com`
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: companyId, role },
    })
    expect(error, error?.message).toBeNull()
    const id = data.user!.id
    userIds.push(id)
    const { error: auErr } = await admin
      .from('app_user')
      .insert({ id, company_id: companyId, role, full_name: `${label} ${role}` })
    expect(auErr, auErr?.message).toBeNull()
    return { id, companyId, role, email }
  }

  const LINES = [
    // [key, kind, description, qty, unit, group, optional, selected]
    ['siding', 'labor', 'Install siding', 20, 'hour', 'Siding', false, false],
    ['jchannel', 'labor', 'J-channel at openings', 6, 'hour', null, false, false],
    ['demo', 'labor', 'Tear-off crew', 2, 'day', 'Demo', false, false],
    ['mixed', 'labor', 'Siding and trim touch-up', 3, 'hour', null, false, false],
    ['optional', 'labor', 'Optional soffit vent labor', 5, 'hour', null, true, false],
    ['material', 'material', 'Vinyl siding, 5 squares', 5, 'sq', 'Siding', false, false],
  ] as const

  async function seed(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company } = await admin
      .from('company')
      .insert({ name: `${TAG}-${label}` })
      .select()
      .single()
    const companyId = company!.id
    const owner = await makeUser(companyId, 'owner', label)
    const crew = await makeUser(companyId, 'crew', label)
    const { data: client } = await admin
      .from('client')
      .insert({ company_id: companyId, name: `${TAG} ${label} Owner` })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({ company_id: companyId, client_id: client!.id, address_line1: '15 Phase Rd' })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({ company_id: companyId, property_id: property!.id, title: `${TAG} ${label} job` })
      .select()
      .single()

    // An approved estimate the honest way: draft + lines → issue_estimate → approved.
    const { data: est } = await admin
      .from('estimate')
      .insert({ company_id: companyId, project_id: project!.id, version: 1, created_by: owner.id })
      .select()
      .single()
    const { data: lineRows, error: lineErr } = await admin
      .from('estimate_line')
      .insert(
        LINES.map(([key, kind, description, quantity, unit, group, optional, selected], i) => ({
          estimate_id: est!.id,
          company_id: companyId,
          sort_order: i,
          kind,
          description,
          quantity,
          unit,
          group_label: group,
          is_optional: optional,
          is_selected: selected,
          unit_price_cents: 5000,
          unit_cost_cents: 3000,
          derivation: key,
        })),
      )
      .select('id, derivation')
    expect(lineErr, lineErr?.message).toBeNull()
    const lines: Record<string, string> = {}
    for (const r of lineRows ?? []) lines[r.derivation!] = r.id

    const { data: full } = await admin.from('estimate').select('*').eq('id', est!.id).single()
    const { data: stored } = await admin
      .from('estimate_line')
      .select('*')
      .eq('estimate_id', est!.id)
    const computed = snapshot(
      (stored ?? []).map((l) => rowToDraft(l as Tables<'estimate_line'>)),
      termsOf(full as Tables<'estimate'>),
    )
    const issued = await admin.rpc('issue_estimate', {
      p_estimate_id: est!.id,
      p_company_id: companyId,
      p_detail_level: 'itemized',
      p_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      p_totals: asJson(computed.totalsJson),
      p_profit: asJson(computed.profitJson),
    })
    expect(issued.error, issued.error?.message).toBeNull()
    const approved = await admin.from('estimate').update({ status: 'approved' }).eq('id', est!.id)
    expect(approved.error, approved.error?.message).toBeNull()

    return { companyId, projectId: project!.id, estimateId: est!.id, lines, owner, crew }
  }

  const fakeReq = (body: Record<string, unknown>) =>
    ({
      body,
      headers: { 'user-agent': 'vitest C15', 'x-forwarded-for': '203.0.113.15' },
      socket: {},
    }) as unknown as NextApiRequest

  beforeAll(async () => {
    t.A = await seed('A')
    t.B = await seed('B')
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (label: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const seeded = Object.values(t).filter(Boolean) as Tenant[]
    for (const s of seeded) {
      const { data: cos } = await admin
        .from('change_order')
        .select('id')
        .eq('company_id', s.companyId)
      for (const c of cos ?? [])
        fail(`purge_change_order`, await admin.rpc('purge_change_order', { p_id: c.id }))
      fail(
        'purge_company_audit',
        await admin.rpc('purge_company_audit', { p_company_id: s.companyId }),
      )
      const { data: projects } = await admin
        .from('project')
        .select('id')
        .eq('company_id', s.companyId)
      for (const p of projects ?? [])
        fail(
          'purge_project_phases',
          await admin.rpc('purge_project_phases', { p_project_id: p.id }),
        )
      fail(
        'phase_template',
        await admin.from('phase_template').delete().eq('company_id', s.companyId),
      )
      fail(
        'retire estimates',
        await admin
          .from('estimate')
          .update({ deleted_at: new Date().toISOString() })
          .eq('company_id', s.companyId),
      )
      fail('estimates', await admin.from('estimate').delete().eq('company_id', s.companyId))
      for (const table of ['project', 'property', 'client', 'app_user'] as const) {
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
      }
    }
    for (const id of userIds) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of seeded)
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
    for (const s of seeded) {
      for (const table of [
        'phase',
        'time_entry',
        'phase_template',
        'phase_template_item',
      ] as const) {
        const { count } = await admin
          .from(table)
          .select('id', { count: 'exact', head: true })
          .eq('company_id', s.companyId)
        if (count) failures.push(`${table} rows left for ${s.companyId}`)
      }
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[phase-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  const ph: Record<string, string> = {}

  describe('templates', () => {
    it('seeds the exterior sequence once, in order', async () => {
      const first = await listTemplates(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
      })
      expect(first.ok).toBe(true)
      if (!first.ok) return
      expect(first.templates).toHaveLength(1)
      expect(first.templates[0]!.items.map((i) => i.name)).toEqual([
        'Demo',
        'Water barrier',
        'Backerboard',
        'J-channel',
        'Siding',
        'Trim / soffit / fascia',
        'Cleanup',
      ])
      const again = await listTemplates(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
      })
      expect(again.ok && again.templates).toHaveLength(1)
    })

    it('applies by copy: a later template edit does not rewrite the project', async () => {
      const list = await listTemplates(admin, { companyId: t.A!.companyId, actorId: t.A!.owner.id })
      const tpl = list.ok ? list.templates[0]! : null
      const applied = await applyTemplate(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        templateId: tpl!.id,
      })
      expect(applied.ok).toBe(true)
      if (!applied.ok) return
      expect(applied.phases.map((p) => [p.name, p.sort_order])).toEqual([
        ['Demo', 0],
        ['Water barrier', 1],
        ['Backerboard', 2],
        ['J-channel', 3],
        ['Siding', 4],
        ['Trim / soffit / fascia', 5],
        ['Cleanup', 6],
      ])
      for (const p of applied.phases) ph[p.name] = p.id
      expect(
        applied.phases.every((p) => p.status === 'not_started' && p.source_template_id === tpl!.id),
      ).toBe(true)

      const edited = await saveTemplate(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        id: tpl!.id,
        name: 'Renamed',
        items: ['Only one phase now'],
      })
      expect(edited.ok).toBe(true)
      const { data: phases } = await admin
        .from('phase')
        .select('name')
        .eq('project_id', t.A!.projectId)
        .is('deleted_at', null)
        .order('sort_order')
      expect(phases!.map((p) => p.name)).toHaveLength(7)
      expect(phases![0]!.name).toBe('Demo')
    })

    it('an ad-hoc phase goes after the template phases', async () => {
      const r = await createPhase(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        name: 'Punch list',
        estimatedHours: null,
      })
      expect(r.ok && r.phase.sort_order).toBe(7)
      if (r.ok) ph['Punch list'] = r.phase.id
    })

    it("refuses another company's template or project", async () => {
      const listB = await listTemplates(admin, {
        companyId: t.B!.companyId,
        actorId: t.B!.owner.id,
      })
      const tplB = listB.ok ? listB.templates[0]!.id : ''
      const cross = await applyTemplate(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        templateId: tplB,
      })
      expect(cross.ok).toBe(false)
      expect(!cross.ok && cross.status).toBe(404)
      const crossProject = await applyTemplate(admin, {
        companyId: t.B!.companyId,
        actorId: t.B!.owner.id,
        projectId: t.A!.projectId,
        templateId: tplB,
      })
      expect(!crossProject.ok && crossProject.status).toBe(404)
    })
  })

  describe('estimated hours from the estimate', () => {
    it('suggests a phase only where exactly one matches', async () => {
      const r = await loadLaborLines(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
      })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      const by = new Map(r.lines.map((l) => [l.id, l]))
      expect(r.lines).toHaveLength(5) // labor only; the material line is not listed
      expect(by.get(t.A!.lines.siding!)!.suggested_phase_id).toBe(ph.Siding)
      expect(by.get(t.A!.lines.jchannel!)!.suggested_phase_id).toBe(ph['J-channel'])
      expect(by.get(t.A!.lines.demo!)!.suggested_phase_id).toBe(ph.Demo)
      expect(by.get(t.A!.lines.demo!)!.hours).toBeNull() // a day rate carries no hours
      const mixed = by.get(t.A!.lines.mixed!)!
      expect(mixed.suggested_phase_id).toBeNull()
      expect(mixed.candidate_phase_ids.sort()).toEqual(
        [ph.Siding, ph['Trim / soffit / fascia']].sort(),
      )
      expect(by.get(t.A!.lines.optional!)!.hours).toBeNull()
    })

    it('sets each phase’s hours from its assigned lines, server-side', async () => {
      const r = await saveLaborLineAssignments(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        assignments: [
          { estimate_line_id: t.A!.lines.siding!, phase_id: ph.Siding! },
          { estimate_line_id: t.A!.lines.mixed!, phase_id: ph.Siding! },
          { estimate_line_id: t.A!.lines.jchannel!, phase_id: ph['J-channel']! },
          { estimate_line_id: t.A!.lines.demo!, phase_id: ph.Demo! },
          { estimate_line_id: t.A!.lines.optional!, phase_id: ph['Trim / soffit / fascia']! },
        ],
      })
      expect(r.ok, !r.ok ? r.error : '').toBe(true)
      const { data } = await admin
        .from('phase')
        .select('name, estimated_hours, hours_from_estimate')
        .eq('project_id', t.A!.projectId)
      const by = new Map(data!.map((p) => [p.name, p]))
      expect(Number(by.get('Siding')!.estimated_hours)).toBe(23)
      expect(Number(by.get('J-channel')!.estimated_hours)).toBe(6)
      // Assigned, but a day rate: accounted for, zero hours.
      expect(Number(by.get('Demo')!.estimated_hours)).toBe(0)
      expect(by.get('Demo')!.hours_from_estimate).toBe(true)
      // Assigned, but an optional line the client did not take.
      expect(Number(by.get('Trim / soffit / fascia')!.estimated_hours)).toBe(0)
      expect(by.get('Cleanup')!.estimated_hours).toBeNull()
      expect(by.get('Cleanup')!.hours_from_estimate).toBe(false)
    })

    it('unassigning a phase’s last line hands its hours back to manual', async () => {
      await saveLaborLineAssignments(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        assignments: [
          { estimate_line_id: t.A!.lines.demo!, phase_id: null },
          { estimate_line_id: t.A!.lines.optional!, phase_id: null },
        ],
      })
      const demo = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Demo! })
      expect(demo!.estimated_hours).toBeNull()
      expect(demo!.hours_from_estimate).toBe(false)
    })

    it('refuses a hand edit of hours that come from the estimate', async () => {
      const siding = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Siding! })
      const r = await updatePhase(admin, {
        companyId: t.A!.companyId,
        phase: siding!,
        patch: { estimated_hours: 99 },
      })
      expect(!r.ok && r.status).toBe(409)
    })

    it('refuses a material line, and another company’s line', async () => {
      const material = await saveLaborLineAssignments(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        assignments: [{ estimate_line_id: t.A!.lines.material!, phase_id: ph.Siding! }],
      })
      expect(!material.ok && material.error).toMatch(/not a labor line/)
      const cross = await saveLaborLineAssignments(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        projectId: t.A!.projectId,
        assignments: [{ estimate_line_id: t.B!.lines.siding!, phase_id: ph.Siding! }],
      })
      expect(cross.ok).toBe(false)
    })
  })

  describe('timers', () => {
    it('starts, moves a not-started phase to in progress, and is idempotent', async () => {
      const r = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phaseId: ph.Siding!,
        note: 'north wall',
      })
      expect(r.ok, !r.ok ? r.error : '').toBe(true)
      if (!r.ok) return
      expect(r.started.ended_at).toBeNull()
      expect(r.stopped).toBeNull()
      expect((await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Siding! }))!.status).toBe(
        'in_progress',
      )

      const again = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phaseId: ph.Siding!,
        note: null,
      })
      expect(again.ok && again.unchanged).toBe(true)
      expect(again.ok && again.started.id).toBe(r.started.id)
    })

    it('survives the app closing: a fresh client reads the running timer back', async () => {
      const reopened = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
      const running = await loadRunningTimer(reopened, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
      })
      expect(running?.phaseName).toBe('Siding')
      expect(running?.projectId).toBe(t.A!.projectId)
    })

    it('switching stops the running timer at the instant the new one starts', async () => {
      await new Promise((r) => setTimeout(r, 1100))
      const r = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phaseId: ph['J-channel']!,
        note: null,
      })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.stopped).not.toBeNull()
      expect(r.stopped!.phase_id).toBe(ph.Siding)
      expect(new Date(r.stopped!.ended_at!).getTime()).toBe(
        new Date(r.started.started_at).getTime(),
      )
      const { count } = await admin
        .from('time_entry')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', t.A!.owner.id)
        .is('ended_at', null)
      expect(count).toBe(1)
    })

    it('the database refuses a second running timer for the same person', async () => {
      const r = await admin.from('time_entry').insert({
        company_id: t.A!.companyId,
        project_id: t.A!.projectId,
        phase_id: ph.Demo!,
        user_id: t.A!.owner.id,
        started_at: new Date().toISOString(),
        source: 'timer',
      })
      expect(r.error?.code).toBe('23P01')
    })

    it('stop is idempotent', async () => {
      const first = await stopTimer(admin, { companyId: t.A!.companyId, userId: t.A!.owner.id })
      expect(first.ok && first.stopped?.phase_id).toBe(ph['J-channel'])
      const second = await stopTimer(admin, { companyId: t.A!.companyId, userId: t.A!.owner.id })
      expect(second.ok && second.stopped).toBeNull()
    })

    it('a finished entry cannot be re-timed or moved', async () => {
      const { data: e } = await admin
        .from('time_entry')
        .select('id, started_at')
        .eq('phase_id', ph.Siding!)
        .limit(1)
        .single()
      const moved = await admin.from('time_entry').update({ phase_id: ph.Demo! }).eq('id', e!.id)
      expect(moved.error?.message).toMatch(/cannot be rewritten/)
      const reEnded = await admin
        .from('time_entry')
        .update({ ended_at: new Date().toISOString() })
        .eq('id', e!.id)
      expect(reEnded.error?.message).toMatch(/already finished/)
    })
  })

  describe('manual entries and overlap', () => {
    const day = new Date(Date.now() - 2 * 86_400_000)
    const at = (h: number, m = 0) => {
      const d = new Date(day)
      d.setUTCHours(h, m, 0, 0)
      return d.toISOString()
    }
    let crewEntryId = ''

    it('logs "I forgot to start it" time', async () => {
      const backer = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Backerboard! })
      const set = await updatePhase(admin, {
        companyId: t.A!.companyId,
        phase: backer!,
        patch: { estimated_hours: 4 },
      })
      expect(set.ok).toBe(true)
      const r1 = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phase: backer!,
        startedAt: at(7),
        endedAt: at(10),
        note: 'forgot',
      })
      expect(r1.ok && r1.entry.duration_minutes).toBe(180)
      const r2 = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phase: backer!,
        startedAt: at(10),
        endedAt: at(11, 30),
        note: null,
      })
      expect(r2.ok && r2.entry.duration_minutes).toBe(90) // adjacent, not overlapping
    })

    it('refuses time that overlaps the same person, with a plain reason', async () => {
      const backer = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Backerboard! })
      const r = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phase: backer!,
        startedAt: at(9),
        endedAt: at(9, 45),
        note: null,
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.status).toBe(409)
      expect(!r.ok && r.error).toMatch(/overlaps/)
    })

    it('another person may log the same hours', async () => {
      const backer = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Backerboard! })
      const r = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.crew.id,
        phase: backer!,
        startedAt: at(9),
        endedAt: at(9, 45),
        note: null,
      })
      expect(r.ok).toBe(true)
      if (r.ok) crewEntryId = r.entry.id
    })

    it('refuses a backfill over a running timer', async () => {
      const started = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.crew.id,
        phaseId: ph.Cleanup!,
        note: null,
      })
      expect(started.ok).toBe(true)
      const cleanup = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Cleanup! })
      const r = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.crew.id,
        phase: cleanup!,
        startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        endedAt: new Date(Date.now() + 60_000).toISOString(),
        note: null,
      })
      expect(!r.ok && r.status).toBe(409)
      await stopTimer(admin, { companyId: t.A!.companyId, userId: t.A!.crew.id })
    })

    it('crew may delete only their own time; deletion is soft and attributed', async () => {
      const { data: ownerEntry } = await admin
        .from('time_entry')
        .select('id')
        .eq('user_id', t.A!.owner.id)
        .eq('phase_id', ph.Backerboard!)
        .limit(1)
        .single()
      const denied = await deleteEntry(admin, {
        companyId: t.A!.companyId,
        caller: t.A!.crew,
        id: ownerEntry!.id,
      })
      expect(!denied.ok && denied.status).toBe(403)

      const own = await deleteEntry(admin, {
        companyId: t.A!.companyId,
        caller: t.A!.crew,
        id: crewEntryId,
      })
      expect(own.ok).toBe(true)
      const { data: row } = await admin
        .from('time_entry')
        .select('deleted_at, deleted_by')
        .eq('id', crewEntryId)
        .single()
      expect(row!.deleted_at).not.toBeNull()
      expect(row!.deleted_by).toBe(t.A!.crew.id)
      const twice = await admin
        .from('time_entry')
        .update({ deleted_at: new Date().toISOString(), deleted_by: t.A!.owner.id })
        .eq('id', crewEntryId)
      expect(twice.error?.message).toMatch(/already deleted/)
    })

    it('a phase with logged time cannot be deleted', async () => {
      const backer = await loadPhase(admin, { companyId: t.A!.companyId, id: ph.Backerboard! })
      const r = await deletePhase(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        phase: backer!,
      })
      expect(!r.ok && r.status).toBe(409)
    })
  })

  describe('estimate vs actual on the board', () => {
    it('matches the arithmetic per phase and for the project', async () => {
      const r = await loadProjectBoard(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        userId: t.A!.owner.id,
      })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      const by = new Map(r.board.phases.map((p) => [p.name, p]))
      // Backerboard: 4 h estimated, 3 h + 1 h 30 m logged by the owner; the
      // crew's 45 m was deleted and must not count.
      expect(by.get('Backerboard')!.variance).toEqual(variance(240, 270))
      expect(by.get('Backerboard')!.variance).toMatchObject({
        varianceMinutes: 30,
        varianceBp: 1250,
        state: 'over',
      })
      expect(by.get('Siding')!.variance.estimatedMinutes).toBe(23 * 60)
      expect(by.get('Water barrier')!.variance.state).toBe('no_estimate')

      // Roll-up: estimated phases only; Cleanup and Demo have no estimate.
      const estimated = r.board.phases.filter((p) => p.variance.estimatedMinutes !== null)
      const est = estimated.reduce((s, p) => s + p.variance.estimatedMinutes!, 0)
      const act = estimated.reduce((s, p) => s + p.variance.actualMinutes, 0)
      expect(r.board.rollup.estimatedMinutes).toBe(est)
      expect(r.board.rollup.actualMinutes).toBe(act)
      expect(r.board.rollup.varianceBp).toBe(variance(est, act).varianceBp)
      expect(r.board.running).toBeNull()
      expect(r.board.hasBaseEstimate).toBe(true)
      expect(r.board.assignedLineCount).toBe(3)
    })
  })

  describe('work gate', () => {
    it('warns on an unsigned change order, then records the acknowledgement', async () => {
      const { error } = await admin.from('change_order').insert({
        company_id: t.A!.companyId,
        project_id: t.A!.projectId,
        estimate_id: t.A!.estimateId,
        number: 1,
        title: 'Rotten sheathing',
      })
      expect(error, error?.message).toBeNull()

      const first = await passWorkGate(admin, fakeReq({}), t.A!.owner, t.A!.projectId, 'time_entry')
      expect(first.proceed).toBe(false)
      if (first.proceed) return
      expect(first.status).toBe(409)
      expect(first.body.work_gate?.map((c) => c.title)).toEqual(['Rotten sheathing'])

      const acked = await passWorkGate(
        admin,
        fakeReq({ work_gate_acknowledged: true }),
        t.A!.owner,
        t.A!.projectId,
        'time_entry',
      )
      expect(acked.proceed).toBe(true)
      const { data: events } = await admin
        .from('audit_event')
        .select('action, detail, ip')
        .eq('company_id', t.A!.companyId)
        .eq('action', 'work_gate.acknowledged')
      expect(events).toHaveLength(1)
      expect((events![0]!.detail as { context: string }).context).toBe('time_entry')
      expect(events![0]!.ip).toBe('203.0.113.15')
    })
  })

  describe('tenancy on the server paths', () => {
    it("company B cannot load, time, or board company A's phases", async () => {
      expect(await loadPhase(admin, { companyId: t.B!.companyId, id: ph.Siding! })).toBeNull()
      const timer = await startTimer(admin, {
        companyId: t.B!.companyId,
        userId: t.B!.owner.id,
        phaseId: ph.Siding!,
        note: null,
      })
      expect(!timer.ok && timer.status).toBe(404)
      const board = await loadProjectBoard(admin, {
        companyId: t.B!.companyId,
        projectId: t.A!.projectId,
        userId: t.B!.owner.id,
      })
      expect(!board.ok && board.status).toBe(404)
      const lines = await saveLaborLineAssignments(admin, {
        companyId: t.B!.companyId,
        actorId: t.B!.owner.id,
        projectId: t.A!.projectId,
        assignments: [],
      })
      expect(!lines.ok && lines.status).toBe(404)
    })

    it('a time entry cannot point at a phase on another project', async () => {
      const r = await admin.from('time_entry').insert({
        company_id: t.B!.companyId,
        project_id: t.B!.projectId,
        phase_id: ph.Siding!,
        user_id: t.B!.owner.id,
        started_at: new Date(Date.now() - 3_600_000).toISOString(),
        ended_at: new Date(Date.now() - 1_800_000).toISOString(),
        source: 'manual',
      })
      expect(r.error?.code).toBe('23503')
    })
  })
}
