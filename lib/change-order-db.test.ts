/**
 * C12 acceptance against the live project — change orders end to end.
 *
 * HOW TO RUN
 *   npm run test:change-orders
 *
 * Seeds BOTH tenants (CLAUDE.md). Tenant A gets an approved estimate and runs
 * the whole lifecycle: two signed change orders (one a credit) roll into the
 * contract total, a fast-captured draft trips the work gate, the acknowledgement
 * is recorded, and issued content refuses to change. Tenant B proves tenancy on
 * the server paths and that a project without an approved estimate cannot take a
 * change order.
 *
 * Teardown is in foreign-key order and THROWS on anything left behind:
 *   change orders → signatures → audit → share links → estimates → documents →
 *   counters/project/property/client → storage → user → company
 */

import { createHash, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { createShareLink } from './share-server'
import { acceptConsent, recordReview, signDocument, type SigningActor } from './signature-server'
import {
  CHANGE_ORDER_PHOTOS_BUCKET,
  acknowledgeWorkGate,
  closeChangeOrder,
  createChangeOrder,
  fastCaptureChangeOrder,
  issueChangeOrder,
  loadProjectContract,
  saveChangeOrderDraft,
  type ChangeOrderLinePayload,
} from './change-order-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ACCESS = { ip: '203.0.113.77', userAgent: 'vitest C12' }
const JPEG_DATA_URL = 'data:image/jpeg;base64,' + Buffer.alloc(2048, 7).toString('base64')

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[change-order-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `c12-${Date.now()}`
  interface Tenant {
    companyId: string
    projectId: string
    estimateId: string | null
    bareProjectId: string
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  let userId: string

  const line = (
    description: string,
    priceCents: number,
    quantity = 1,
    taxable = true,
  ): ChangeOrderLinePayload => ({
    kind: 'material',
    catalog_item_id: null,
    description,
    quantity,
    unit: 'ea',
    unit_price_cents: priceCents,
    unit_cost_cents: 0,
    taxable,
    group_label: null,
  })

  async function seed(label: 'A' | 'B', approvedEstimate: boolean): Promise<Tenant> {
    const { data: company } = await admin
      .from('company')
      .insert({ name: `${TAG}-${label}`, legal_name: `${TAG} ${label} LLC` })
      .select()
      .single()
    const companyId = company!.id
    const { data: client } = await admin
      .from('client')
      .insert({
        company_id: companyId,
        name: `${TAG} ${label} Owner`,
        emails: [`co-${label}@example.com`],
      })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: companyId,
        client_id: client!.id,
        address_line1: '9 Elm',
        city: 'Troy',
        state: 'NY',
        zip: '12180',
      })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({
        company_id: companyId,
        property_id: property!.id,
        title: `${TAG} ${label} job`,
        status: 'approved',
      })
      .select()
      .single()
    const { data: bare } = await admin
      .from('project')
      .insert({
        company_id: companyId,
        property_id: property!.id,
        title: `${TAG} ${label} no-estimate job`,
      })
      .select()
      .single()
    let estimateId: string | null = null
    if (approvedEstimate) {
      const { data: est, error } = await admin
        .from('estimate')
        .insert({
          company_id: companyId,
          project_id: project!.id,
          version: 1,
          status: 'approved',
          issued_at: new Date().toISOString(),
          tax_rate_bp: 875,
          subtotal_cents: 1_000_000,
          total_cents: 1_000_000,
        })
        .select()
        .single()
      expect(error, error?.message).toBeNull()
      estimateId = est!.id
    }
    return { companyId, projectId: project!.id, estimateId, bareProjectId: bare!.id }
  }

  async function signAsClient(companyId: string, documentId: string): Promise<Tables<'signature'>> {
    const { link } = await createShareLink(admin, { companyId, documentId })
    const actor: SigningActor = { kind: 'client', link }
    const consent = await acceptConsent(admin, { actor, documentId, access: ACCESS })
    if (!consent.ok) throw new Error(consent.error)
    const review = await recordReview(admin, {
      actor,
      documentId,
      access: ACCESS,
      review: {
        sessionId: consent.sessionId,
        scrolledToEnd: true,
        maxScrollPercent: 100,
        msOnDocument: 3000,
      },
    })
    if (!review.ok) throw new Error(review.error)
    const signed = await signDocument(admin, {
      actor,
      documentId,
      access: ACCESS,
      input: {
        sessionId: consent.sessionId,
        signerName: 'Casey Client',
        signerEmail: 'casey@example.com',
        method: 'typed',
        typedName: 'Casey Client',
      },
    })
    if (!signed.ok) throw new Error(signed.error)
    return signed.signature
  }

  beforeAll(async () => {
    t.A = await seed('A', true)
    t.B = await seed('B', true)
    const { data: user, error } = await admin.auth.admin.createUser({
      email: `${TAG}@example.com`,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: t.A.companyId, role: 'owner' },
    })
    expect(error, error?.message).toBeNull()
    userId = user.user!.id
  })

  afterAll(async () => {
    const failures: string[] = []
    const seeded = Object.values(t).filter(Boolean) as Tenant[]
    const fail = (label: string, r: { error: { message: string } | null; data?: unknown }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const documentPaths: string[] = []
    const signaturePaths: string[] = []
    const photoPaths: string[] = []

    for (const s of seeded) {
      const { data: cos } = await admin
        .from('change_order')
        .select('id, capture_photo_path')
        .eq('company_id', s.companyId)
      for (const c of cos ?? []) {
        if (c.capture_photo_path) photoPaths.push(c.capture_photo_path)
        fail(`purge_change_order ${c.id}`, await admin.rpc('purge_change_order', { p_id: c.id }))
      }
      const { data: docs } = await admin
        .from('document')
        .select('id, storage_path')
        .eq('company_id', s.companyId)
      const { data: sigs } = await admin
        .from('signature')
        .select('signature_image_path')
        .eq('company_id', s.companyId)
      for (const g of sigs ?? [])
        if (g.signature_image_path) signaturePaths.push(g.signature_image_path)
      for (const d of docs ?? []) {
        documentPaths.push(d.storage_path)
        fail('purge_signatures', await admin.rpc('purge_signatures', { p_document_id: d.id }))
      }
      fail(
        'purge_company_audit',
        await admin.rpc('purge_company_audit', { p_company_id: s.companyId }),
      )
      const { data: links } = await admin
        .from('share_link')
        .select('id')
        .eq('company_id', s.companyId)
      for (const l of links ?? [])
        fail('purge_share_link', await admin.rpc('purge_share_link', { p_share_link_id: l.id }))
      fail(
        'retire estimates',
        await admin
          .from('estimate')
          .update({ deleted_at: new Date().toISOString() })
          .eq('company_id', s.companyId),
      )
      fail('estimates', await admin.from('estimate').delete().eq('company_id', s.companyId))
      for (const d of docs ?? [])
        fail('purge_document', await admin.rpc('purge_document', { p_document_id: d.id }))
      for (const table of ['document_counter', 'project', 'property', 'client'] as const) {
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
      }
    }
    if (documentPaths.length)
      fail('storage documents', await admin.storage.from('documents').remove(documentPaths))
    if (signaturePaths.length)
      fail('storage signatures', await admin.storage.from('signatures').remove(signaturePaths))
    if (photoPaths.length)
      fail(
        'storage photos',
        await admin.storage.from(CHANGE_ORDER_PHOTOS_BUCKET).remove(photoPaths),
      )
    if (userId) {
      const { error } = await admin.auth.admin.deleteUser(userId)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of seeded)
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
    for (const s of seeded) {
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[change-order-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  const ids: Record<string, string> = {}

  describe('creation', () => {
    it('refuses a project with no approved estimate', async () => {
      const r = await createChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.bareProjectId,
        actorId: userId,
        title: 'Nope',
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatch(/approved estimate/i)
    })

    it("refuses another company's project", async () => {
      const r = await createChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.B!.projectId,
        actorId: userId,
        title: 'Cross-tenant',
      })
      expect(r.ok).toBe(false)
    })

    it('numbers change orders per project and inherits the estimate tax rate', async () => {
      const one = await createChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: userId,
        title: 'Add gable vent',
        reason: 'client_request',
      })
      const two = await createChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: userId,
        title: 'Skip trim upgrade',
        reason: 'material_substitution',
      })
      const b1 = await createChangeOrder(admin, {
        companyId: t.B!.companyId,
        projectId: t.B!.projectId,
        actorId: userId,
        title: 'B one',
      })
      if (!one.ok || !two.ok || !b1.ok) throw new Error('create failed')
      expect([one.changeOrder.number, two.changeOrder.number, b1.changeOrder.number]).toEqual([
        1, 2, 1,
      ])
      expect(one.changeOrder.tax_rate_bp).toBe(875)
      expect(one.changeOrder.estimate_id).toBe(t.A!.estimateId)
      ids.co1 = one.changeOrder.id
      ids.co2 = two.changeOrder.id
    })
  })

  describe('lifecycle and contract rollup', () => {
    it('saves a draft with server-recomputed totals, including a credit line', async () => {
      const r = await saveChangeOrderDraft(admin, {
        companyId: t.A!.companyId,
        id: ids.co1!,
        actorId: userId,
        fields: { schedule_impact_days: 1, description: 'Client asked for a vent.' },
        lines: [
          line('Gable vent', 20_000, 1),
          line('Labor', 5_000, 2, false),
          line('Return unused flashing', -2_000, 1),
        ],
      })
      if (!r.ok) throw new Error(r.error)
      // 20000 + 10000 - 2000 = 28000; taxable 18000 × 8.75% = 1575
      expect(r.changeOrder.subtotal_cents).toBe(28_000)
      expect(r.changeOrder.tax_cents).toBe(1_575)
      expect(r.changeOrder.total_cents).toBe(29_575)
      const { count } = await admin
        .from('change_order_line')
        .select('id', { count: 'exact', head: true })
        .eq('change_order_id', ids.co1!)
      expect(count).toBe(3)
    })

    it('issues with frozen contract context and a CO document', async () => {
      const r = await issueChangeOrder(admin, {
        companyId: t.A!.companyId,
        id: ids.co1!,
        actorId: userId,
      })
      if (!r.ok) throw new Error(r.error)
      expect(r.changeOrder.status).toBe('issued')
      expect(r.changeOrder.original_contract_cents).toBe(1_000_000)
      expect(r.changeOrder.prior_changes_cents).toBe(0)
      expect(r.changeOrder.new_contract_cents).toBe(1_029_575)
      expect(r.documentError).toBeNull()
      expect(r.document?.kind).toBe('change_order')
      expect(r.document?.number_text).toMatch(/^CO-\d{4,}$/)
      const { data: co } = await admin
        .from('change_order')
        .select('pdf_document_id')
        .eq('id', ids.co1!)
        .single()
      expect(co!.pdf_document_id).toBe(r.document!.id)
      ids.doc1 = r.document!.id
    })

    it('freezes issued content and lines, even for the service role', async () => {
      const upd = await admin.from('change_order').update({ total_cents: 1 }).eq('id', ids.co1!)
      expect(upd.error?.message).toMatch(/immutable/i)
      const del = await admin.from('change_order').delete().eq('id', ids.co1!)
      expect(del.error?.message).toMatch(/cannot be deleted/i)
      const lineUpd = await admin
        .from('change_order_line')
        .update({ unit_price_cents: 1 })
        .eq('change_order_id', ids.co1!)
      expect(lineUpd.error?.message).toMatch(/frozen/i)
      const save = await saveChangeOrderDraft(admin, {
        companyId: t.A!.companyId,
        id: ids.co1!,
        actorId: userId,
        fields: {},
        lines: [line('x', 1)],
      })
      expect(save.ok).toBe(false)
    })

    it('cannot be marked approved without a signature', async () => {
      const r = await admin.from('change_order').update({ status: 'approved' }).eq('id', ids.co1!)
      expect(r.error).not.toBeNull()
    })

    it('an issued but unsigned change order is NOT in the contract total', async () => {
      const c = await loadProjectContract(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
      })
      expect(c.picture!.contractCents).toBe(1_000_000)
      expect(c.picture!.pendingCents).toBe(29_575)
      expect(c.unsigned.map((u) => u.id)).toContain(ids.co1)
    })

    it('becomes approved when the client signs, and rolls into the contract', async () => {
      const sig = await signAsClient(t.A!.companyId, ids.doc1!)
      const { data: co } = await admin
        .from('change_order')
        .select('status, client_signature_id')
        .eq('id', ids.co1!)
        .single()
      expect(co!.status).toBe('approved')
      expect(co!.client_signature_id).toBe(sig.id)
      const c = await loadProjectContract(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
      })
      expect(c.picture!.contractCents).toBe(1_029_575)
    })

    it('a credit change order freezes the prior approved total and, once signed, reduces the contract', async () => {
      const saved = await saveChangeOrderDraft(admin, {
        companyId: t.A!.companyId,
        id: ids.co2!,
        actorId: userId,
        fields: {},
        lines: [line('Credit: standard trim instead of upgrade', -8_000, 5)],
      })
      if (!saved.ok) throw new Error(saved.error)
      // -40000, taxable, 8.75% → -3500
      expect(saved.changeOrder.total_cents).toBe(-43_500)

      const issued = await issueChangeOrder(admin, {
        companyId: t.A!.companyId,
        id: ids.co2!,
        actorId: userId,
      })
      if (!issued.ok) throw new Error(issued.error)
      expect(issued.changeOrder.prior_changes_cents).toBe(29_575)
      expect(issued.changeOrder.new_contract_cents).toBe(1_000_000 + 29_575 - 43_500)

      await signAsClient(t.A!.companyId, issued.document!.id)
      const c = await loadProjectContract(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
      })
      expect(c.picture!.approvedChangesCents).toBe(29_575 - 43_500)
      expect(c.picture!.contractCents).toBe(986_075)
      // (29575 - 43500) / 1000000 = -1.3925% → -139 bp
      expect(c.picture!.approvedDriftBp).toBe(-139)
    })

    it('audit-logs the lifecycle', async () => {
      const { data } = await admin
        .from('audit_event')
        .select('action')
        .eq('company_id', t.A!.companyId)
        .eq('entity_id', ids.co1!)
      const actions = (data ?? []).map((e) => e.action)
      for (const a of ['change_order.created', 'change_order.issued', 'change_order.approved'])
        expect(actions).toContain(a)
    })
  })

  describe('fast capture and the work gate', () => {
    it('creates a one-line draft with a stored photo in a single call', async () => {
      const started = Date.now()
      const r = await fastCaptureChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: userId,
        description: 'Rotted sheathing behind kitchen window',
        amountCents: 65_000,
        photoDataUrl: JPEG_DATA_URL,
      })
      if (!r.ok) throw new Error(r.error)
      const elapsed = Date.now() - started
      expect(elapsed).toBeLessThan(30_000)
      expect(r.changeOrder.status).toBe('draft')
      expect(r.changeOrder.captured_via).toBe('fast_capture')
      expect(r.changeOrder.number).toBe(3)
      expect(r.changeOrder.total_cents).toBe(65_000)
      const { data: file } = await admin.storage
        .from(CHANGE_ORDER_PHOTOS_BUCKET)
        .download(r.changeOrder.capture_photo_path!)
      const bytes = new Uint8Array(await file!.arrayBuffer())
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(
        createHash('sha256').update(Buffer.alloc(2048, 7)).digest('hex'),
      )
      ids.co3 = r.changeOrder.id
    })

    it('lists the draft as unsigned and records an acknowledgement as evidence', async () => {
      const ack = await acknowledgeWorkGate(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: userId,
        actorEmail: 'owner@example.com',
        context: 'field_capture',
        ip: ACCESS.ip,
        userAgent: ACCESS.userAgent,
      })
      if (!ack.ok) throw new Error(ack.error)
      expect(ack.acknowledged).toBe(1)
      const { data: event } = await admin
        .from('audit_event')
        .select('*')
        .eq('id', ack.eventId!)
        .single()
      expect(event!.action).toBe('work_gate.acknowledged')
      expect(event!.actor_user_id).toBe(userId)
      expect(String(event!.ip)).toBe(ACCESS.ip)
      const detail = event!.detail as {
        context: string
        change_orders: Array<{ id: string; number: number }>
      }
      expect(detail.context).toBe('field_capture')
      expect(detail.change_orders.map((c) => c.id)).toEqual([ids.co3])
    })

    it('voiding clears the gate, and an acknowledgement with nothing unsigned records nothing', async () => {
      const v = await closeChangeOrder(admin, {
        companyId: t.A!.companyId,
        id: ids.co3!,
        actorId: userId,
        status: 'void',
        reason: 'Covered under warranty',
      })
      if (!v.ok) throw new Error(v.error)
      expect(v.changeOrder.status).toBe('void')
      const c = await loadProjectContract(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
      })
      expect(c.unsigned).toHaveLength(0)
      const ack = await acknowledgeWorkGate(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: userId,
        actorEmail: 'owner@example.com',
        context: 'project_view',
        ip: null,
        userAgent: null,
      })
      expect(ack.ok && ack.acknowledged).toBe(0)
    })

    it('an approved change order cannot be voided', async () => {
      const r = await closeChangeOrder(admin, {
        companyId: t.A!.companyId,
        id: ids.co1!,
        actorId: userId,
        status: 'void',
        reason: 'x',
      })
      expect(r.ok).toBe(false)
    })
  })
}
