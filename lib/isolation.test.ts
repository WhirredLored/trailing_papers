/**
 * Cross-tenant RLS isolation tests — C02
 *
 * Seeds two separate companies (A and B), each with one user whose JWT carries
 * app_metadata with their company_id. Then asserts that each user can only read
 * their own company's rows and is denied access to the other company's data.
 *
 * HOW TO RUN
 * ----------
 * These tests talk to the real Supabase project and require valid credentials
 * in .env.local. Run with:
 *   npm run test:isolation
 * (defined in package.json as `vitest run lib/isolation.test.ts`)
 *
 * PATTERN
 * -------
 * This file is the template every future table's isolation tests follow.
 * For each new table:
 *   1. Insert rows via service-role client (bypasses RLS, so setup always works).
 *   2. Create scoped clients with signInWithPassword (real JWT with app_metadata).
 *   3. Query the new table with each scoped client.
 *   4. Assert A's client sees only A's rows; B's client sees nothing of A's (and vice versa).
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// ─── env guards ──────────────────────────────────────────────────────────────
// These tests require a real Supabase project. Skip in CI unless the env is set.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) {
  console.warn('[isolation.test] Skipping — Supabase env vars not set.')
} else {
  // 70+ round trips to the live project, run alongside every other live suite:
  // a single slow response must read as slow, not as a failed isolation check.
  vi.setConfig({ testTimeout: 30_000 })
  // ─── clients ───────────────────────────────────────────────────────────────
  const admin = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // Scoped clients for each test company; initialised in beforeAll.
  let clientA: SupabaseClient<Database>
  let clientB: SupabaseClient<Database>

  // ─── seed data ─────────────────────────────────────────────────────────────
  let companyAId: string
  let companyBId: string
  let userAId: string
  let userBId: string
  let documentAId: string
  let documentBId: string
  let shareLinkAId: string
  let shareLinkBId: string
  let signatureAId: string
  let signatureBId: string
  let auditAId: string
  let auditBId: string
  let changeOrderAId: string
  let changeOrderBId: string
  let invoiceAId: string
  let invoiceBId: string
  let phaseAId: string
  let phaseBId: string
  let templateAId: string
  let templateBId: string
  let photoSessionAId: string
  let photoSessionBId: string
  let photoSetAId: string
  let photoSetBId: string
  let packetAId: string
  let packetBId: string
  const EMAIL_A = `test-isolation-a-${Date.now()}@papertrail.test`
  const EMAIL_B = `test-isolation-b-${Date.now()}@papertrail.test`
  const PASSWORD = 'Test1234!'

  beforeAll(async () => {
    // Create company A
    const { data: compA, error: compAErr } = await admin
      .from('company')
      .insert({ name: 'Isolation Test Company A' })
      .select('id')
      .single()
    expect(compAErr, `company A insert: ${compAErr?.message}`).toBeNull()
    companyAId = compA!.id

    // Create company B
    const { data: compB, error: compBErr } = await admin
      .from('company')
      .insert({ name: 'Isolation Test Company B' })
      .select('id')
      .single()
    expect(compBErr, `company B insert: ${compBErr?.message}`).toBeNull()
    companyBId = compB!.id

    // Create auth user A with company A in app_metadata
    const { data: authA, error: authAErr } = await admin.auth.admin.createUser({
      email: EMAIL_A,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: { company_id: companyAId, role: 'owner' },
    })
    expect(authAErr, `auth user A: ${authAErr?.message}`).toBeNull()
    userAId = authA!.user!.id

    await admin.from('app_user').insert({
      id: userAId,
      company_id: companyAId,
      role: 'owner',
      created_by: userAId,
    })

    // Create auth user B with company B in app_metadata
    const { data: authB, error: authBErr } = await admin.auth.admin.createUser({
      email: EMAIL_B,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: { company_id: companyBId, role: 'owner' },
    })
    expect(authBErr, `auth user B: ${authBErr?.message}`).toBeNull()
    userBId = authB!.user!.id

    await admin.from('app_user').insert({
      id: userBId,
      company_id: companyBId,
      role: 'owner',
      created_by: userBId,
    })

    // ─── domain rows for BOTH companies ──────────────────────────────────────
    // Both sides must hold rows. With only one side seeded, every "cannot read
    // the other company" assertion passes against an empty table and proves
    // nothing about RLS — it just proves the table is empty.
    const seedCompany = async (companyId: string, userId: string, label: string) => {
      const { data: cl, error: clErr } = await admin
        .from('client')
        .insert({ company_id: companyId, name: `Isolation ${label} Client`, created_by: userId })
        .select('id')
        .single()
      expect(clErr, `${label} client insert: ${clErr?.message}`).toBeNull()

      const { data: pr, error: prErr } = await admin
        .from('property')
        .insert({
          company_id: companyId,
          client_id: cl!.id,
          address_line1: `1 Isolation Way (${label})`,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(prErr, `${label} property insert: ${prErr?.message}`).toBeNull()

      const { data: pj, error: pjErr } = await admin
        .from('project')
        .insert({
          company_id: companyId,
          property_id: pr!.id,
          title: `Isolation ${label} Project`,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(pjErr, `${label} project insert: ${pjErr?.message}`).toBeNull()

      const { error: ciErr } = await admin.from('catalog_item').insert({
        company_id: companyId,
        code: `ISO-${label}-001`,
        name: `Isolation ${label} Catalog Item`,
        created_by: userId,
      })
      expect(ciErr, `${label} catalog_item insert: ${ciErr?.message}`).toBeNull()

      // C08. Left in draft deliberately: an issued estimate cannot be deleted
      // (Law 3), so seeding one here would leak fixtures into the project on
      // every run. Immutability is proven separately, not by this suite.
      const { data: est, error: estErr } = await admin
        .from('estimate')
        .insert({
          company_id: companyId,
          project_id: pj!.id,
          version: 1,
          title: `Isolation ${label} Estimate`,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(estErr, `${label} estimate insert: ${estErr?.message}`).toBeNull()

      const { data: estLine, error: elErr } = await admin
        .from('estimate_line')
        .insert({
          estimate_id: est!.id,
          company_id: companyId,
          sort_order: 0,
          description: `Isolation ${label} Line`,
          quantity: 1,
          unit_price_cents: 12345,
          unit_cost_cents: 10000,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(elErr, `${label} estimate_line insert: ${elErr?.message}`).toBeNull()

      // C09/C10. related_id carries no FK (see the migration's own comment), so a
      // document row needs no issued estimate behind it — this suite only proves
      // RLS, not the generation path, which is covered elsewhere.
      const docNumber = `ISO-${label}-${Date.now().toString().slice(-6)}`
      const { data: doc, error: docErr } = await admin
        .from('document')
        .insert({
          company_id: companyId,
          kind: 'estimate',
          related_id: est!.id,
          version: 1,
          number: 900000 + (label === 'A' ? 1 : 2),
          number_text: docNumber,
          storage_path: `${companyId}/estimate/${docNumber}-v1.pdf`,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          byte_size: 1024,
          generated_by: userId,
        })
        .select('id')
        .single()
      expect(docErr, `${label} document insert: ${docErr?.message}`).toBeNull()

      const { data: link, error: linkErr } = await admin
        .from('share_link')
        .insert({
          company_id: companyId,
          document_id: doc!.id,
          token_hash: randomBytes(32).toString('hex'),
          created_by: userId,
        })
        .select('id')
        .single()
      expect(linkErr, `${label} share_link insert: ${linkErr?.message}`).toBeNull()

      const { error: accessErr } = await admin.from('share_link_access').insert({
        company_id: companyId,
        share_link_id: link!.id,
        ip: label === 'A' ? '203.0.113.10' : '203.0.113.20',
        user_agent: `Isolation ${label} UA`,
      })
      expect(accessErr, `${label} share_link_access insert: ${accessErr?.message}`).toBeNull()

      // C11. Inserted directly (service role, no trigger on insert): this suite
      // proves RLS on the rows, not the signing flow, which lib/signature-db.test.ts
      // covers end to end.
      const { data: sig, error: sigErr } = await admin
        .from('signature')
        .insert({
          company_id: companyId,
          document_id: doc!.id,
          share_link_id: link!.id,
          signer_name: `Isolation ${label} Signer`,
          signer_email: `isolation-${label.toLowerCase()}@example.com`,
          signer_role: 'client',
          method: 'typed',
          typed_name: `Isolation ${label} Signer`,
          consent_shown_version: 'isolation',
          consent_accepted_at: new Date(Date.now() - 3600_000).toISOString(),
          intent_statement_version: 'isolation',
          document_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        })
        .select('id')
        .single()
      expect(sigErr, `${label} signature insert: ${sigErr?.message}`).toBeNull()

      const { data: audit, error: auditErr } = await admin
        .from('audit_event')
        .insert({
          company_id: companyId,
          entity_type: 'signature',
          entity_id: sig!.id,
          action: 'signature.signed',
          share_link_id: link!.id,
          actor_label: `Isolation ${label} Signer`,
        })
        .select('id')
        .single()
      expect(auditErr, `${label} audit_event insert: ${auditErr?.message}`).toBeNull()

      // C12. Inserted directly as a draft: RLS is under test here, not the
      // create_change_order() path (lib/change-order-db.test.ts covers that).
      const { data: co, error: coErr } = await admin
        .from('change_order')
        .insert({
          company_id: companyId,
          project_id: pj!.id,
          estimate_id: est!.id,
          number: 1,
          title: `Isolation ${label} change`,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(coErr, `${label} change_order insert: ${coErr?.message}`).toBeNull()
      const { error: colErr } = await admin.from('change_order_line').insert({
        change_order_id: co!.id,
        company_id: companyId,
        description: `Isolation ${label} credit`,
        quantity: 1,
        unit_price_cents: -500,
      })
      expect(colErr, `${label} change_order_line insert: ${colErr?.message}`).toBeNull()

      // C13. A draft standalone invoice with a line and a reminder row: RLS is
      // under test, not issuing (lib/invoice-db.test.ts covers that).
      const { data: inv, error: invErr } = await admin
        .from('invoice')
        .insert({
          company_id: companyId,
          project_id: pj!.id,
          kind: 'standalone',
          title: `Isolation ${label} invoice`,
          total_cents: 1000,
          created_by: userId,
        })
        .select('id')
        .single()
      expect(invErr, `${label} invoice insert: ${invErr?.message}`).toBeNull()
      const { error: ilErr } = await admin.from('invoice_line').insert({
        invoice_id: inv!.id,
        company_id: companyId,
        description: `Isolation ${label} line`,
        amount_cents: 1000,
      })
      expect(ilErr, `${label} invoice_line insert: ${ilErr?.message}`).toBeNull()
      const { error: irErr } = await admin.from('invoice_reminder').insert({
        company_id: companyId,
        invoice_id: inv!.id,
        channel: 'logged',
        outcome: 'logged',
        message: `Isolation ${label} call`,
      })
      expect(irErr, `${label} invoice_reminder insert: ${irErr?.message}`).toBeNull()

      // C14. A payment account row, an offline payment and a refund on it.
      const { error: cpaErr } = await admin.from('company_payment_account').insert({
        company_id: companyId,
        stripe_account_id: `acct_ISO${label}${Date.now()}`,
        status: 'active',
      })
      expect(cpaErr, `${label} company_payment_account insert: ${cpaErr?.message}`).toBeNull()
      const { data: pay, error: payErr } = await admin
        .from('payment')
        .insert({
          company_id: companyId,
          invoice_id: inv!.id,
          method: 'check',
          status: 'succeeded',
          source: 'offline',
          amount_cents: 500,
          reference: `Isolation ${label} check`,
        })
        .select('id')
        .single()
      expect(payErr, `${label} payment insert: ${payErr?.message}`).toBeNull()
      const { error: refundErr } = await admin.from('payment_refund').insert({
        company_id: companyId,
        payment_id: pay!.id,
        amount_cents: 100,
        reason: `Isolation ${label} refund`,
        status: 'succeeded',
      })
      expect(refundErr, `${label} payment_refund insert: ${refundErr?.message}`).toBeNull()

      // C15. A template with one item, a phase, an estimate-line assignment and a
      // finished time entry — all inserted directly: RLS is under test here, the
      // server paths are covered by lib/phase-db.test.ts.
      const { data: tpl, error: tplErr } = await admin
        .from('phase_template')
        .insert({ company_id: companyId, name: `Isolation ${label} template`, created_by: userId })
        .select('id')
        .single()
      expect(tplErr, `${label} phase_template insert: ${tplErr?.message}`).toBeNull()
      const { error: tiErr } = await admin.from('phase_template_item').insert({
        template_id: tpl!.id,
        company_id: companyId,
        name: `Isolation ${label} step`,
      })
      expect(tiErr, `${label} phase_template_item insert: ${tiErr?.message}`).toBeNull()
      const { data: phase, error: phErr } = await admin
        .from('phase')
        .insert({ company_id: companyId, project_id: pj!.id, name: `Isolation ${label} phase` })
        .select('id')
        .single()
      expect(phErr, `${label} phase insert: ${phErr?.message}`).toBeNull()
      const { error: pelErr } = await admin.from('phase_estimate_line').insert({
        estimate_line_id: estLine!.id,
        phase_id: phase!.id,
        company_id: companyId,
      })
      expect(pelErr, `${label} phase_estimate_line insert: ${pelErr?.message}`).toBeNull()
      const { error: teErr } = await admin.from('time_entry').insert({
        company_id: companyId,
        project_id: pj!.id,
        phase_id: phase!.id,
        user_id: userId,
        started_at: new Date(Date.now() - 7_200_000).toISOString(),
        ended_at: new Date(Date.now() - 3_600_000).toISOString(),
        source: 'manual',
      })
      expect(teErr, `${label} time_entry insert: ${teErr?.message}`).toBeNull()
      // C18. The phase's crew.
      const { error: paErr } = await admin
        .from('phase_assignee')
        .insert({ phase_id: phase!.id, user_id: userId, company_id: companyId })
      expect(paErr, `${label} phase_assignee insert: ${paErr?.message}`).toBeNull()

      // C16. A photo session on that phase, one photo, a checklist item and a
      // shared set holding the photo. No storage object: RLS on rows is what
      // this suite proves; Storage RLS is covered by lib/photo-db.test.ts.
      const { data: psess, error: psErr } = await admin
        .from('photo_session')
        .insert({
          company_id: companyId,
          project_id: pj!.id,
          phase_id: phase!.id,
          kind: 'progress',
        })
        .select('id')
        .single()
      expect(psErr, `${label} photo_session insert: ${psErr?.message}`).toBeNull()
      const { data: pho, error: phoErr } = await admin
        .from('photo')
        .insert({
          company_id: companyId,
          session_id: psess!.id,
          storage_path: `${companyId}/isolation-${label}-${Date.now()}.jpg`,
          thumbnail_path: `${companyId}/isolation-${label}-${Date.now()}.thumb.jpg`,
          captured_at: new Date().toISOString(),
          sha256: 'a'.repeat(64),
          byte_size: 1000,
          client_upload_id: randomUUID(),
        })
        .select('id')
        .single()
      expect(phoErr, `${label} photo insert: ${phoErr?.message}`).toBeNull()
      const { error: pciErr } = await admin.from('photo_checklist_item').insert({
        company_id: companyId,
        phase_name: `Isolation ${label} phase`,
        label: 'Overlap at seams',
      })
      expect(pciErr, `${label} photo_checklist_item insert: ${pciErr?.message}`).toBeNull()
      const { data: pset, error: pSetErr } = await admin
        .from('photo_set')
        .insert({ company_id: companyId, project_id: pj!.id, title: `Isolation ${label} set` })
        .select('id')
        .single()
      expect(pSetErr, `${label} photo_set insert: ${pSetErr?.message}`).toBeNull()
      const { error: psiErr } = await admin
        .from('photo_set_item')
        .insert({ photo_set_id: pset!.id, photo_id: pho!.id, company_id: companyId })
      expect(psiErr, `${label} photo_set_item insert: ${psiErr?.message}`).toBeNull()

      // C17. A sync receipt for an offline change to that phase.
      const { error: srErr } = await admin.from('sync_receipt').insert({
        company_id: companyId,
        client_id: randomUUID(),
        kind: 'phase.status',
        entity_id: phase!.id,
        outcome: 'applied',
        detail: {},
      })
      expect(srErr, `${label} sync_receipt insert: ${srErr?.message}`).toBeNull()

      // C19. An evidence packet on the project (its document is optional).
      const { data: pkt, error: pktErr } = await admin
        .from('evidence_packet')
        .insert({ company_id: companyId, project_id: pj!.id, created_by: userId })
        .select('id')
        .single()
      expect(pktErr, `${label} evidence_packet insert: ${pktErr?.message}`).toBeNull()

      if (label === 'A') {
        phaseAId = phase!.id
        templateAId = tpl!.id
        photoSessionAId = psess!.id
        photoSetAId = pset!.id
        packetAId = pkt!.id
        documentAId = doc!.id
        shareLinkAId = link!.id
        signatureAId = sig!.id
        auditAId = audit!.id
        changeOrderAId = co!.id
        invoiceAId = inv!.id
      } else {
        phaseBId = phase!.id
        templateBId = tpl!.id
        photoSessionBId = psess!.id
        photoSetBId = pset!.id
        packetBId = pkt!.id
        documentBId = doc!.id
        shareLinkBId = link!.id
        signatureBId = sig!.id
        auditBId = audit!.id
        changeOrderBId = co!.id
        invoiceBId = inv!.id
      }
    }

    await seedCompany(companyAId, userAId, 'A')
    await seedCompany(companyBId, userBId, 'B')

    // Sign in as A and B to get real scoped sessions
    clientA = createClient<Database>(SUPABASE_URL, ANON_KEY)
    const { error: signInAErr } = await clientA.auth.signInWithPassword({
      email: EMAIL_A,
      password: PASSWORD,
    })
    expect(signInAErr, `sign in A: ${signInAErr?.message}`).toBeNull()

    clientB = createClient<Database>(SUPABASE_URL, ANON_KEY)
    const { error: signInBErr } = await clientB.auth.signInWithPassword({
      email: EMAIL_B,
      password: PASSWORD,
    })
    expect(signInBErr, `sign in B: ${signInBErr?.message}`).toBeNull()
  })

  afterAll(async () => {
    // share_link_access and document are both evidence (Law 8) and refuse a
    // plain DELETE; purge_share_link tears down the access log with the link,
    // and purge_document must run after it since share_link references
    // document on delete restrict.
    // C13: invoices (and their reminder history) reference project on delete restrict.
    for (const invId of [invoiceAId, invoiceBId]) {
      if (invId) await admin.rpc('purge_invoice', { p_id: invId })
    }
    // C12: change orders reference estimate on delete restrict.
    for (const coId of [changeOrderAId, changeOrderBId]) {
      if (coId) await admin.rpc('purge_change_order', { p_id: coId })
    }
    // C11: signatures and audit events reference share_link and document
    // `on delete restrict`, and both refuse a plain DELETE — purge them first.
    for (const documentId of [documentAId, documentBId]) {
      if (documentId) await admin.rpc('purge_signatures', { p_document_id: documentId })
    }
    for (const companyId of [companyAId, companyBId]) {
      if (companyId) await admin.rpc('purge_company_audit', { p_company_id: companyId })
    }
    for (const shareLinkId of [shareLinkAId, shareLinkBId]) {
      if (shareLinkId) await admin.rpc('purge_share_link', { p_share_link_id: shareLinkId })
    }
    for (const documentId of [documentAId, documentBId]) {
      if (documentId) await admin.rpc('purge_document', { p_document_id: documentId })
    }

    // Delete in FK order. company_id references are `on delete restrict`, and
    // created_by references auth.users, so domain rows must go before the users
    // and companies or both deletes fail silently and leak test data.
    for (const companyId of [companyAId, companyBId]) {
      if (!companyId) continue
      await admin.from('company_payment_account').delete().eq('company_id', companyId)
      // C15: time entries reference the user and the project, phases the project.
      const { data: projects } = await admin
        .from('project')
        .select('id')
        .eq('company_id', companyId)
      // C19: packets pin their project (and any packet document).
      for (const p of projects ?? [])
        await admin.rpc('purge_evidence_packets', { p_project_id: p.id })
      // C16: photos, sessions and sets pin the phase, so they go first.
      for (const p of projects ?? [])
        await admin.rpc('purge_project_photos', { p_project_id: p.id })
      await admin.from('photo_checklist_item').delete().eq('company_id', companyId)
      // C17: receipts are append-only; only the purge path may clear them.
      await admin.rpc('purge_sync_receipts', { p_company_id: companyId })
      for (const p of projects ?? [])
        await admin.rpc('purge_project_phases', { p_project_id: p.id })
      await admin.from('phase_template').delete().eq('company_id', companyId)
      await admin.from('estimate_line').delete().eq('company_id', companyId)
      await admin.from('estimate').delete().eq('company_id', companyId)
      await admin.from('catalog_item').delete().eq('company_id', companyId)
      await admin.from('project').delete().eq('company_id', companyId)
      await admin.from('property').delete().eq('company_id', companyId)
      await admin.from('client').delete().eq('company_id', companyId)
    }
    if (userAId) await admin.auth.admin.deleteUser(userAId)
    if (userBId) await admin.auth.admin.deleteUser(userBId)
    if (companyAId) await admin.from('company').delete().eq('id', companyAId)
    if (companyBId) await admin.from('company').delete().eq('id', companyBId)
  })

  // ─── isolation tests ───────────────────────────────────────────────────────
  describe('company table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('company').select('id').eq('id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data?.[0]?.id).toBe(companyAId)
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA.from('company').select('id').eq('id', companyBId)
      expect(error).toBeNull()
      // RLS returns an empty result set, not an error, for denied rows.
      expect(data).toHaveLength(0)
    })

    it('user B can read company B', async () => {
      const { data, error } = await clientB.from('company').select('id').eq('id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data?.[0]?.id).toBe(companyBId)
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB.from('company').select('id').eq('id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  describe('app_user table — cross-tenant isolation', () => {
    it('user A can read their own app_user row', async () => {
      const { data, error } = await clientA.from('app_user').select('id, company_id')
      expect(error).toBeNull()
      expect(data!.every((r) => r.company_id === companyAId)).toBe(true)
    })

    it('user A cannot read user B row', async () => {
      const { data, error } = await clientA.from('app_user').select('id').eq('id', userBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B can read their own app_user row', async () => {
      const { data, error } = await clientB.from('app_user').select('id, company_id')
      expect(error).toBeNull()
      expect(data!.every((r) => r.company_id === companyBId)).toBe(true)
    })

    it('user B cannot read user A row', async () => {
      const { data, error } = await clientB.from('app_user').select('id').eq('id', userAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  describe('cross-tenant write attempts', () => {
    it('user A cannot update company B', async () => {
      const { data, error } = await clientA
        .from('company')
        .update({ name: 'hacked by A' })
        .eq('id', companyBId)
        .select('id')
      // RLS silently blocks the update; no error, 0 rows affected.
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot update user A app_user row', async () => {
      const { data, error } = await clientB
        .from('app_user')
        .update({ full_name: 'hacked by B' })
        .eq('id', userAId)
        .select('id')
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C04: client table ──────────────────────────────────────────────────────
  describe('client table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('client').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA.from('client').select('*').eq('company_id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0) // RLS silently filters out rows belonging to companyB
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB.from('client').select('*').eq('company_id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C04: property table ────────────────────────────────────────────────────
  describe('property table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('property').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA
        .from('property')
        .select('*')
        .eq('company_id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C04: project table ─────────────────────────────────────────────────────
  describe('project table — cross-tenant isolation', () => {
    it('user B can read company B', async () => {
      const { data, error } = await clientB.from('project').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyBId))
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB.from('project').select('*').eq('company_id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C08: estimate table ────────────────────────────────────────────────────
  describe('estimate table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('estimate').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA
        .from('estimate')
        .select('*')
        .eq('company_id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB
        .from('estimate')
        .select('*')
        .eq('company_id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot rewrite the price on company A estimate', async () => {
      const { data, error } = await clientB
        .from('estimate')
        .update({ title: 'hacked by B' })
        .eq('company_id', companyAId)
        .select('id')
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C08: estimate_line table ───────────────────────────────────────────────
  describe('estimate_line table — cross-tenant isolation', () => {
    it('user B can read company B', async () => {
      const { data, error } = await clientB.from('estimate_line').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyBId))
    })

    it('user A cannot read company B lines', async () => {
      const { data, error } = await clientA
        .from('estimate_line')
        .select('*')
        .eq('company_id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot delete company A lines', async () => {
      const { data, error } = await clientB
        .from('estimate_line')
        .delete()
        .eq('company_id', companyAId)
        .select('id')
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C06: catalog_item table ────────────────────────────────────────────────
  describe('catalog_item table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('catalog_item').select('*')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA
        .from('catalog_item')
        .select('*')
        .eq('company_id', companyBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB
        .from('catalog_item')
        .select('*')
        .eq('company_id', companyAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C09: document table ───────────────────────────────────────────────────
  describe('document table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('document').select('*').eq('id', documentAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA.from('document').select('*').eq('id', documentBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB.from('document').select('*').eq('id', documentAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C10: share_link table ─────────────────────────────────────────────────
  describe('share_link table — cross-tenant isolation', () => {
    it('user A can read company A', async () => {
      const { data, error } = await clientA.from('share_link').select('*').eq('id', shareLinkAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data?.[0]?.company_id).toBe(companyAId)
    })

    it('user A cannot read company B', async () => {
      const { data, error } = await clientA.from('share_link').select('*').eq('id', shareLinkBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A', async () => {
      const { data, error } = await clientB.from('share_link').select('*').eq('id', shareLinkAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })

  // ─── C10: share_link_access table ──────────────────────────────────────────
  describe('share_link_access table — cross-tenant isolation', () => {
    it('user A can read company A access log', async () => {
      const { data, error } = await clientA
        .from('share_link_access')
        .select('*')
        .eq('share_link_id', shareLinkAId)
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user A cannot read company B access log', async () => {
      const { data, error } = await clientA
        .from('share_link_access')
        .select('*')
        .eq('share_link_id', shareLinkBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A access log', async () => {
      const { data, error } = await clientB
        .from('share_link_access')
        .select('*')
        .eq('share_link_id', shareLinkAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })
  // ─── C11: signature table ──────────────────────────────────────────────────
  describe('signature table — cross-tenant isolation', () => {
    it('user A can read company A signatures', async () => {
      const { data, error } = await clientA.from('signature').select('*').eq('id', signatureAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data![0]!.company_id).toBe(companyAId)
    })

    it('user A cannot read company B signatures', async () => {
      const { data, error } = await clientA.from('signature').select('*').eq('id', signatureBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A signatures', async () => {
      const { data, error } = await clientB.from('signature').select('*').eq('id', signatureAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('an authenticated user cannot write a signature, even for their own company', async () => {
      const { error } = await clientA.from('signature').insert({
        company_id: companyAId,
        document_id: documentAId,
        share_link_id: shareLinkAId,
        signer_name: 'Forged',
        signer_email: 'forged@example.com',
        signer_role: 'contractor',
        method: 'typed',
        typed_name: 'Forged',
        consent_shown_version: 'x',
        consent_accepted_at: new Date(Date.now() - 3600_000).toISOString(),
        intent_statement_version: 'x',
        document_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      })
      expect(error).not.toBeNull()
    })
  })

  // ─── C11: audit_event table ────────────────────────────────────────────────
  describe('audit_event table — cross-tenant isolation', () => {
    it('user A can read company A audit events', async () => {
      const { data, error } = await clientA.from('audit_event').select('*').eq('id', auditAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data![0]!.company_id).toBe(companyAId)
    })

    it('user A cannot read company B audit events', async () => {
      const { data, error } = await clientA.from('audit_event').select('*').eq('id', auditBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A audit events', async () => {
      const { data, error } = await clientB.from('audit_event').select('*').eq('id', auditAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })
  // ─── C12: change_order and change_order_line ──────────────────────────────
  describe('change_order table — cross-tenant isolation', () => {
    it('user A can read company A change orders', async () => {
      const { data, error } = await clientA
        .from('change_order')
        .select('*')
        .eq('id', changeOrderAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
      expect(data![0]!.company_id).toBe(companyAId)
    })

    it('user A cannot read company B change orders', async () => {
      const { data, error } = await clientA
        .from('change_order')
        .select('*')
        .eq('id', changeOrderBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A change orders', async () => {
      const { data, error } = await clientB
        .from('change_order')
        .select('*')
        .eq('id', changeOrderAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('an authenticated user cannot write change orders directly, even for their own company', async () => {
      const { error } = await clientA
        .from('change_order')
        .update({ title: 'Forged' })
        .eq('id', changeOrderAId)
      const { data } = await clientA
        .from('change_order')
        .select('title')
        .eq('id', changeOrderAId)
        .single()
      expect(error !== null || data!.title !== 'Forged').toBe(true)
      expect(data!.title).not.toBe('Forged')
    })
  })

  describe('change_order_line table — cross-tenant isolation', () => {
    it('user A can read company A change order lines', async () => {
      const { data, error } = await clientA
        .from('change_order_line')
        .select('*')
        .eq('change_order_id', changeOrderAId)
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
    })

    it('user A cannot read company B change order lines', async () => {
      const { data, error } = await clientA
        .from('change_order_line')
        .select('*')
        .eq('change_order_id', changeOrderBId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })

    it('user B cannot read company A change order lines', async () => {
      const { data, error } = await clientB
        .from('change_order_line')
        .select('*')
        .eq('change_order_id', changeOrderAId)
      expect(error).toBeNull()
      expect(data).toHaveLength(0)
    })
  })
  // ─── C13: invoice, invoice_line, invoice_reminder ─────────────────────────
  for (const [table, column] of [
    ['invoice', 'id'],
    ['invoice_line', 'invoice_id'],
    ['invoice_reminder', 'invoice_id'],
  ] as const) {
    describe(`${table} table — cross-tenant isolation`, () => {
      it(`user A can read company A ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', invoiceAId)
        expect(error).toBeNull()
        expect(data?.length).toBeGreaterThan(0)
        data!.forEach((row) => expect(row.company_id).toBe(companyAId))
      })

      it(`user A cannot read company B ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', invoiceBId)
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })

      it(`user B cannot read company A ${table} rows`, async () => {
        const { data, error } = await clientB
          .from(table)
          .select('company_id')
          .filter(column, 'eq', invoiceAId)
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })
    })
  }
  // ─── C14: payment, payment_refund, company_payment_account ────────────────
  for (const [table, column, ids] of [
    ['payment', 'invoice_id', () => [invoiceAId, invoiceBId]],
    ['company_payment_account', 'company_id', () => [companyAId, companyBId]],
  ] as const) {
    describe(`${table} table — cross-tenant isolation`, () => {
      it(`user A can read company A ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[0])
        expect(error).toBeNull()
        expect(data?.length).toBeGreaterThan(0)
        data!.forEach((row) => expect(row.company_id).toBe(companyAId))
      })

      it(`user A cannot read company B ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[1])
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })

      it(`user B cannot read company A ${table} rows`, async () => {
        const { data, error } = await clientB
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[0])
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })
    })
  }

  describe('payment_refund and payment writes — cross-tenant isolation', () => {
    it('user A sees only company A refunds', async () => {
      const { data, error } = await clientA.from('payment_refund').select('company_id, reason')
      expect(error).toBeNull()
      expect(data?.length).toBeGreaterThan(0)
      data!.forEach((row) => expect(row.company_id).toBe(companyAId))
    })

    it('user B cannot see company A refunds', async () => {
      const { data } = await clientB
        .from('payment_refund')
        .select('company_id')
        .eq('company_id', companyAId)
      expect(data).toHaveLength(0)
    })

    it('an authenticated user cannot insert a payment, even for their own company', async () => {
      const { error } = await clientA.from('payment').insert({
        company_id: companyAId,
        invoice_id: invoiceAId,
        method: 'cash',
        status: 'succeeded',
        source: 'offline',
        amount_cents: 1,
      })
      expect(error).not.toBeNull()
    })

    it('an owner cannot rewrite their Stripe account id from the browser', async () => {
      await clientA
        .from('company_payment_account')
        .update({ stripe_account_id: 'acct_HIJACK' })
        .eq('company_id', companyAId)
      const { data } = await clientA
        .from('company_payment_account')
        .select('stripe_account_id')
        .eq('company_id', companyAId)
        .single()
      expect(data!.stripe_account_id).not.toBe('acct_HIJACK')
    })

    it('processed Stripe events are not readable by any tenant', async () => {
      const { data } = await clientA.from('processed_stripe_event').select('*').limit(1)
      expect(data ?? []).toHaveLength(0)
    })
  })

  // ─── C15: phase_template, phase_template_item, phase, phase_estimate_line, time_entry
  for (const [table, column, ids] of [
    ['phase_template', 'id', () => [templateAId, templateBId]],
    ['phase_template_item', 'template_id', () => [templateAId, templateBId]],
    ['phase', 'id', () => [phaseAId, phaseBId]],
    ['phase_estimate_line', 'phase_id', () => [phaseAId, phaseBId]],
    ['time_entry', 'phase_id', () => [phaseAId, phaseBId]],
    // C16
    ['photo_session', 'id', () => [photoSessionAId, photoSessionBId]],
    ['photo', 'session_id', () => [photoSessionAId, photoSessionBId]],
    ['photo_checklist_item', 'phase_name', () => ['Isolation A phase', 'Isolation B phase']],
    ['photo_set', 'id', () => [photoSetAId, photoSetBId]],
    ['photo_set_item', 'photo_set_id', () => [photoSetAId, photoSetBId]],
    // C17
    ['sync_receipt', 'entity_id', () => [phaseAId, phaseBId]],
    // C18
    ['phase_assignee', 'phase_id', () => [phaseAId, phaseBId]],
    // C19
    ['evidence_packet', 'id', () => [packetAId, packetBId]],
  ] as const) {
    describe(`${table} table — cross-tenant isolation`, () => {
      it(`user A can read company A ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[0])
        expect(error).toBeNull()
        expect(data?.length).toBeGreaterThan(0)
        data!.forEach((row) => expect(row.company_id).toBe(companyAId))
      })

      it(`user A cannot read company B ${table} rows`, async () => {
        const { data, error } = await clientA
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[1])
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })

      it(`user B cannot read company A ${table} rows`, async () => {
        const { data, error } = await clientB
          .from(table)
          .select('company_id')
          .filter(column, 'eq', ids()[0])
        expect(error).toBeNull()
        expect(data).toHaveLength(0)
      })
    })
  }

  describe('sync receipts — server only', () => {
    it('an authenticated user cannot write a receipt, even for their own company', async () => {
      const { error } = await clientA.from('sync_receipt').insert({
        company_id: companyAId,
        client_id: randomUUID(),
        kind: 'phase.status',
        entity_id: phaseAId,
        outcome: 'applied',
        detail: {},
      })
      expect(error).not.toBeNull()
    })

    it('the service role cannot rewrite or delete a receipt outside the purge path', async () => {
      const up = await admin
        .from('sync_receipt')
        .update({ outcome: 'superseded' })
        .eq('entity_id', phaseAId)
        .select('client_id')
      expect(up.error).not.toBeNull()
      const del = await admin
        .from('sync_receipt')
        .delete()
        .eq('entity_id', phaseAId)
        .select('client_id')
      expect(del.error).not.toBeNull()
    })
  })

  describe('evidence packets — server only', () => {
    it('an authenticated user cannot create, edit or delete a packet', async () => {
      const { data: pj } = await clientA.from('project').select('id').limit(1).single()
      const ins = await clientA
        .from('evidence_packet')
        .insert({ company_id: companyAId, project_id: pj!.id })
        .select('id')
      expect(ins.error).not.toBeNull()
      const up = await clientA
        .from('evidence_packet')
        .update({ include_internal: true })
        .eq('id', packetAId)
        .select('id')
      expect(up.data ?? []).toHaveLength(0)
      const del = await clientA.from('evidence_packet').delete().eq('id', packetAId).select('id')
      expect(del.data ?? []).toHaveLength(0)
      const { data } = await admin
        .from('evidence_packet')
        .select('include_internal')
        .eq('id', packetAId)
        .single()
      expect(data!.include_internal).toBe(false)
    })
  })

  describe('phase assignees — company-bound', () => {
    it("user A cannot put themselves on company B's phase", async () => {
      const { error } = await clientA
        .from('phase_assignee')
        .insert({ phase_id: phaseBId, user_id: userAId, company_id: companyAId })
      expect(error).not.toBeNull()
      const { error: e2 } = await clientA
        .from('phase_assignee')
        .insert({ phase_id: phaseBId, user_id: userAId, company_id: companyBId })
      expect(e2).not.toBeNull()
    })

    it("user A cannot assign company B's user to their own phase", async () => {
      const { error } = await clientA
        .from('phase_assignee')
        .insert({ phase_id: phaseAId, user_id: userBId, company_id: companyAId })
      expect(error).not.toBeNull()
    })

    it("user B cannot remove company A's assignee", async () => {
      await clientB.from('phase_assignee').delete().eq('phase_id', phaseAId)
      const { count } = await admin
        .from('phase_assignee')
        .select('phase_id', { count: 'exact', head: true })
        .eq('phase_id', phaseAId)
      expect(count).toBe(1)
    })
  })

  describe('project status — pipeline only', () => {
    it("user B cannot move company A's project, and user A cannot skip the pipeline", async () => {
      const { data: ph } = await admin
        .from('phase')
        .select('project_id')
        .eq('id', phaseAId)
        .single()
      const { data: before } = await admin
        .from('project')
        .select('status')
        .eq('id', ph!.project_id)
        .single()
      await clientB.from('project').update({ status: 'lost' }).eq('id', ph!.project_id)
      const own = await clientA.from('project').update({ status: 'lost' }).eq('id', ph!.project_id)
      expect(own.error).not.toBeNull()
      const { data: after } = await admin
        .from('project')
        .select('status')
        .eq('id', ph!.project_id)
        .single()
      expect(after!.status).toBe(before!.status)
    })
  })

  describe('phase and time writes — server only', () => {
    it('an authenticated user cannot log time directly, even for their own company', async () => {
      const { error } = await clientA.from('time_entry').insert({
        company_id: companyAId,
        project_id: (await clientA.from('phase').select('project_id').eq('id', phaseAId).single())
          .data!.project_id,
        phase_id: phaseAId,
        user_id: userAId,
        started_at: new Date(Date.now() - 600_000).toISOString(),
        ended_at: new Date().toISOString(),
        source: 'manual',
      })
      expect(error).not.toBeNull()
    })

    it("user B cannot rename company A's phase", async () => {
      await clientB.from('phase').update({ name: 'hacked by B' }).eq('id', phaseAId)
      const { data } = await admin.from('phase').select('name').eq('id', phaseAId).single()
      expect(data!.name).toBe('Isolation A phase')
    })

    it('an owner cannot rewrite their own phase from the browser either', async () => {
      await clientA.from('phase').update({ name: 'browser write' }).eq('id', phaseAId)
      const { data } = await admin.from('phase').select('name').eq('id', phaseAId).single()
      expect(data!.name).toBe('Isolation A phase')
    })
  })

  describe('photo writes — server only', () => {
    it('an authenticated user cannot insert a photo row directly', async () => {
      const { error } = await clientA.from('photo').insert({
        company_id: companyAId,
        session_id: photoSessionAId,
        storage_path: `${companyAId}/browser.jpg`,
        thumbnail_path: `${companyAId}/browser.thumb.jpg`,
        captured_at: new Date().toISOString(),
        sha256: 'b'.repeat(64),
        byte_size: 1,
        client_upload_id: randomUUID(),
      })
      expect(error).not.toBeNull()
    })

    it("user B cannot add company A's photos to a set or recaption them", async () => {
      await clientB
        .from('photo')
        .update({ caption: 'hacked by B' })
        .eq('session_id', photoSessionAId)
      const { data } = await admin
        .from('photo')
        .select('caption')
        .eq('session_id', photoSessionAId)
        .single()
      expect(data!.caption).toBeNull()
      const { error } = await clientB
        .from('photo_set')
        .insert({ company_id: companyAId, project_id: randomUUID(), title: 'x' })
      expect(error).not.toBeNull()
    })
  })
}
