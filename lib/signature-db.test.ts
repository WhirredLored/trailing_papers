/**
 * C11 acceptance against the live project — signing, immutability, tamper evidence.
 *
 * HOW TO RUN
 *   npx vitest run lib/signature-db.test.ts
 *
 * Needs credentials in .env.local like the other live suites. Without them this
 * file defines no suite and vitest reports a failed FILE — check the file count.
 *
 * Seeds BOTH tenants (CLAUDE.md). Real bytes throughout: a rendered PDF uploaded
 * to the documents bucket and recorded through record_document(), a real PNG in
 * the signatures bucket, real share links. Teardown runs in foreign-key order and
 * THROWS if anything is left behind:
 *   signatures → audit events → share links → estimates → documents (incl. signed
 *   copies) → counters/project/property/client → storage objects → user → company
 */

import { createHash, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { createShareLink, revokeShareLink } from './share-server'
import {
  SIGNATURES_BUCKET,
  acceptConsent,
  latestSignedCopy,
  lookupShareLink,
  recordReview,
  signDocument,
  verifyDocumentSignatures,
  type SigningActor,
  type DocumentShareLink,
} from './signature-server'
import { pdfPageCount } from './signature-pdf'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1.toString('base64')}`
const ACCESS = { ip: '203.0.113.42', userAgent: 'vitest C11 signer' }

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[signature-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // One signature is a dozen round trips to the live project (verify, upload,
  // RPC, render, upload, record, audit, email) — well past vitest's 5s default.
  vi.setConfig({ testTimeout: 60_000 })

  const TAG = `c11-${Date.now()}`

  interface Tenant {
    companyId: string
    projectId: string
    estimateId: string
    document: Tables<'document'>
    originalBytes: Uint8Array
    rawToken: string
    link: DocumentShareLink
  }
  const tenants: Partial<Record<'A' | 'B', Tenant>> = {}
  const extraLinkIds: string[] = []
  let ownerUserId: string | undefined

  async function renderOriginal(label: string, pages: number): Promise<Uint8Array> {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (let i = 0; i < pages; i++) {
      doc
        .addPage([612, 792])
        .drawText(`${TAG} ${label} issued page ${i + 1}`, { x: 72, y: 700, size: 12, font })
    }
    const when = new Date('2026-11-20T12:00:00Z')
    doc.setCreationDate(when)
    doc.setModificationDate(when)
    return doc.save({ useObjectStreams: false })
  }

  async function seed(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company, error: cErr } = await admin
      .from('company')
      .insert({
        name: `${TAG}-${label}`,
        legal_name: `${TAG} ${label} Contracting LLC`,
        email: `owner-${label}@example.com`,
      })
      .select()
      .single()
    expect(cErr, cErr?.message).toBeNull()
    const companyId = company!.id

    const { data: client } = await admin
      .from('client')
      .insert({
        company_id: companyId,
        name: `${TAG} ${label} Homeowner`,
        emails: [`client-${label}@example.com`],
      })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: companyId,
        client_id: client!.id,
        address_line1: '1 Test Rd',
        city: 'Albany',
        state: 'NY',
        zip: '12207',
      })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({
        company_id: companyId,
        property_id: property!.id,
        title: `${TAG} ${label} siding`,
        status: 'estimating',
      })
      .select()
      .single()
    const { data: estimate, error: eErr } = await admin
      .from('estimate')
      .insert({
        company_id: companyId,
        project_id: project!.id,
        version: 1,
        status: 'issued',
        issued_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
        total_cents: 1234567,
      })
      .select()
      .single()
    expect(eErr, eErr?.message).toBeNull()

    // A real stored document, recorded through the production path.
    const { data: number } = await admin.rpc('allocate_document_number', {
      p_company_id: companyId,
      p_kind: 'estimate',
    })
    const { data: numberText } = await admin.rpc('document_number_text', {
      p_kind: 'estimate',
      p_number: number as number,
    })
    const bytes = await renderOriginal(label, 2)
    const path = `${companyId}/estimate/${numberText}-v1.pdf`
    const up = await admin.storage
      .from('documents')
      .upload(path, bytes, { contentType: 'application/pdf', upsert: false })
    expect(up.error, up.error?.message).toBeNull()
    const { data: document, error: dErr } = await admin.rpc('record_document', {
      p_company_id: companyId,
      p_kind: 'estimate',
      p_related_id: estimate!.id,
      p_version: 1,
      p_number: number as number,
      p_storage_path: path,
      p_sha256: sha(bytes),
      p_byte_size: bytes.length,
    })
    expect(dErr, dErr?.message).toBeNull()

    const { link, rawToken } = await createShareLink(admin, {
      companyId,
      documentId: (document as unknown as Tables<'document'>).id,
    })

    return {
      companyId,
      projectId: project!.id,
      estimateId: estimate!.id,
      document: document as unknown as Tables<'document'>,
      originalBytes: bytes,
      rawToken,
      link,
    }
  }

  const clientActor = (t: Tenant): SigningActor => ({ kind: 'client', link: t.link })
  const ownerActor = (t: Tenant): SigningActor => ({
    kind: 'contractor',
    userId: ownerUserId!,
    companyId: t.companyId,
    email: 'owner-a@example.com',
  })

  /** Steps 1 and 2 for an actor; returns the session id. */
  async function consentAndReview(actor: SigningActor, documentId: string): Promise<string> {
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
        msOnDocument: 4200,
      },
    })
    if (!review.ok) throw new Error(review.error)
    return consent.sessionId
  }

  beforeAll(async () => {
    tenants.A = await seed('A')
    tenants.B = await seed('B')

    const { data: user, error } = await admin.auth.admin.createUser({
      email: `${TAG}-owner@example.com`,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: tenants.A.companyId, role: 'owner' },
    })
    expect(error, error?.message).toBeNull()
    ownerUserId = user.user?.id
  })

  afterAll(async () => {
    const failures: string[] = []
    const seeded = Object.values(tenants).filter(Boolean) as Tenant[]
    const documentPaths: string[] = []
    const imagePaths: string[] = []

    for (const t of seeded) {
      const { data: sigs } = await admin
        .from('signature')
        .select('signature_image_path')
        .eq('company_id', t.companyId)
      for (const s of sigs ?? [])
        if (s.signature_image_path) imagePaths.push(s.signature_image_path)
      const { data: docs } = await admin
        .from('document')
        .select('id, storage_path')
        .eq('company_id', t.companyId)
      for (const d of docs ?? []) documentPaths.push(d.storage_path)

      const purgedSigs = await admin.rpc('purge_signatures', { p_document_id: t.document.id })
      if (purgedSigs.error) failures.push(`purge_signatures: ${purgedSigs.error.message}`)
      const purgedAudit = await admin.rpc('purge_company_audit', { p_company_id: t.companyId })
      if (purgedAudit.error) failures.push(`purge_company_audit: ${purgedAudit.error.message}`)
    }

    for (const linkId of [...seeded.map((t) => t.link.id), ...extraLinkIds]) {
      const r = await admin.rpc('purge_share_link', { p_share_link_id: linkId })
      if (r.error) failures.push(`purge_share_link(${linkId}): ${r.error.message}`)
    }

    for (const t of seeded) {
      const retired = await admin
        .from('estimate')
        .update({ deleted_at: new Date().toISOString() })
        .eq('company_id', t.companyId)
      if (retired.error) failures.push(`retire estimate: ${retired.error.message}`)
      const del = await admin.from('estimate').delete().eq('company_id', t.companyId)
      if (del.error) failures.push(`estimate: ${del.error.message}`)

      const { data: docs } = await admin.from('document').select('id').eq('company_id', t.companyId)
      for (const d of docs ?? []) {
        const r = await admin.rpc('purge_document', { p_document_id: d.id })
        if (r.error) failures.push(`purge_document(${d.id}): ${r.error.message}`)
        else if (r.data === 0) failures.push(`purge_document(${d.id}): matched no row`)
      }
      for (const table of ['document_counter', 'project', 'property', 'client'] as const) {
        const { error } = await admin.from(table).delete().eq('company_id', t.companyId)
        if (error) failures.push(`${table}: ${error.message}`)
      }
    }

    for (const [bucket, paths] of [
      ['documents', documentPaths],
      [SIGNATURES_BUCKET, imagePaths],
    ] as const) {
      if (paths.length === 0) continue
      const { error } = await admin.storage.from(bucket).remove(paths)
      if (error) failures.push(`storage ${bucket}: ${error.message}`)
    }

    if (ownerUserId) {
      const { error } = await admin.auth.admin.deleteUser(ownerUserId)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const t of seeded) {
      const { error } = await admin.from('company').delete().eq('id', t.companyId)
      if (error) failures.push(`company: ${error.message}`)
    }

    // Verify, don't assume.
    for (const t of seeded) {
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', t.companyId)
      if (count) failures.push(`company ${t.companyId} still exists`)
    }

    if (failures.length > 0) {
      throw new Error(
        `[signature-db.test] teardown left fixtures behind:\n  ${failures.join('\n  ')}`,
      )
    }
  })

  describe('step enforcement', () => {
    it('refuses to sign without consent', async () => {
      const t = tenants.A!
      const r = await signDocument(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: randomUUID(),
          signerName: 'Pat',
          signerEmail: 'pat@example.com',
          method: 'typed',
          typedName: 'Pat',
        },
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatch(/consent/i)
    })

    it('refuses a client review that did not reach the end', async () => {
      const t = tenants.A!
      const consent = await acceptConsent(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
      })
      expect(consent.ok).toBe(true)
      const review = await recordReview(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
        review: {
          sessionId: consent.ok ? consent.sessionId : '',
          scrolledToEnd: false,
          maxScrollPercent: 40,
          msOnDocument: 900,
        },
      })
      expect(review.ok).toBe(false)
    })

    it('refuses to sign after consent but before review', async () => {
      const t = tenants.A!
      const consent = await acceptConsent(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
      })
      const r = await signDocument(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: consent.ok ? consent.sessionId : '',
          signerName: 'Pat',
          signerEmail: 'pat@example.com',
          method: 'typed',
          typedName: 'Pat',
        },
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatch(/review/i)
    })

    it("refuses another company's link presenting this company's session", async () => {
      const a = tenants.A!
      const b = tenants.B!
      const consent = await acceptConsent(admin, {
        actor: clientActor(a),
        documentId: a.document.id,
        access: ACCESS,
      })
      const r = await recordReview(admin, {
        actor: clientActor(b),
        documentId: a.document.id,
        access: ACCESS,
        review: {
          sessionId: consent.ok ? consent.sessionId : '',
          scrolledToEnd: true,
          maxScrollPercent: 100,
          msOnDocument: 1,
        },
      })
      expect(r.ok).toBe(false)
    })

    it('refuses a countersignature before the client has signed', async () => {
      const t = tenants.A!
      const session = await consentAndReview(ownerActor(t), t.document.id)
      const r = await signDocument(admin, {
        actor: ownerActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: session,
          signerName: 'Sam Owner',
          signerEmail: 'owner-a@example.com',
          method: 'typed',
          typedName: 'Sam Owner',
        },
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatch(/client signature first/i)
    })
  })

  describe('client signature', () => {
    let signature: Tables<'signature'>

    it('records the signature, the approval and the signed copy', async () => {
      const t = tenants.A!
      const session = await consentAndReview(clientActor(t), t.document.id)
      const r = await signDocument(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: session,
          signerName: '  Pat Client ',
          signerEmail: 'Pat@Example.com',
          method: 'drawn',
          imageDataUrl: PNG_DATA_URL,
          tzOffsetMinutes: -300,
          timeZone: 'America/New_York',
        },
      })
      if (!r.ok) throw new Error(r.error)
      signature = r.signature
      expect(signature.signer_name).toBe('Pat Client')
      expect(signature.signer_email).toBe('pat@example.com')
      expect(signature.signer_role).toBe('client')
      expect(String(signature.ip)).toBe('203.0.113.42')
      expect(signature.signature_image_path).toMatch(new RegExp(`^${t.companyId}/`))
      expect(r.signedCopyError).toBeNull()
      expect(r.signedCopy?.kind).toBe('signed_copy')
      // Email provider credentials are not set in this environment — recorded, not thrown.
      expect(['sent', 'not_configured', 'failed']).toContain(r.email.status)
    })

    it('stores the hash of the document exactly as it was at signing', async () => {
      const t = tenants.A!
      expect(signature.document_sha256).toBe(t.document.sha256)
      const { data: file } = await admin.storage.from('documents').download(t.document.storage_path)
      expect(sha(new Uint8Array(await file!.arrayBuffer()))).toBe(signature.document_sha256)
    })

    it('approves the estimate and advances the project', async () => {
      const t = tenants.A!
      const { data: estimate } = await admin
        .from('estimate')
        .select('status')
        .eq('id', t.estimateId)
        .single()
      const { data: project } = await admin
        .from('project')
        .select('status')
        .eq('id', t.projectId)
        .single()
      expect(estimate!.status).toBe('approved')
      expect(project!.status).toBe('approved')
    })

    it('audit-logs every step', async () => {
      const t = tenants.A!
      const { data: events } = await admin
        .from('audit_event')
        .select('action')
        .eq('company_id', t.companyId)
      const actions = new Set((events ?? []).map((e) => e.action))
      for (const action of [
        'signing.consent_accepted',
        'signing.document_reviewed',
        'signature.signed',
        'estimate.approved',
        'project.status_changed',
        'document.signed_copy_generated',
      ]) {
        expect(actions, action).toContain(action)
      }
      expect([...actions].some((a) => a.startsWith('email.'))).toBe(true)
    })

    it('stores a signed copy = original pages + one certificate page, hash-verified', async () => {
      const t = tenants.A!
      const copy = await latestSignedCopy(admin, t.companyId, t.document.id)
      expect(copy?.version).toBe(1)
      const { data: file } = await admin.storage.from('documents').download(copy!.storage_path)
      const bytes = new Uint8Array(await file!.arrayBuffer())
      expect(sha(bytes)).toBe(copy!.sha256)
      expect(await pdfPageCount(bytes)).toBe((await pdfPageCount(t.originalBytes)) + 1)
    })

    it('cannot be signed twice — by the flow or by a direct insert', async () => {
      const t = tenants.A!
      const session = await consentAndReview(clientActor(t), t.document.id).catch(() => null)
      if (session) {
        const r = await signDocument(admin, {
          actor: clientActor(t),
          documentId: t.document.id,
          access: ACCESS,
          input: {
            sessionId: session,
            signerName: 'Second',
            signerEmail: 'second@example.com',
            method: 'typed',
            typedName: 'Second',
          },
        })
        expect(r.ok).toBe(false)
      }

      const { error } = await admin.from('signature').insert({
        company_id: t.companyId,
        document_id: t.document.id,
        share_link_id: t.link.id,
        signer_name: 'Duplicate',
        signer_email: 'dup@example.com',
        signer_role: 'client',
        method: 'typed',
        typed_name: 'Duplicate',
        consent_shown_version: 'x',
        consent_accepted_at: new Date(Date.now() - 3600_000).toISOString(),
        intent_statement_version: 'x',
        document_sha256: t.document.sha256,
      })
      expect(error?.code).toBe('23505')
    })

    it('rejects update and delete at the database level, even for the service role', async () => {
      const upd = await admin
        .from('signature')
        .update({ signer_name: 'Changed' })
        .eq('id', signature.id)
      expect(upd.error?.message).toMatch(/immutable/i)
      const del = await admin.from('signature').delete().eq('id', signature.id)
      expect(del.error?.message).toMatch(/cannot be deleted/i)
      const { data } = await admin
        .from('signature')
        .select('signer_name')
        .eq('id', signature.id)
        .single()
      expect(data!.signer_name).toBe('Pat Client')
    })

    it('rejects update and delete of the audit log', async () => {
      const t = tenants.A!
      const { data: event } = await admin
        .from('audit_event')
        .select('id')
        .eq('company_id', t.companyId)
        .limit(1)
        .single()
      const upd = await admin.from('audit_event').update({ action: 'tampered' }).eq('id', event!.id)
      expect(upd.error?.message).toMatch(/immutable/i)
      const del = await admin.from('audit_event').delete().eq('id', event!.id)
      expect(del.error?.message).toMatch(/cannot be deleted/i)
    })
  })

  describe('countersignature', () => {
    it('produces the fully executed copy with both certificates', async () => {
      const t = tenants.A!
      const session = await consentAndReview(ownerActor(t), t.document.id)
      const r = await signDocument(admin, {
        actor: ownerActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: session,
          signerName: 'Sam Owner',
          signerEmail: 'owner-a@example.com',
          method: 'typed',
          typedName: 'Sam Owner',
        },
      })
      if (!r.ok) throw new Error(r.error)
      expect(r.signature.signer_role).toBe('contractor')
      expect(r.signature.signer_user_id).toBe(ownerUserId)
      expect(r.signedCopy?.version).toBe(2)

      const { data: file } = await admin.storage
        .from('documents')
        .download(r.signedCopy!.storage_path)
      expect(await pdfPageCount(new Uint8Array(await file!.arrayBuffer()))).toBe(
        (await pdfPageCount(t.originalBytes)) + 2,
      )

      const { data: estimate } = await admin
        .from('estimate')
        .select('status')
        .eq('id', t.estimateId)
        .single()
      expect(estimate!.status).toBe('approved')
    })

    it('reports an untampered record as verified', async () => {
      const t = tenants.A!
      const report = await verifyDocumentSignatures(admin, {
        companyId: t.companyId,
        documentId: t.document.id,
      })
      expect(report!.tampered).toBe(false)
      expect(report!.storedBytesMatch).toBe(true)
      expect(report!.signatures).toHaveLength(2)
      expect(report!.signatures.every((s) => s.recordMatches)).toBe(true)
      expect(report!.signedCopies.map((c) => c.version)).toEqual([1, 2])
    })
  })

  describe('tamper evidence', () => {
    it('detects the stored document being replaced after signing', async () => {
      const t = tenants.A!
      const altered = await renderOriginal('A-ALTERED', 2)
      const { error } = await admin.storage
        .from('documents')
        .upload(t.document.storage_path, altered, { contentType: 'application/pdf', upsert: true })
      expect(error, error?.message).toBeNull()

      const report = await verifyDocumentSignatures(admin, {
        companyId: t.companyId,
        documentId: t.document.id,
      })
      expect(report!.tampered).toBe(true)
      expect(report!.storedBytesMatch).toBe(false)
      // The frozen signature hash still matches the record — the FILE moved, and
      // the comparison against the signature's hash is what proves it.
      expect(
        report!.signatures.every((s) => s.signature.document_sha256 === t.document.sha256),
      ).toBe(true)
      expect(sha(altered)).not.toBe(t.document.sha256)
    })

    it('refuses to sign a document whose stored bytes no longer match', async () => {
      const t = tenants.B!
      await admin.storage
        .from('documents')
        .upload(t.document.storage_path, await renderOriginal('B-ALTERED', 1), {
          contentType: 'application/pdf',
          upsert: true,
        })
      const session = await consentAndReview(clientActor(t), t.document.id)
      const r = await signDocument(admin, {
        actor: clientActor(t),
        documentId: t.document.id,
        access: ACCESS,
        input: {
          sessionId: session,
          signerName: 'Bea',
          signerEmail: 'bea@example.com',
          method: 'typed',
          typedName: 'Bea',
        },
      })
      expect(r.ok).toBe(false)
      expect(!r.ok && r.error).toMatch(/could not be verified/i)

      const { data: estimate } = await admin
        .from('estimate')
        .select('status')
        .eq('id', t.estimateId)
        .single()
      expect(estimate!.status).toBe('issued')
      const { count } = await admin
        .from('signature')
        .select('id', { count: 'exact', head: true })
        .eq('document_id', t.document.id)
      expect(count).toBe(0)
    })

    it('refuses a hash the database did not record, even from the service role', async () => {
      const t = tenants.B!
      const { error } = await admin.rpc('record_signature', {
        p_company_id: t.companyId,
        p_document_id: t.document.id,
        p_share_link_id: t.link.id,
        p_signer_user_id: null as unknown as string,
        p_signer_name: 'Bea',
        p_signer_email: 'bea@example.com',
        p_signer_role: 'client',
        p_method: 'typed',
        p_signature_image_path: null as unknown as string,
        p_typed_name: 'Bea',
        p_ip: '203.0.113.1',
        p_user_agent: 'x',
        p_consent_version: 'x',
        p_consent_accepted_at: new Date(Date.now() - 3600_000).toISOString(),
        p_intent_version: 'x',
        p_document_sha256: 'b'.repeat(64),
        p_audit_json: {},
      })
      expect(error?.message).toMatch(/hash mismatch/i)
    })
  })

  describe('link state', () => {
    it('a revoked link can no longer sign', async () => {
      const t = tenants.B!
      const { link, rawToken } = await createShareLink(admin, {
        companyId: t.companyId,
        documentId: t.document.id,
      })
      extraLinkIds.push(link.id)
      const revoked = await revokeShareLink(admin, { companyId: t.companyId, linkId: link.id })
      expect(revoked.ok).toBe(true)
      expect((await lookupShareLink(admin, rawToken)).status).toBe('revoked')

      const { error } = await admin.rpc('record_signature', {
        p_company_id: t.companyId,
        p_document_id: t.document.id,
        p_share_link_id: link.id,
        p_signer_user_id: null as unknown as string,
        p_signer_name: 'Bea',
        p_signer_email: 'bea@example.com',
        p_signer_role: 'client',
        p_method: 'typed',
        p_signature_image_path: null as unknown as string,
        p_typed_name: 'Bea',
        p_ip: '203.0.113.1',
        p_user_agent: 'x',
        p_consent_version: 'x',
        p_consent_accepted_at: new Date(Date.now() - 3600_000).toISOString(),
        p_intent_version: 'x',
        p_document_sha256: t.document.sha256,
        p_audit_json: {},
      })
      expect(error?.message).toMatch(/revoked/i)
    })
  })
}
