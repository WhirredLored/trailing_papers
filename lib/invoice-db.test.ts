/**
 * C13 acceptance against the live project — invoicing.
 *
 * HOW TO RUN
 *   npm run test:invoices
 *
 * The acceptance case, literally: deposit + progress + final across a project
 * with TWO approved change orders (one a credit) sums exactly to the contract
 * total; over-billing is refused by the DATABASE (direct RPC, no app code in the
 * way); aging buckets compute correctly. Both tenants are seeded; teardown runs
 * in foreign-key order and throws on anything left behind.
 */

import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database, Json } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { asJson, rowToDraft, snapshot, termsOf } from './estimate-server'
import { createShareLink } from './share-server'
import { acceptConsent, recordReview, signDocument, type SigningActor } from './signature-server'
import { createChangeOrder, issueChangeOrder, saveChangeOrderDraft } from './change-order-server'
import {
  closeInvoice,
  companyAging,
  createInvoiceDraft,
  issueInvoice,
  loadBillingContext,
  sendInvoiceReminder,
} from './invoice-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ACCESS = { ip: '203.0.113.88', userAgent: 'vitest C13' }

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[invoice-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 120_000 })

  const TAG = `c13-${Date.now()}`
  const t: {
    A?: { companyId: string; projectId: string; estimateId: string }
    B?: { companyId: string; projectId: string }
  } = {}
  let userId: string
  const issued: Tables<'invoice'>[] = []

  async function sign(companyId: string, documentId: string) {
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
        msOnDocument: 2000,
      },
    })
    if (!review.ok) throw new Error(review.error)
    const s = await signDocument(admin, {
      actor,
      documentId,
      access: ACCESS,
      input: {
        sessionId: consent.sessionId,
        signerName: 'Pat Payer',
        signerEmail: 'pat@example.com',
        method: 'typed',
        typedName: 'Pat Payer',
      },
    })
    if (!s.ok) throw new Error(s.error)
  }

  async function seedCompany(label: string, extra: Record<string, unknown> = {}) {
    const { data: company } = await admin
      .from('company')
      .insert({
        name: `${TAG}-${label}`,
        legal_name: `${TAG} ${label} LLC`,
        payment_terms_days: 15,
        ...extra,
      })
      .select()
      .single()
    const { data: client } = await admin
      .from('client')
      .insert({
        company_id: company!.id,
        name: `${TAG} ${label} Client`,
        emails: [`inv-${label}@example.com`],
      })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: company!.id,
        client_id: client!.id,
        address_line1: '1 Oak',
        city: 'Troy',
        state: 'NY',
        zip: '12180',
      })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({
        company_id: company!.id,
        property_id: property!.id,
        title: `${TAG} ${label} job`,
        status: 'approved',
      })
      .select()
      .single()
    return { companyId: company!.id as string, projectId: project!.id as string }
  }

  beforeAll(async () => {
    const a = await seedCompany('A', { deposit_pct: 30 })
    const b = await seedCompany('B')
    const { data: user } = await admin.auth.admin.createUser({
      email: `${TAG}@example.com`,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: a.companyId, role: 'owner' },
    })
    userId = user.user!.id

    // A real estimate: draft → lines in two phase groups → issue_estimate → approved.
    const { data: est } = await admin
      .from('estimate')
      .insert({
        company_id: a.companyId,
        project_id: a.projectId,
        version: 1,
        tax_rate_bp: 875,
        deposit_mode: 'percent',
        deposit_value: 20,
        title: 'Rear re-side',
      })
      .select()
      .single()
    const lines = [
      {
        description: 'Tear off',
        group_label: 'Demo',
        quantity: 640,
        unit: 'sq_ft',
        unit_price_cents: 125,
        taxable: false,
        kind: 'labor',
      },
      {
        description: 'Vinyl siding',
        group_label: 'Siding',
        quantity: 7.04,
        unit: 'sq',
        unit_price_cents: 18_900,
        taxable: true,
        kind: 'material',
      },
      {
        description: 'J-channel',
        group_label: 'Siding',
        quantity: 180,
        unit: 'lin_ft',
        unit_price_cents: 145,
        taxable: true,
        kind: 'material',
      },
      {
        description: 'Install',
        group_label: 'Siding',
        quantity: 6.4,
        unit: 'sq',
        unit_price_cents: 26_500,
        taxable: false,
        kind: 'labor',
      },
    ] as const
    for (const [i, l] of lines.entries()) {
      const { error } = await admin
        .from('estimate_line')
        .insert({ ...l, sort_order: i, estimate_id: est!.id, company_id: a.companyId })
      expect(error, error?.message).toBeNull()
    }
    const { data: rows } = await admin
      .from('estimate_line')
      .select('*')
      .eq('estimate_id', est!.id)
      .order('sort_order')
    const fresh = (await admin.from('estimate').select('*').eq('id', est!.id).single()).data!
    const snap = snapshot(rows!.map(rowToDraft), termsOf(fresh))
    const issue = await admin.rpc('issue_estimate', {
      p_estimate_id: est!.id,
      p_company_id: a.companyId,
      p_detail_level: 'itemized',
      p_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      p_totals: asJson(snap.totalsJson),
      p_profit: asJson(snap.profitJson),
    })
    expect(issue.error, issue.error?.message).toBeNull()
    const approve = await admin.from('estimate').update({ status: 'approved' }).eq('id', est!.id)
    expect(approve.error, approve.error?.message).toBeNull()

    t.A = { ...a, estimateId: est!.id }
    t.B = b
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (label: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const paths: Record<string, string[]> = { documents: [], signatures: [] }
    for (const s of [t.A, t.B].filter(Boolean) as Array<{ companyId: string }>) {
      // Credit notes reference the invoice they credit, so they go first.
      const { data: invs } = await admin
        .from('invoice')
        .select('id, kind')
        .eq('company_id', s.companyId)
      for (const i of [...(invs ?? [])].sort(
        (x, y) => (x.kind === 'credit_note' ? -1 : 0) - (y.kind === 'credit_note' ? -1 : 0),
      )) {
        fail('purge_invoice', await admin.rpc('purge_invoice', { p_id: i.id }))
      }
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
      const { data: sigs } = await admin
        .from('signature')
        .select('signature_image_path')
        .eq('company_id', s.companyId)
      for (const g of sigs ?? [])
        if (g.signature_image_path) paths.signatures!.push(g.signature_image_path)
      for (const d of docs ?? []) {
        paths.documents!.push(d.storage_path)
        fail('purge_signatures', await admin.rpc('purge_signatures', { p_document_id: d.id }))
      }
      fail('audit', await admin.rpc('purge_company_audit', { p_company_id: s.companyId }))
      const { data: links } = await admin
        .from('share_link')
        .select('id')
        .eq('company_id', s.companyId)
      for (const l of links ?? [])
        fail('link', await admin.rpc('purge_share_link', { p_share_link_id: l.id }))
      fail(
        'retire',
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
      for (const table of ['document_counter', 'project', 'property', 'client'] as const) {
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
      }
    }
    for (const [bucket, list] of Object.entries(paths))
      if (list.length) fail(bucket, await admin.storage.from(bucket).remove(list))
    if (userId) {
      const { error } = await admin.auth.admin.deleteUser(userId)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of [t.A, t.B].filter(Boolean) as Array<{ companyId: string }>) {
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[invoice-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  const A = () => ({ companyId: t.A!.companyId, projectId: t.A!.projectId, actorId: userId })

  async function draftAndIssue(request: Parameters<typeof createInvoiceDraft>[1]['request']) {
    const d = await createInvoiceDraft(admin, { ...A(), request })
    if (!d.ok) throw new Error(d.error)
    const i = await issueInvoice(admin, {
      companyId: t.A!.companyId,
      id: d.invoice.id,
      actorId: userId,
    })
    if (!i.ok) throw new Error(i.error)
    expect(i.documentError).toBeNull()
    issued.push(i.invoice)
    return i.invoice
  }

  describe('the contract', () => {
    it('two approved change orders — one a credit — join the contract', async () => {
      for (const [title, lines] of [
        [
          'Add gable vent',
          [
            {
              description: 'Vent',
              quantity: 1,
              unit: 'ea',
              unit_price_cents: 33_333,
              taxable: true,
            },
          ],
        ],
        [
          'Skip trim upgrade',
          [
            {
              description: 'Credit trim',
              quantity: 3,
              unit: 'ea',
              unit_price_cents: -7_777,
              taxable: true,
            },
          ],
        ],
      ] as const) {
        const c = await createChangeOrder(admin, { ...A(), title })
        if (!c.ok) throw new Error(c.error)
        const s = await saveChangeOrderDraft(admin, {
          companyId: t.A!.companyId,
          id: c.changeOrder.id,
          actorId: userId,
          fields: {},
          lines: lines.map((l) => ({
            ...l,
            kind: 'material' as const,
            catalog_item_id: null,
            unit_cost_cents: 0,
            group_label: null,
          })),
        })
        if (!s.ok) throw new Error(s.error)
        const i = await issueChangeOrder(admin, {
          companyId: t.A!.companyId,
          id: c.changeOrder.id,
          actorId: userId,
        })
        if (!i.ok) throw new Error(i.error)
        await sign(t.A!.companyId, i.document!.id)
      }
      const ctx = await loadBillingContext(admin, t.A!)
      const { data: est } = await admin
        .from('estimate')
        .select('total_cents')
        .eq('id', t.A!.estimateId)
        .single()
      const { data: cos } = await admin
        .from('change_order')
        .select('total_cents')
        .eq('project_id', t.A!.projectId)
        .eq('status', 'approved')
      expect(cos).toHaveLength(2)
      expect(ctx!.basis!.contractTotalCents).toBe(
        est!.total_cents + cos!.reduce((s, c) => s + c.total_cents, 0),
      )
      // groups: Demo, Siding, CO #1, CO #2 — and they add up to the contract exactly
      expect(ctx!.groups.map((g) => g.label.split(' —')[0])).toEqual([
        'Demo',
        'Siding',
        'Change Order #1',
        'Change Order #2',
      ])
      expect(ctx!.groups.reduce((s, g) => s + g.valueCents, 0)).toBe(ctx!.basis!.contractTotalCents)
    })
  })

  describe('deposit + progress + final = contract total', () => {
    it('bills the deposit agreed on the signed estimate', async () => {
      const ctx = await loadBillingContext(admin, t.A!)
      const { data: est } = await admin
        .from('estimate')
        .select('deposit_due_cents')
        .eq('id', t.A!.estimateId)
        .single()
      expect(ctx!.suggestedDepositCents).toBe(est!.deposit_due_cents)
      const inv = await draftAndIssue({ kind: 'deposit' })
      expect(inv.total_cents).toBe(est!.deposit_due_cents)
      expect(inv.number_text).toMatch(/^INV-\d{4,}$/)
      expect(inv.billed_before_cents).toBe(0)
      const again = await createInvoiceDraft(admin, { ...A(), request: { kind: 'deposit' } })
      expect(again.ok).toBe(false)
    })

    it('progress by percent applies the deposit proportionally', async () => {
      const ctx = await loadBillingContext(admin, t.A!)
      const percents = Object.fromEntries(ctx!.groups.map((g) => [g.key, 40]))
      const inv = await draftAndIssue({ kind: 'progress', mode: 'percent', percents })
      const { data: lines } = await admin
        .from('invoice_line')
        .select('source_key, amount_cents')
        .eq('invoice_id', inv.id)
      expect(lines!.some((l) => l.source_key === 'deposit_applied' && l.amount_cents < 0)).toBe(
        true,
      )
    })

    it('a credit note reduces what has been billed and is numbered as a credit note', async () => {
      const progress = issued.find((i) => i.kind === 'progress')!
      const cn = await draftAndIssue({
        kind: 'credit_note',
        invoiceId: progress.id,
        amount_cents: 1_234,
        reason: 'Disputed haul-away fee',
      })
      expect(cn.number_text).toMatch(/^CN-\d{4,}$/)
      expect(cn.total_cents).toBe(-1_234)
      const { data: target } = await admin
        .from('invoice')
        .select('credited_cents, balance_cents, total_cents')
        .eq('id', progress.id)
        .single()
      expect(target!.credited_cents).toBe(1_234)
      expect(target!.balance_cents).toBe(target!.total_cents - 1_234)
    })

    it('over-billing is refused by the DATABASE, not just the app', async () => {
      const { data: draft, error } = await admin.rpc('create_invoice_draft', {
        p_company_id: t.A!.companyId,
        p_project_id: t.A!.projectId,
        p_actor: userId,
        p_kind: 'progress',
        p_estimate_id: t.A!.estimateId,
        p_credits_invoice_id: null as unknown as string,
        p_title: 'Greedy',
        p_terms: null as unknown as string,
        p_notes: null as unknown as string,
        p_lines: [
          {
            description: 'Everything twice',
            source_key: 'x',
            amount_cents: 99_999_999,
            tax_portion_cents: 0,
          },
        ] as unknown as Json,
      })
      expect(error).toBeNull()
      const r = await admin.rpc('issue_invoice', {
        p_company_id: t.A!.companyId,
        p_id: (draft as unknown as Tables<'invoice'>).id,
        p_actor: userId,
        p_issue_date: '2026-11-28',
        p_due_date: '2026-12-13',
      })
      expect(r.error?.code).toBe('23514')
      expect(r.error?.message).toMatch(/Over-billing refused/)
      await admin
        .from('invoice')
        .delete()
        .eq('id', (draft as unknown as Tables<'invoice'>).id)
    })

    it('progress to 100% on every group, then the final, lands on the contract to the cent', async () => {
      let ctx = await loadBillingContext(admin, t.A!)
      const percents = Object.fromEntries(ctx!.groups.map((g) => [g.key, 100]))
      await draftAndIssue({ kind: 'progress', mode: 'percent', percents })

      ctx = await loadBillingContext(admin, t.A!)
      const final = await draftAndIssue({ kind: 'final' })
      expect(final.kind).toBe('final')

      const { data: all } = await admin
        .from('invoice')
        .select('kind, status, total_cents, credited_cents, tax_portion_cents')
        .eq('project_id', t.A!.projectId)
      const contractInvoices = all!.filter(
        (i) => ['deposit', 'progress', 'final'].includes(i.kind) && i.status !== 'void',
      )
      const net = contractInvoices.reduce((s, i) => s + i.total_cents - i.credited_cents, 0)
      expect(net).toBe(ctx!.basis!.contractTotalCents)

      // ...and the tax portions, credit note included, sum to the contract tax.
      const tax = all!
        .filter((i) => i.status !== 'void')
        .reduce((s, i) => s + i.tax_portion_cents, 0)
      expect(tax).toBe(ctx!.basis!.contractTaxCents)

      const after = await createInvoiceDraft(admin, { ...A(), request: { kind: 'final' } })
      expect(after.ok).toBe(false)
    })

    it('a final invoice that does not close the contract exactly is refused by the database', async () => {
      const { data: draft } = await admin.rpc('create_invoice_draft', {
        p_company_id: t.A!.companyId,
        p_project_id: t.A!.projectId,
        p_actor: userId,
        p_kind: 'final',
        p_estimate_id: t.A!.estimateId,
        p_credits_invoice_id: null as unknown as string,
        p_title: 'Second final',
        p_terms: null as unknown as string,
        p_notes: null as unknown as string,
        p_lines: [
          {
            description: 'One more cent',
            source_key: 'final',
            amount_cents: 1,
            tax_portion_cents: 0,
          },
        ] as unknown as Json,
      })
      const r = await admin.rpc('issue_invoice', {
        p_company_id: t.A!.companyId,
        p_id: (draft as unknown as Tables<'invoice'>).id,
        p_actor: userId,
        p_issue_date: '2026-11-28',
        p_due_date: '2026-12-13',
      })
      expect(r.error).not.toBeNull()
      await admin
        .from('invoice')
        .delete()
        .eq('id', (draft as unknown as Tables<'invoice'>).id)
    })
  })

  describe('immutability, void, numbering', () => {
    it('issued invoices refuse edits and deletes, even for the service role', async () => {
      const inv = issued[0]!
      expect(
        (await admin.from('invoice').update({ total_cents: 1 }).eq('id', inv.id)).error?.message,
      ).toMatch(/immutable/i)
      expect((await admin.from('invoice').delete().eq('id', inv.id)).error?.message).toMatch(
        /cannot be deleted/i,
      )
      expect(
        (await admin.from('invoice_line').update({ amount_cents: 1 }).eq('invoice_id', inv.id))
          .error?.message,
      ).toMatch(/frozen/i)
    })

    it('voids with a reason, keeps the record, and never reuses the number', async () => {
      const s = await draftAndIssue({
        kind: 'standalone',
        title: 'Service call',
        lines: [{ description: 'Gutter clean', amount_cents: 15_000 }],
      })
      expect(s.contract_total_cents).toBeNull()
      const noReason = await closeInvoice(admin, {
        companyId: t.A!.companyId,
        id: s.id,
        actorId: userId,
        status: 'void',
        reason: ' ',
      })
      expect(noReason.ok).toBe(false)
      const v = await closeInvoice(admin, {
        companyId: t.A!.companyId,
        id: s.id,
        actorId: userId,
        status: 'void',
        reason: 'Billed in error',
      })
      if (!v.ok) throw new Error(v.error)
      expect(v.invoice.status).toBe('void')
      expect(v.invoice.number_text).toBe(s.number_text)
      const next = await draftAndIssue({
        kind: 'standalone',
        title: 'Service call',
        lines: [{ description: 'Gutter clean', amount_cents: 15_000 }],
      })
      expect(next.number!).toBeGreaterThan(s.number!)
    })

    it('a credited invoice cannot be voided — it needs a credit note, not a disappearance', async () => {
      const progress = issued.find((i) => i.kind === 'progress')!
      const r = await closeInvoice(admin, {
        companyId: t.A!.companyId,
        id: progress.id,
        actorId: userId,
        status: 'void',
        reason: 'x',
      })
      expect(r.ok).toBe(false)
    })
  })

  describe('aging and reminders', () => {
    it('buckets open balances by days past due', async () => {
      // Every invoice above was issued today with Net 15; age them by moving "today".
      const now = await companyAging(admin, { companyId: t.A!.companyId, today: '2026-11-28' })
      const open = now.company.totalCents
      expect(open).toBeGreaterThan(0)
      expect(now.company.buckets.current).toBe(open)

      const inv = issued.find((i) => i.kind === 'deposit')!
      const due = inv.due_date!
      const plus = (days: number) => {
        const d = new Date(`${due}T00:00:00Z`)
        d.setUTCDate(d.getUTCDate() + days)
        return d.toISOString().slice(0, 10)
      }
      expect(
        (await companyAging(admin, { companyId: t.A!.companyId, today: plus(1) })).company.buckets[
          '1-30'
        ],
      ).toBe(open)
      expect(
        (await companyAging(admin, { companyId: t.A!.companyId, today: plus(31) })).company.buckets[
          '31-60'
        ],
      ).toBe(open)
      expect(
        (await companyAging(admin, { companyId: t.A!.companyId, today: plus(61) })).company.buckets[
          '60+'
        ],
      ).toBe(open)
      // Company B has nothing outstanding and sees none of A's.
      expect((await companyAging(admin, { companyId: t.B!.companyId })).company.totalCents).toBe(0)
    })

    it('records reminder history, whether or not email is configured', async () => {
      const inv = issued.find((i) => i.kind === 'final')!
      const emailed = await sendInvoiceReminder(admin, {
        companyId: t.A!.companyId,
        id: inv.id,
        actorId: userId,
        channel: 'email',
      })
      if (!emailed.ok) throw new Error(emailed.error)
      expect(['sent', 'not_configured', 'failed']).toContain(emailed.reminder.outcome)
      const logged = await sendInvoiceReminder(admin, {
        companyId: t.A!.companyId,
        id: inv.id,
        actorId: userId,
        channel: 'logged',
        message: 'Called, left voicemail',
      })
      if (!logged.ok) throw new Error(logged.error)
      const { data: history } = await admin
        .from('invoice_reminder')
        .select('channel, outcome')
        .eq('invoice_id', inv.id)
      expect(history).toHaveLength(2)
      expect(
        (await admin.from('invoice_reminder').delete().eq('invoice_id', inv.id)).error?.message,
      ).toMatch(/evidence/i)
      const { data: after } = await admin
        .from('invoice')
        .select('last_reminded_at')
        .eq('id', inv.id)
        .single()
      expect(after!.last_reminded_at).not.toBeNull()
    })
  })
}
