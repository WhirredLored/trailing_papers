/**
 * C19 acceptance against the live project — the project evidence packet.
 *
 * HOW TO RUN
 *   npm run test:packet
 *
 * A fully exercised job on tenant A: an issued, rendered and client-signed
 * estimate; an issued and signed change order; an issued invoice with a recorded
 * payment; two phases with time on them; a progress photo and an internal-only
 * issue photo; a client who opened the estimate link. Tenant B has its own job,
 * phase, time and photo, so a loader that forgot its company filter would show
 * them. The assertions read the text decoded out of the STORED PDF.
 *
 * Teardown is in foreign-key order and THROWS on anything left behind:
 *   packet-exports objects → purge_evidence_packets → photo objects →
 *   purge_project_photos → invoices → change orders → signatures → audit →
 *   share links → purge_project_phases → checklists/templates → estimates →
 *   documents → project/property/client/app_user → users → company
 */

import { createHash, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import { formatCentsStable } from './money'
import { asJson, rowToDraft, snapshot, termsOf } from './estimate-server'
import { generateEstimateDocument, loadVerifiedDocumentBytes } from './document-server'
import { createShareLink, recordShareLinkView } from './share-server'
import { acceptConsent, recordReview, signDocument, type SigningActor } from './signature-server'
import { createChangeOrder, issueChangeOrder, saveChangeOrderDraft } from './change-order-server'
import { createInvoiceDraft, issueInvoice } from './invoice-server'
import { recordOfflinePayment } from './payment-server'
import {
  PROJECT_PHOTOS_BUCKET,
  parseUploadInput,
  startPhotoSession,
  uploadPhoto,
} from './photo-server'
import {
  PACKET_EXPORTS_BUCKET,
  buildPacketZip,
  generatePacket,
  loadPacket,
  verifyPacket,
} from './packet-server'
import { pdfStrings } from './pdf-text'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ACCESS = { ip: '203.0.113.19', userAgent: 'vitest C19' }

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[packet-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 })

  const TAG = `c19-${Date.now()}`
  interface Tenant {
    companyId: string
    projectId: string
    userId: string
    phases: Record<string, string>
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  const userIds: string[] = []
  const exportPaths: string[] = []
  const facts: { estimateTotal?: number; coTotal?: number; invoiceTotal?: number; paid?: number } =
    {}

  const SECRETS = [
    'C19-CLIENT-NOTE',
    'C19-GATE-CODE',
    'C19-ESTIMATE-NOTE',
    'C19-PHASE-NOTE',
    'C19-TIME-NOTE',
    'C19-ISSUE-PHOTO',
  ]
  const money = (c: number) => `$${formatCentsStable(c)}`

  function seg(marker: number, payload: number[]): number[] {
    const len = payload.length + 2
    return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload]
  }
  function jpeg(seed: number): Uint8Array {
    return new Uint8Array([
      0xff,
      0xd8,
      ...seg(0xe0, [...Array.from('JFIF', (c) => c.charCodeAt(0)), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
      ...seg(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0]),
      ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
      ...Array.from({ length: 120 }, (_, i) => (i * 7 + seed) & 0x7f),
      0xff,
      0xd9,
    ])
  }
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
  const dataUrl = (b: Uint8Array) => `data:image/jpeg;base64,${Buffer.from(b).toString('base64')}`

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
        signerName: 'Pat Packet',
        signerEmail: 'pat@example.com',
        method: 'typed',
        typedName: 'Pat Packet',
      },
    })
    if (!s.ok) throw new Error(s.error)
  }

  async function seed(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company, error } = await admin
      .from('company')
      .insert({
        name: `${TAG}-${label}`,
        legal_name: `${TAG} ${label} LLC`,
        payment_terms_days: 15,
      })
      .select()
      .single()
    expect(error, error?.message).toBeNull()
    const companyId = company!.id
    const { data: u } = await admin.auth.admin.createUser({
      email: `${TAG}-${label}@example.com`,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: companyId, role: 'owner' },
    })
    const userId = u.user!.id
    userIds.push(userId)
    await admin
      .from('app_user')
      .insert({ id: userId, company_id: companyId, role: 'owner', full_name: `${label} Owner` })
    const { data: client } = await admin
      .from('client')
      .insert({
        company_id: companyId,
        name: `${TAG} ${label} Client`,
        emails: [`c19-${label}@example.com`],
        notes: `C19-CLIENT-NOTE ${label}`,
      })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: companyId,
        client_id: client!.id,
        address_line1: '19 Packet Rd',
        city: 'Marion',
        state: 'IA',
        zip: '52302',
        access_notes: `C19-GATE-CODE ${label}`,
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
    const phases: Record<string, string> = {}
    for (const [i, name] of ['Demo', 'Siding'].entries()) {
      const { data, error: pe } = await admin
        .from('phase')
        .insert({
          company_id: companyId,
          project_id: project!.id,
          name,
          sort_order: i,
          estimated_hours: i === 0 ? 6 : 20,
          notes: `C19-PHASE-NOTE ${label}`,
        })
        .select()
        .single()
      expect(pe, pe?.message).toBeNull()
      phases[name] = data!.id
    }
    // 3h on Demo yesterday, 5h on Siding today (both closed).
    const day = (offset: number, h: number) =>
      new Date(Date.UTC(2026, 11, 10 + offset, h)).toISOString()
    for (const [phase, s, e] of [
      ['Demo', day(0, 13), day(0, 16)],
      ['Siding', day(1, 13), day(1, 18)],
    ] as const) {
      const { error: te } = await admin.from('time_entry').insert({
        company_id: companyId,
        project_id: project!.id,
        phase_id: phases[phase]!,
        user_id: userId,
        started_at: s,
        ended_at: e,
        note: `C19-TIME-NOTE ${label}`,
        source: 'manual',
        created_by: userId,
      })
      expect(te, te?.message).toBeNull()
    }
    for (const [kind, caption] of [
      ['progress', `Starter strip ${label}`],
      ['issue', `C19-ISSUE-PHOTO ${label}`],
    ] as const) {
      const s = await startPhotoSession(admin, {
        companyId,
        projectId: project!.id,
        actorId: userId,
        input: { phaseId: phases.Siding!, kind, notes: null, weatherNote: null },
      })
      if (!s.ok) throw new Error(s.error)
      const photo = jpeg(kind === 'issue' ? 2 : 1)
      const parsed = parseUploadInput({
        client_upload_id: randomUUID(),
        photo: dataUrl(photo),
        thumbnail: dataUrl(jpeg(9)),
        sha256: sha(photo),
        captured_at: new Date(Date.now() - 120_000).toISOString(),
        caption,
      })
      if (!parsed.ok) throw new Error(parsed.error)
      const up = await uploadPhoto(admin, {
        companyId,
        actorId: userId,
        sessionId: s.session.id,
        input: parsed.input,
      })
      if (!up.ok) throw new Error(up.error)
    }
    return { companyId, projectId: project!.id, userId, phases }
  }

  beforeAll(async () => {
    t.A = await seed('A')
    t.B = await seed('B')
    const A = t.A

    // Estimate → issued → rendered → opened → signed.
    const { data: est } = await admin
      .from('estimate')
      .insert({
        company_id: A.companyId,
        project_id: A.projectId,
        version: 1,
        tax_rate_bp: 0,
        title: 'Re-side',
        internal_notes: 'C19-ESTIMATE-NOTE',
      })
      .select()
      .single()
    await admin.from('estimate_line').insert({
      company_id: A.companyId,
      estimate_id: est!.id,
      sort_order: 0,
      description: 'Vinyl siding installed',
      group_label: 'Siding',
      quantity: 10,
      unit: 'sq',
      unit_price_cents: 61_500,
      unit_cost_cents: 33_333,
      taxable: false,
      kind: 'material',
    })
    const { data: rows } = await admin.from('estimate_line').select('*').eq('estimate_id', est!.id)
    const fresh = (await admin.from('estimate').select('*').eq('id', est!.id).single()).data!
    const snap = snapshot(rows!.map(rowToDraft), termsOf(fresh))
    const issue = await admin.rpc('issue_estimate', {
      p_estimate_id: est!.id,
      p_company_id: A.companyId,
      p_detail_level: 'itemized',
      p_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      p_totals: asJson(snap.totalsJson),
      p_profit: asJson(snap.profitJson),
    })
    expect(issue.error, issue.error?.message).toBeNull()
    const gen = await generateEstimateDocument(admin, {
      companyId: A.companyId,
      estimateId: est!.id,
      actorId: A.userId,
    })
    if (!gen.ok) throw new Error(gen.error)
    const { rawToken } = await createShareLink(admin, {
      companyId: A.companyId,
      documentId: gen.document.id,
    })
    await recordShareLinkView(admin, rawToken, ACCESS)
    await recordShareLinkView(admin, rawToken, ACCESS)
    await sign(A.companyId, gen.document.id)
    facts.estimateTotal = (
      await admin.from('estimate').select('total_cents').eq('id', est!.id).single()
    ).data!.total_cents

    // A signed change order.
    const c = await createChangeOrder(admin, {
      companyId: A.companyId,
      projectId: A.projectId,
      actorId: A.userId,
      title: 'Rotted sheathing',
    })
    if (!c.ok) throw new Error(c.error)
    const s = await saveChangeOrderDraft(admin, {
      companyId: A.companyId,
      id: c.changeOrder.id,
      actorId: A.userId,
      fields: {},
      lines: [
        {
          description: 'OSB sheet',
          quantity: 4,
          unit: 'ea',
          unit_price_cents: 9_500,
          taxable: false,
          kind: 'material',
          catalog_item_id: null,
          unit_cost_cents: 4_100,
          group_label: null,
        },
      ],
    })
    if (!s.ok) throw new Error(s.error)
    const ci = await issueChangeOrder(admin, {
      companyId: A.companyId,
      id: c.changeOrder.id,
      actorId: A.userId,
    })
    if (!ci.ok) throw new Error(ci.error)
    await sign(A.companyId, ci.document!.id)
    facts.coTotal = (
      await admin.from('change_order').select('total_cents').eq('id', c.changeOrder.id).single()
    ).data!.total_cents

    // An issued deposit invoice with a recorded check against it.
    const d = await createInvoiceDraft(admin, {
      companyId: A.companyId,
      projectId: A.projectId,
      actorId: A.userId,
      request: {
        kind: 'standalone',
        title: 'Materials deposit',
        lines: [{ description: 'Deposit', amount_cents: 200_000 }],
      },
    })
    if (!d.ok) throw new Error(d.error)
    const inv = await issueInvoice(admin, {
      companyId: A.companyId,
      id: d.invoice.id,
      actorId: A.userId,
    })
    if (!inv.ok) throw new Error(inv.error)
    facts.invoiceTotal = inv.invoice.total_cents
    const pay = await recordOfflinePayment(admin, {
      companyId: A.companyId,
      invoiceId: inv.invoice.id,
      actorId: A.userId,
      method: 'check',
      amountCents: 75_000,
      reference: 'Check #1919',
      receivedOn: '2026-12-11',
    })
    if (!pay.ok) throw new Error(pay.error)
    facts.paid = 75_000
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (label: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const seeded = Object.values(t).filter(Boolean) as Tenant[]
    if (exportPaths.length)
      fail('packet-exports', await admin.storage.from(PACKET_EXPORTS_BUCKET).remove(exportPaths))
    const docPaths: string[] = []
    const photoPaths: string[] = []
    const sigPaths: string[] = []
    for (const s of seeded) {
      const { data: pk } = await admin
        .from('document')
        .select('storage_path')
        .eq('company_id', s.companyId)
        .eq('kind', 'evidence_packet')
      for (const d of pk ?? []) docPaths.push(d.storage_path)
      fail(
        'purge_evidence_packets',
        await admin.rpc('purge_evidence_packets', { p_project_id: s.projectId }),
      )
      const { data: ph } = await admin
        .from('photo')
        .select('storage_path, thumbnail_path')
        .eq('company_id', s.companyId)
      for (const p of ph ?? []) photoPaths.push(p.storage_path, p.thumbnail_path)
      fail(
        'purge_project_photos',
        await admin.rpc('purge_project_photos', { p_project_id: s.projectId }),
      )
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
      const { data: sigs } = await admin
        .from('signature')
        .select('signature_image_path')
        .eq('company_id', s.companyId)
      for (const g of sigs ?? []) if (g.signature_image_path) sigPaths.push(g.signature_image_path)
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
      fail(
        'purge_project_phases',
        await admin.rpc('purge_project_phases', { p_project_id: s.projectId }),
      )
      fail(
        'checklist',
        await admin.from('photo_checklist_item').delete().eq('company_id', s.companyId),
      )
      fail('templates', await admin.from('phase_template').delete().eq('company_id', s.companyId))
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
      for (const table of [
        'document_counter',
        'project',
        'property',
        'client',
        'app_user',
      ] as const)
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
    }
    for (const [bucket, list] of [
      ['documents', docPaths],
      [PROJECT_PHOTOS_BUCKET, photoPaths],
      ['signatures', sigPaths],
    ] as const)
      if (list.length) fail(bucket, await admin.storage.from(bucket).remove([...new Set(list)]))
    for (const id of userIds) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of seeded) {
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[packet-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  const made: Record<string, { packetId: string; documentId: string; text: string }> = {}

  async function make(key: string, request: Parameters<typeof generatePacket>[1]['request']) {
    const A = t.A!
    const out = await generatePacket(admin, {
      companyId: A.companyId,
      projectId: A.projectId,
      actorId: A.userId,
      actorEmail: `${TAG}-A@example.com`,
      request,
    })
    if (!out.ok) throw new Error(out.error)
    const stored = await loadVerifiedDocumentBytes(admin, out.document)
    expect(stored.ok).toBe(true)
    if (!stored.ok) throw new Error(stored.error)
    made[key] = {
      packetId: out.packet.id,
      documentId: out.document.id,
      text: await pdfStrings(stored.bytes),
    }
    return out
  }

  describe('a client copy of the whole job', () => {
    it('is stored as a numbered document whose bytes match its SHA-256', async () => {
      const out = await make('client', {
        scope: 'project',
        fromDate: null,
        toDate: null,
        phaseId: null,
        includeInternal: false,
      })
      expect(out.document.kind).toBe('evidence_packet')
      expect(out.document.number_text).toMatch(/^PKT-\d{4,}$/)
      const { data: row } = await admin
        .from('evidence_packet')
        .select('document_id')
        .eq('id', out.packet.id)
        .single()
      expect(row!.document_id).toBe(out.document.id)
    })

    it('has every section with the right figures', () => {
      const text = made.client!.text
      for (const title of [
        'Contract history',
        'Signature certificates',
        'Payment ledger',
        'Phase record',
        'Photo record',
        'Access log',
      ])
        expect(text).toContain(title)
      expect(text).toContain(money(facts.estimateTotal! + facts.coTotal!))
      expect(text).toContain('Current contract total')
      expect(text).toContain('Rotted sheathing')
      expect(text).toContain(`Approved, signed`)
      // Ledger: one invoice, one check, the balance as of now.
      expect(text).toContain('Check (Check #1919)')
      expect(text).toContain(money(facts.invoiceTotal! - facts.paid!))
      // Hours: 3h Demo against 6h, 5h Siding against 20h.
      expect(text).toContain('3.00 h')
      expect(text).toContain('5.00 h')
      expect(text).toContain('8.00 h logged')
      // Two signatures (estimate + change order), two opens of the estimate link.
      expect(text).toContain('2 signatures')
      expect(text).toContain('Times opened')
      expect(text).toMatch(/2 views of \d documents?/)
      // Only the progress photo: the issue photo is internal-only by default.
      expect(text).toContain('1 photo')
      expect(text).toContain('Starter strip A')
    })

    it('shows nothing from tenant B and no internal field', () => {
      const text = made.client!.text
      expect(text).not.toContain('Starter strip B')
      expect(text).not.toContain(' B LLC')
      for (const s of SECRETS) expect(text, s).not.toContain(s)
      expect(text).not.toContain('$333.33') // the line's unit cost
      expect(text).toContain('CLIENT COPY')
    })
  })

  describe('the internal record', () => {
    it('differs from the client copy by exactly the internal fields', async () => {
      await make('internal', {
        scope: 'project',
        fromDate: null,
        toDate: null,
        phaseId: null,
        includeInternal: true,
      })
      const text = made.internal!.text
      for (const s of SECRETS)
        expect(text.replace(/\n/g, ' '), s).toContain(
          `${s} A`.replace('C19-ESTIMATE-NOTE A', 'C19-ESTIMATE-NOTE'),
        )
      expect(text).toContain('$333.33')
      expect(text).toContain('INTERNAL RECORD')
      expect(text).toContain('2 photos')
      for (const s of SECRETS) expect(text, s).not.toContain(`${s} B`)
    })
  })

  describe('regeneration and integrity', () => {
    it('regenerates to the identical bytes', async () => {
      for (const key of ['client', 'internal']) {
        const found = await loadPacket(admin, t.A!.companyId, made[key]!.packetId)
        const v = await verifyPacket(admin, found!.packet, found!.document)
        expect(v.storedMatches).toBe(true)
        expect(v.regeneratedSha256).toBe(v.storedSha256)
      }
    })

    it('a packet row cannot be edited or deleted', async () => {
      const upd = await admin
        .from('evidence_packet')
        .update({ include_internal: true })
        .eq('id', made.client!.packetId)
      expect(upd.error?.code).toBe('42501')
      const del = await admin.from('evidence_packet').delete().eq('id', made.client!.packetId)
      expect(del.error?.code).toBe('42501')
    })

    it('the ZIP holds the PDF, the photos it shows and a manifest', async () => {
      const found = await loadPacket(admin, t.A!.companyId, made.client!.packetId)
      const z = await buildPacketZip(admin, found!.packet, found!.document)
      if (!z.ok) throw new Error(z.error)
      const { data: objects } = await admin.storage
        .from(PACKET_EXPORTS_BUCKET)
        .list(`${t.A!.companyId}/${t.A!.projectId}`)
      for (const o of objects ?? [])
        exportPaths.push(`${t.A!.companyId}/${t.A!.projectId}/${o.name}`)
      const res = await fetch(z.url)
      expect(res.ok).toBe(true)
      const bytes = new Uint8Array(await res.arrayBuffer())
      const view = new DataView(bytes.buffer)
      expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50)
      expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(3) // pdf + 1 photo + manifest
      const s = Buffer.from(bytes).toString('latin1')
      expect(s).toContain('manifest.txt')
      expect(s).not.toContain('DOES NOT MATCH')
    })
  })

  describe('scope and tenancy', () => {
    it('a phase packet covers that phase only', async () => {
      await make('phase', {
        scope: 'phase',
        fromDate: null,
        toDate: null,
        phaseId: t.A!.phases.Demo!,
        includeInternal: false,
      })
      const text = made.phase!.text
      expect(text).toContain('3.00 h logged')
      expect(text).toContain('0 photos')
      expect(text).toContain(money(facts.estimateTotal! + facts.coTotal!))
    })

    it("refuses another company's phase, and another company's project", async () => {
      const A = t.A!
      const bad = await generatePacket(admin, {
        companyId: A.companyId,
        projectId: A.projectId,
        actorId: A.userId,
        actorEmail: 'x@example.com',
        request: {
          scope: 'phase',
          fromDate: null,
          toDate: null,
          phaseId: t.B!.phases.Demo!,
          includeInternal: false,
        },
      })
      expect(bad.ok).toBe(false)
      const cross = await generatePacket(admin, {
        companyId: t.B!.companyId,
        projectId: A.projectId,
        actorId: t.B!.userId,
        actorEmail: 'x@example.com',
        request: {
          scope: 'project',
          fromDate: null,
          toDate: null,
          phaseId: null,
          includeInternal: false,
        },
      })
      expect(cross).toMatchObject({ ok: false, status: 404 })
      expect(await loadPacket(admin, t.B!.companyId, made.client!.packetId)).toBeNull()
    })
  })
}
