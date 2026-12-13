/**
 * C18 acceptance against the live project — pipeline, dashboard, nudges.
 *
 * HOW TO RUN
 *   npm run test:pipeline
 *
 * Seeds BOTH tenants (CLAUDE.md). Proves:
 *   - the SQL mirror of the transition map agrees with lib/pipeline.ts on every
 *     from → to pair under several sets of facts (so the API and the UI can
 *     never disagree about what is legal);
 *   - illegal transitions are refused by transition_project(), by a direct
 *     update from a signed-in user, and by an insert straight into 'approved';
 *   - a legal transition writes its audit event, and another company's id 404s;
 *   - the dashboard's figures match the rows seeded underneath it, and each
 *     nudge fires on exactly its condition.
 *
 * Teardown in foreign-key order, THROWS on anything left behind:
 *   invoices → change orders → signatures/documents → audit → links → phases/time
 *   → estimates → documents → counters → project/property/client → users → company
 */

import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { asJson, rowToDraft, snapshot, termsOf } from './estimate-server'
import { createChangeOrder, issueChangeOrder, saveChangeOrderDraft } from './change-order-server'
import { createInvoiceDraft, issueInvoice } from './invoice-server'
import { ALL_STATUSES, canTransition, factsFromRow, type TransitionFacts } from './pipeline'
import { addDays } from './workflow'
import {
  loadDashboard,
  loadPipeline,
  schedulePhase,
  search,
  transitionProject,
} from './workflow-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SERVICE_KEY || !ANON_KEY) {
  console.warn('[pipeline-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 })

  const TAG = `c18-${Date.now()}`
  const PASSWORD = `Pw-${randomUUID()}`

  interface Tenant {
    companyId: string
    ownerId: string
    email: string
    clientId: string
    propertyId: string
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  const userIds: string[] = []

  async function seedTenant(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company, error: ce } = await admin
      .from('company')
      .insert({ name: `${TAG}-${label}` })
      .select()
      .single()
    expect(ce, ce?.message).toBeNull()
    const companyId = company!.id
    const email = `${TAG}-${label}-owner@example.com`
    const { data: u, error: ue } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: { company_id: companyId, role: 'owner' },
    })
    expect(ue, ue?.message).toBeNull()
    userIds.push(u.user!.id)
    await admin
      .from('app_user')
      .insert({ id: u.user!.id, company_id: companyId, role: 'owner', full_name: `${label} Owner` })
      .throwOnError()
    const { data: client } = await admin
      .from('client')
      .insert({ company_id: companyId, name: `${TAG} ${label} Zephyrine Client` })
      .select()
      .single()
      .throwOnError()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: companyId,
        client_id: client!.id,
        address_line1: `18 ${TAG} Pipeline Rd`,
      })
      .select()
      .single()
      .throwOnError()
    return { companyId, ownerId: u.user!.id, email, clientId: client!.id, propertyId: property!.id }
  }

  async function project(s: Tenant, title: string, status: Tables<'project'>['status']) {
    const { data } = await admin
      .from('project')
      .insert({
        company_id: s.companyId,
        property_id: s.propertyId,
        title: `${TAG} ${title}`,
        status,
      })
      .select()
      .single()
      .throwOnError()
    return data!
  }

  /** An estimate issued through issue_estimate(); approved after if asked. */
  async function issuedEstimate(s: Tenant, projectId: string, approve: boolean) {
    const { data: est } = await admin
      .from('estimate')
      .insert({
        company_id: s.companyId,
        project_id: projectId,
        version: 1,
        created_by: s.ownerId,
        deposit_mode: 'percent',
        deposit_value: 25,
      })
      .select()
      .single()
      .throwOnError()
    await admin
      .from('estimate_line')
      .insert({
        estimate_id: est!.id,
        company_id: s.companyId,
        sort_order: 0,
        kind: 'labor',
        description: 'Install siding',
        quantity: 10,
        unit: 'hour',
        unit_price_cents: 10_000,
        taxable: false,
      })
      .throwOnError()
    const { data: rows } = await admin.from('estimate_line').select('*').eq('estimate_id', est!.id)
    const fresh = (await admin.from('estimate').select('*').eq('id', est!.id).single()).data!
    const snap = snapshot(rows!.map(rowToDraft), termsOf(fresh))
    const issue = await admin.rpc('issue_estimate', {
      p_estimate_id: est!.id,
      p_company_id: s.companyId,
      p_detail_level: 'itemized',
      p_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      p_totals: asJson(snap.totalsJson),
      p_profit: asJson(snap.profitJson),
    })
    expect(issue.error, issue.error?.message).toBeNull()
    if (approve)
      await admin.from('estimate').update({ status: 'approved' }).eq('id', est!.id).throwOnError()
    return est!.id
  }

  async function phase(
    s: Tenant,
    projectId: string,
    name: string,
    extra: Partial<Tables<'phase'>> = {},
  ) {
    const { data } = await admin
      .from('phase')
      .insert({
        company_id: s.companyId,
        project_id: projectId,
        name,
        created_by: s.ownerId,
        ...extra,
      })
      .select()
      .single()
      .throwOnError()
    return data!
  }

  async function signedIn(s: Tenant) {
    const c = createClient<Database>(SUPABASE_URL!, ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error } = await c.auth.signInWithPassword({ email: s.email, password: PASSWORD })
    expect(error, error?.message).toBeNull()
    return c
  }

  beforeAll(async () => {
    t.A = await seedTenant('A')
    t.B = await seedTenant('B')
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (label: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const docPaths: string[] = []
    for (const s of Object.values(t).filter(Boolean) as Tenant[]) {
      const { data: invs } = await admin
        .from('invoice')
        .select('id, kind')
        .eq('company_id', s.companyId)
      for (const i of [...(invs ?? [])].sort(
        (x, y) => (x.kind === 'credit_note' ? -1 : 0) - (y.kind === 'credit_note' ? -1 : 0),
      ))
        fail('purge_invoice', await admin.rpc('purge_invoice', { p_id: i.id }))
      const { data: cos } = await admin
        .from('change_order')
        .select('id')
        .eq('company_id', s.companyId)
      for (const c of cos ?? [])
        fail('purge_change_order', await admin.rpc('purge_change_order', { p_id: c.id }))
      const { data: docs } = await admin
        .from('document')
        .select('id, storage_path')
        .eq('company_id', s.companyId)
      for (const d of docs ?? []) {
        docPaths.push(d.storage_path)
        fail('purge_signatures', await admin.rpc('purge_signatures', { p_document_id: d.id }))
      }
      fail('audit', await admin.rpc('purge_company_audit', { p_company_id: s.companyId }))
      const { data: links } = await admin
        .from('share_link')
        .select('id')
        .eq('company_id', s.companyId)
      for (const l of links ?? [])
        fail('link', await admin.rpc('purge_share_link', { p_share_link_id: l.id }))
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
        'retire estimates',
        await admin
          .from('estimate')
          .update({ deleted_at: new Date().toISOString() })
          .eq('company_id', s.companyId),
      )
      fail(
        'estimate_line',
        await admin.from('estimate_line').delete().eq('company_id', s.companyId),
      )
      fail('estimate', await admin.from('estimate').delete().eq('company_id', s.companyId))
      for (const d of docs ?? [])
        fail('purge_document', await admin.rpc('purge_document', { p_document_id: d.id }))
      for (const table of [
        'document_counter',
        'project',
        'property',
        'client',
        'app_user',
      ] as const)
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
    }
    if (docPaths.length) fail('storage', await admin.storage.from('documents').remove(docPaths))
    for (const id of userIds) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of Object.values(t).filter(Boolean) as Tenant[]) {
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[pipeline-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  // ───────────────────────────────────────────────────────────────────────────
  describe('the transition map: TypeScript and SQL agree on every pair', () => {
    const NONE: TransitionFacts = {
      hasApprovedEstimate: false,
      hasScheduledPhase: false,
      hasOpenPhase: false,
      hasRunningTimer: false,
      hasUnsignedChangeOrder: false,
      openBalanceCents: 0,
    }
    const FACT_SETS: TransitionFacts[] = [
      NONE,
      { ...NONE, hasApprovedEstimate: true, hasScheduledPhase: true },
      {
        ...NONE,
        hasOpenPhase: true,
        hasRunningTimer: true,
        hasUnsignedChangeOrder: true,
        openBalanceCents: 1,
      },
      { ...NONE, hasOpenPhase: true },
      { ...NONE, hasUnsignedChangeOrder: true },
    ]
    const asSql = (f: TransitionFacts) => ({
      has_approved_estimate: f.hasApprovedEstimate,
      has_scheduled_phase: f.hasScheduledPhase,
      has_open_phase: f.hasOpenPhase,
      has_running_timer: f.hasRunningTimer,
      has_unsigned_change_order: f.hasUnsignedChangeOrder,
      open_balance_cents: f.openBalanceCents,
    })

    it(`${ALL_STATUSES.length ** 2 * FACT_SETS.length} combinations, no disagreement`, async () => {
      const cases = FACT_SETS.flatMap((facts) =>
        ALL_STATUSES.flatMap((from) => ALL_STATUSES.map((to) => ({ from, to, facts }))),
      )
      const disagreements: string[] = []
      for (let i = 0; i < cases.length; i += 40) {
        await Promise.all(
          cases.slice(i, i + 40).map(async ({ from, to, facts }) => {
            const { data, error } = await admin.rpc('project_status_allowed', {
              p_from: from,
              p_to: to,
              p_facts: asSql(facts),
            })
            expect(error, error?.message).toBeNull()
            const ts = canTransition(from, to, facts).ok
            const sql = data === null
            if (ts !== sql)
              disagreements.push(
                `${from}→${to} ${JSON.stringify(facts)}: ts=${ts} sql=${sql} (${data})`,
              )
          }),
        )
      }
      expect(disagreements).toEqual([])
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  describe('illegal transitions are impossible through the API and the database', () => {
    it('a signed-in user cannot insert a project straight into approved', async () => {
      const c = await signedIn(t.A!)
      const bad = await c.from('project').insert({
        company_id: t.A!.companyId,
        property_id: t.A!.propertyId,
        title: `${TAG} jump`,
        status: 'approved',
      })
      expect(bad.error).not.toBeNull()
      const ok = await c
        .from('project')
        .insert({
          company_id: t.A!.companyId,
          property_id: t.A!.propertyId,
          title: `${TAG} lead`,
          status: 'lead',
        })
        .select()
        .single()
      expect(ok.error, ok.error?.message).toBeNull()
    })

    it('a signed-in user cannot change status by a direct update, even a legal move', async () => {
      const p = await project(t.A!, 'direct', 'lead')
      const c = await signedIn(t.A!)
      const r = await c.from('project').update({ status: 'estimating' }).eq('id', p.id)
      expect(r.error?.code).toBe('42501')
      const { data } = await admin.from('project').select('status').eq('id', p.id).single()
      expect(data!.status).toBe('lead')
    })

    it('lead → approved is refused without an approved estimate, allowed with one, and audited', async () => {
      const p = await project(t.A!, 'approve', 'lead')
      const refused = await transitionProject(admin, {
        companyId: t.A!.companyId,
        projectId: p.id,
        to: 'approved',
        actorId: t.A!.ownerId,
      })
      expect(refused).toMatchObject({ ok: false, status: 409 })
      expect((refused as { error: string }).error).toMatch(/signed estimate/i)

      await issuedEstimate(t.A!, p.id, true)
      const ok = await transitionProject(admin, {
        companyId: t.A!.companyId,
        projectId: p.id,
        to: 'approved',
        actorId: t.A!.ownerId,
      })
      expect(ok.ok).toBe(true)
      const { data: ev } = await admin
        .from('audit_event')
        .select('action, detail, actor_user_id')
        .eq('company_id', t.A!.companyId)
        .eq('entity_id', p.id)
        .eq('action', 'project.status_changed')
      expect(ev).toHaveLength(1)
      expect(ev![0]!.detail).toMatchObject({ from: 'lead', to: 'approved' })
      expect(ev![0]!.actor_user_id).toBe(t.A!.ownerId)
    })

    it('in progress → complete waits for every phase; closed is final', async () => {
      const p = await project(t.A!, 'finish', 'approved')
      const ph = await phase(t.A!, p.id, 'Siding')
      const go = (to: Tables<'project'>['status']) =>
        transitionProject(admin, {
          companyId: t.A!.companyId,
          projectId: p.id,
          to,
          actorId: t.A!.ownerId,
        })

      expect((await go('in_progress')).ok).toBe(true)
      const early = await go('complete')
      expect(early).toMatchObject({ ok: false, status: 409 })
      expect((early as { error: string }).error).toMatch(/phase/i)

      await admin.from('phase').update({ status: 'complete' }).eq('id', ph.id).throwOnError()
      expect((await go('complete')).ok).toBe(true)
      expect((await go('closed')).ok).toBe(true)
      for (const to of ALL_STATUSES.filter((s) => s !== 'closed'))
        expect((await go(to)).ok, `closed → ${to}`).toBe(false)

      // The service role is held to the same map: a raw update is refused too.
      const raw = await admin.from('project').update({ status: 'lead' }).eq('id', p.id)
      expect(raw.error?.code).toBe('23514')
    })

    it("another company's project is not found", async () => {
      const p = await project(t.A!, 'foreign', 'lead')
      const r = await transitionProject(admin, {
        companyId: t.B!.companyId,
        projectId: p.id,
        to: 'estimating',
        actorId: t.B!.ownerId,
      })
      expect(r).toMatchObject({ ok: false, status: 404 })
      const { data } = await admin.from('project').select('status').eq('id', p.id).single()
      expect(data!.status).toBe('lead')
    })

    it('the board offers exactly the legal targets for each card', async () => {
      const cards = await loadPipeline(admin, t.A!.companyId)
      expect(cards.length).toBeGreaterThan(0)
      for (const card of cards) {
        const { data: facts } = await admin.rpc('project_transition_facts', {
          p_project_id: card.id,
        })
        const expected = ALL_STATUSES.filter(
          (to) =>
            to !== card.status &&
            canTransition(card.status, to, factsFromRow(facts as Record<string, unknown>)).ok,
        )
        expect([...card.targets].sort(), card.title).toEqual([...expected].sort())
      }
      expect(cards.some((c) => c.title.includes('foreign'))).toBe(true)
      const bCards = await loadPipeline(admin, t.B!.companyId)
      expect(bCards).toEqual([])
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  describe('the dashboard matches the rows underneath it', () => {
    // The dashboard is asked about a day 40 days out, so documents issued
    // "now" are 40 days old and invoices due on net terms are past due.
    const realToday = new Date().toISOString().slice(0, 10)
    const today = addDays(realToday, 40)
    const now = new Date(`${today}T12:00:00Z`)
    let jobId = ''
    let waitingEstimateId = ''
    let coId = ''
    let invoiceId = ''
    let todayPhaseId = ''
    let overPhaseId = ''

    beforeAll(async () => {
      const s = t.A!
      // A job under contract: signed estimate, phases, an issued deposit invoice,
      // and an unsigned change order while a timer runs.
      const job = await project(s, 'Dashboard job', 'approved')
      jobId = job.id
      await issuedEstimate(s, job.id, true)

      const todays = await phase(s, job.id, 'Water barrier')
      todayPhaseId = todays.id
      const sched = await schedulePhase(admin, {
        companyId: s.companyId,
        phaseId: todays.id,
        patch: {
          scheduledDate: addDays(today, -1),
          scheduledEndDate: addDays(today, 1),
          assigneeIds: [s.ownerId],
        },
        actorId: s.ownerId,
      })
      expect(sched.ok, JSON.stringify(sched)).toBe(true)
      await phase(s, job.id, 'Tomorrow only', { scheduled_date: addDays(today, 1) })
      await phase(s, job.id, 'Done today', { scheduled_date: today, status: 'complete' })

      const over = await phase(s, job.id, 'Demo', { estimated_hours: 1 })
      overPhaseId = over.id
      const onEst = await phase(s, job.id, 'Trim', { estimated_hours: 2 })
      const start = Date.now() - 6 * 3_600_000
      const iso = (ms: number) => new Date(ms).toISOString()
      await admin
        .from('time_entry')
        .insert([
          // Demo: 120 min against 60 → 60 over
          {
            company_id: s.companyId,
            project_id: job.id,
            phase_id: over.id,
            user_id: s.ownerId,
            started_at: iso(start),
            ended_at: iso(start + 120 * 60_000),
            source: 'manual',
          },
          // Trim: 120 min against 120 → on estimate
          {
            company_id: s.companyId,
            project_id: job.id,
            phase_id: onEst.id,
            user_id: s.ownerId,
            started_at: iso(start + 150 * 60_000),
            ended_at: iso(start + 270 * 60_000),
            source: 'manual',
          },
        ])
        .throwOnError()

      const inv = await createInvoiceDraft(admin, {
        companyId: s.companyId,
        projectId: job.id,
        actorId: s.ownerId,
        request: { kind: 'deposit' },
      })
      if (!inv.ok) throw new Error(inv.error)
      const issued = await issueInvoice(admin, {
        companyId: s.companyId,
        id: inv.invoice.id,
        actorId: s.ownerId,
      })
      if (!issued.ok) throw new Error(issued.error)
      invoiceId = issued.invoice.id

      const co = await createChangeOrder(admin, {
        companyId: s.companyId,
        projectId: job.id,
        actorId: s.ownerId,
        title: 'Rotten sheathing',
      })
      if (!co.ok) throw new Error(co.error)
      coId = co.changeOrder.id
      const saved = await saveChangeOrderDraft(admin, {
        companyId: s.companyId,
        id: coId,
        actorId: s.ownerId,
        fields: {},
        lines: [
          {
            description: 'Replace sheathing',
            quantity: 4,
            unit: 'ea',
            unit_price_cents: 9_000,
            taxable: false,
            kind: 'material' as const,
            catalog_item_id: null,
            unit_cost_cents: 0,
            group_label: null,
          },
        ],
      })
      if (!saved.ok) throw new Error(saved.error)
      const coIssued = await issueChangeOrder(admin, {
        companyId: s.companyId,
        id: coId,
        actorId: s.ownerId,
      })
      if (!coIssued.ok) throw new Error(coIssued.error)

      // A timer running on the job — work going on while the change order is unsigned.
      await admin
        .from('time_entry')
        .insert({
          company_id: s.companyId,
          project_id: job.id,
          phase_id: todays.id,
          user_id: s.ownerId,
          started_at: iso(Date.now() - 60_000),
          source: 'timer',
        })
        .throwOnError()

      // An estimate out for signature on a second job, never opened.
      const bid = await project(s, 'Bid out', 'estimating')
      waitingEstimateId = await issuedEstimate(s, bid.id, false)

      // Tenant B gets the same shape of mess, so A's dashboard could leak it.
      const bJob = await project(t.B!, 'B job', 'approved')
      await issuedEstimate(t.B!, bJob.id, false)
      await phase(t.B!, bJob.id, 'B phase', { scheduled_date: today })
    })

    it("what's on today: scheduled, unfinished phases covering today, with their people", async () => {
      const d = await loadDashboard(admin, { companyId: t.A!.companyId, today, now })
      expect(d.onToday.map((p) => p.id)).toEqual([todayPhaseId])
      expect(d.onToday[0]!.assignees.map((a) => a.id)).toEqual([t.A!.ownerId])
      expect(d.onTheClock).toHaveLength(1)
      expect(d.onTheClock[0]).toMatchObject({ projectId: jobId, phaseName: 'Water barrier' })
    })

    it('waiting on the client: the unsigned estimate and change order, with days elapsed', async () => {
      const d = await loadDashboard(admin, { companyId: t.A!.companyId, today, now })
      const byId = new Map(d.waiting.map((w) => [w.id, w]))
      expect([...byId.keys()].sort()).toEqual([waitingEstimateId, coId].sort())
      const { data: est } = await admin
        .from('estimate')
        .select('issued_at')
        .eq('id', waitingEstimateId)
        .single()
      const expectDays = Math.round(
        (Date.parse(`${today}T00:00:00Z`) -
          Date.parse(`${est!.issued_at!.slice(0, 10)}T00:00:00Z`)) /
          86_400_000,
      )
      expect(byId.get(waitingEstimateId)!.daysWaiting).toBe(expectDays)
      expect(byId.get(coId)!.href).toBe(`/change-orders/${coId}`)
    })

    it('who owes money: the aging total is the sum of open balances', async () => {
      const d = await loadDashboard(admin, { companyId: t.A!.companyId, today, now })
      const { data: invs } = await admin
        .from('invoice')
        .select('total_cents, amount_paid_cents, status, kind')
        .eq('company_id', t.A!.companyId)
        .in('status', ['issued', 'partially_paid'])
      const expected = (invs ?? []).reduce((s, i) => s + i.total_cents - i.amount_paid_cents, 0)
      expect(expected).toBeGreaterThan(0)
      expect(d.aging.totalCents).toBe(expected)
    })

    it('over hours: only the phase past its estimate, by the right amount', async () => {
      const d = await loadDashboard(admin, { companyId: t.A!.companyId, today, now })
      expect(
        d.overHours.map((o) => [o.phaseId, o.estimatedMinutes, o.actualMinutes, o.overMinutes]),
      ).toEqual([[overPhaseId, 60, 120, 60]])
    })

    it('nudges fire on exactly their conditions and link to the fix', async () => {
      const d = await loadDashboard(admin, { companyId: t.A!.companyId, today, now })
      const keys = d.nudges.map((n) => n.key).sort()
      expect(keys).toEqual(
        [
          `change_order_unsigned_work:${coId}`,
          `estimate_unviewed:${waitingEstimateId}`,
          `invoice_past_due:${invoiceId}`,
        ].sort(),
      )
      expect(d.nudges.find((n) => n.kind === 'invoice_past_due')!.href).toBe(
        `/invoices/${invoiceId}`,
      )

      // Ask about the real today instead: the estimate is fresh and the invoice
      // is not yet due, so only the change order (work is going on now) remains.
      const fresh = await loadDashboard(admin, {
        companyId: t.A!.companyId,
        today: realToday,
        now: new Date(),
      })
      expect(fresh.nudges.map((n) => n.kind)).toEqual(['change_order_unsigned_work'])

      // Stop the timer and backdate nothing: the work happened after issue, so it still fires.
      // Delete the entry instead and the nudge goes away.
      await admin
        .from('time_entry')
        .update({ deleted_at: new Date().toISOString(), deleted_by: t.A!.ownerId })
        .eq('company_id', t.A!.companyId)
        .is('ended_at', null)
        .throwOnError()
      const quiet = await loadDashboard(admin, {
        companyId: t.A!.companyId,
        today: realToday,
        now: new Date(),
      })
      expect(quiet.nudges).toEqual([])
    })

    it("tenant B's dashboard shows none of A's rows", async () => {
      const d = await loadDashboard(admin, { companyId: t.B!.companyId, today, now })
      expect(d.onToday.map((p) => p.name)).toEqual(['B phase'])
      expect(d.waiting).toHaveLength(1)
      expect(d.aging.totalCents).toBe(0)
      expect(d.overHours).toEqual([])
      expect(d.nudges.map((n) => n.kind)).toEqual(['estimate_unviewed'])
    })

    it('search finds clients, properties, projects and documents — in this company only', async () => {
      const hitsA = await search(admin, { companyId: t.A!.companyId, term: 'Zephyrine' })
      expect(hitsA.some((h) => h.kind === 'client')).toBe(true)
      expect(hitsA.every((h) => !h.label.includes(' B '))).toBe(true)
      const byJob = await search(admin, { companyId: t.A!.companyId, term: 'Dashboard job' })
      expect(byJob.map((h) => h.href)).toContain(`/projects/${jobId}`)
      const byAddr = await search(admin, { companyId: t.A!.companyId, term: `${TAG} Pipeline` })
      expect(byAddr.some((h) => h.kind === 'property')).toBe(true)
      const { data: inv } = await admin
        .from('invoice')
        .select('number_text')
        .eq('id', invoiceId)
        .single()
      const byNumber = await search(admin, { companyId: t.A!.companyId, term: inv!.number_text! })
      expect(byNumber.map((h) => h.href)).toContain(`/invoices/${invoiceId}`)
      const fromB = await search(admin, { companyId: t.B!.companyId, term: 'Dashboard job' })
      expect(fromB).toEqual([])
    })
  })
}
