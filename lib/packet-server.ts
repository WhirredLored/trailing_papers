import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import {
  DOCUMENTS_BUCKET,
  buildLetterhead,
  documentStoragePath,
  formatQuantity,
  loadCompanyLogo,
  loadVerifiedDocumentBytes,
  sha256Hex,
} from '@/lib/document-server'
import { certificateEntryFor, recordAuditEvent } from '@/lib/signature-server'
import { PROJECT_PHOTOS_BUCKET } from '@/lib/photo-server'
import {
  buildPacketModel,
  type AccessKind,
  type PacketInput,
  type PacketScope,
  type PacketSettings,
} from '@/lib/packet'
import { renderPacketPdf } from '@/lib/packet-pdf'
import { buildZip, type ZipEntry } from '@/lib/zip'

/**
 * C19 — the project evidence packet: load, render, store, verify, zip.
 *
 * A packet is a `document` of kind evidence_packet (PKT-####). Its settings —
 * scope, client/internal mode and the `as_of` instant — are frozen on its
 * evidence_packet row, so regenerating it reads the same records up to the same
 * instant and must produce the same bytes. If it does not, a record dated before
 * the cut-off was changed after it; the stored file's own hash is still the
 * authority (the download route checks it on every read).
 */

type Db = SupabaseClient<Database>

export const PACKET_EXPORTS_BUCKET = 'packet-exports'

export interface PacketRequest {
  scope: PacketScope
  fromDate: string | null
  toDate: string | null
  phaseId: string | null
  includeInternal: boolean
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function parsePacketRequest(
  body: Record<string, unknown>,
): { ok: true; value: PacketRequest } | { ok: false; error: string } {
  const scope = body.scope ?? 'project'
  if (scope !== 'project' && scope !== 'dates' && scope !== 'phase')
    return { ok: false, error: 'scope must be project, dates or phase.' }
  const includeInternal = body.include_internal === true
  if (scope === 'dates') {
    const from = body.from_date
    const to = body.to_date
    if (typeof from !== 'string' || typeof to !== 'string' || !DATE.test(from) || !DATE.test(to))
      return { ok: false, error: 'from_date and to_date must be YYYY-MM-DD.' }
    if (to < from) return { ok: false, error: 'to_date is before from_date.' }
    return {
      ok: true,
      value: { scope, fromDate: from, toDate: to, phaseId: null, includeInternal },
    }
  }
  if (scope === 'phase') {
    if (typeof body.phase_id !== 'string' || body.phase_id === '')
      return { ok: false, error: 'phase_id is required.' }
    return {
      ok: true,
      value: { scope, fromDate: null, toDate: null, phaseId: body.phase_id, includeInternal },
    }
  }
  return {
    ok: true,
    value: { scope, fromDate: null, toDate: null, phaseId: null, includeInternal },
  }
}

function fail(error: { message: string } | null, what: string): never {
  throw new Error(`${what}: ${error?.message ?? 'not found'}`)
}

async function download(db: Db, bucket: string, path: string | null): Promise<Uint8Array | null> {
  if (!path) return null
  const { data, error } = await db.storage.from(bucket).download(path)
  if (error || !data) return null
  return new Uint8Array(await data.arrayBuffer())
}

/** Normalise a Postgres timestamptz string to the ISO form the model compares. */
function iso(v: string): string
function iso(v: string | null): string | null
function iso(v: string | null): string | null {
  return v === null ? null : new Date(v).toISOString()
}

/** Every row the packet can show, for one project, read with the service client. */
export async function loadPacketInput(
  db: Db,
  companyId: string,
  projectId: string,
  settings: PacketSettings,
): Promise<PacketInput> {
  const { data: project, error: pe } = await db
    .from('project')
    .select('*, property:property_id ( *, client:client_id ( * ) )')
    .eq('id', projectId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (pe || !project) fail(pe, 'Project')
  const property = (
    project as unknown as {
      property: (Tables<'property'> & { client: Tables<'client'> | null }) | null
    }
  ).property
  const client = property?.client ?? null

  const { data: company, error: ce } = await db
    .from('company')
    .select('*')
    .eq('id', companyId)
    .single()
  if (ce || !company) fail(ce, 'Company')
  const letterhead = buildLetterhead(company, await loadCompanyLogo(db, company.logo_path))

  const q = async <T>(
    p: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
    what: string,
  ): Promise<T[]> => {
    const { data, error } = await p
    if (error) fail(error, what)
    return data ?? []
  }

  const [estimates, changeOrders, invoices, phases, timeEntries, sessions] = await Promise.all([
    q(
      db
        .from('estimate')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .is('deleted_at', null)
        .neq('status', 'draft'),
      'Estimates',
    ),
    q(
      db
        .from('change_order')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .neq('status', 'draft'),
      'Change orders',
    ),
    q(
      db
        .from('invoice')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .neq('status', 'draft'),
      'Invoices',
    ),
    q(
      db
        .from('phase')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .is('deleted_at', null),
      'Phases',
    ),
    q(
      db
        .from('time_entry')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .is('deleted_at', null),
      'Time entries',
    ),
    q(
      db
        .from('photo_session')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .is('deleted_at', null),
      'Photo sessions',
    ),
  ])

  const estimateIds = estimates.map((e) => e.id)
  const coIds = changeOrders.map((c) => c.id)
  const invoiceIds = invoices.map((v) => v.id)
  const sessionIds = sessions.map((s) => s.id)
  const none = ['00000000-0000-0000-0000-000000000000']
  const docIds = [
    ...estimates.map((e) => e.pdf_document_id),
    ...changeOrders.map((c) => c.pdf_document_id),
  ].filter((x): x is string => !!x)

  const [estimateLines, coLines, payments, photos, documents, users] = await Promise.all([
    q(
      db
        .from('estimate_line')
        .select('*')
        .in('estimate_id', estimateIds.length ? estimateIds : none)
        .order('sort_order'),
      'Estimate lines',
    ),
    q(
      db
        .from('change_order_line')
        .select('*')
        .in('change_order_id', coIds.length ? coIds : none)
        .order('sort_order'),
      'Change order lines',
    ),
    q(
      db
        .from('payment')
        .select('*')
        .eq('company_id', companyId)
        .in('invoice_id', invoiceIds.length ? invoiceIds : none),
      'Payments',
    ),
    q(
      db
        .from('photo')
        .select('*')
        .eq('company_id', companyId)
        .in('session_id', sessionIds.length ? sessionIds : none)
        .is('deleted_at', null),
      'Photos',
    ),
    q(
      db
        .from('document')
        .select('*')
        .eq('company_id', companyId)
        .in('id', docIds.length ? docIds : none),
      'Documents',
    ),
    q(db.from('app_user').select('id, full_name').eq('company_id', companyId), 'Users'),
  ])
  const paymentIds = payments.map((p) => p.id)
  const docById = new Map(documents.map((d) => [d.id, d]))
  const [refunds, signatures, links] = await Promise.all([
    q(
      db
        .from('payment_refund')
        .select('*')
        .eq('company_id', companyId)
        .in('payment_id', paymentIds.length ? paymentIds : none),
      'Refunds',
    ),
    q(
      db
        .from('signature')
        .select('*')
        .eq('company_id', companyId)
        .in('document_id', docIds.length ? docIds : none),
      'Signatures',
    ),
    q(
      db
        .from('share_link')
        .select('*')
        .eq('company_id', companyId)
        .in('document_id', docIds.length ? docIds : none),
      'Share links',
    ),
  ])
  const linkIds = links.map((l) => l.id)
  const views = await q(
    db
      .from('share_link_access')
      .select('*')
      .eq('company_id', companyId)
      .in('share_link_id', linkIds.length ? linkIds : none),
    'Link views',
  )

  const userName = new Map(users.map((u) => [u.id, u.full_name ?? 'Team member']))
  const sigById = new Map(signatures.map((s) => [s.id, s]))
  const invById = new Map(invoices.map((v) => [v.id, v]))
  const sessionById = new Map(sessions.map((s) => [s.id, s]))
  const asOf = settings.asOfISO

  // Thumbnails only for photos that can appear (the model applies the same rules).
  const thumbs = new Map<string, Uint8Array | null>()
  await Promise.all(
    photos
      .filter((p) => iso(p.captured_at) <= asOf && (settings.includeInternal || !p.internal_only))
      .map(async (p) =>
        thumbs.set(p.id, await download(db, PROJECT_PHOTOS_BUCKET, p.thumbnail_path)),
      ),
  )

  const docNumber = (id: string | null) => (id ? (docById.get(id)?.number_text ?? null) : null)
  const docSha = (id: string | null) => (id ? (docById.get(id)?.sha256 ?? null) : null)

  const access: PacketInput['access'] = []
  for (const l of links) {
    const n = docNumber(l.document_id)
    if (!n) continue
    access.push({
      documentNumberText: n,
      kind: 'link_created',
      at: iso(l.created_at),
      ip: null,
      userAgent: null,
      who: null,
    })
    if (l.revoked_at)
      access.push({
        documentNumberText: n,
        kind: 'link_revoked',
        at: iso(l.revoked_at),
        ip: null,
        userAgent: null,
        who: null,
      })
    for (const v of views.filter((x) => x.share_link_id === l.id))
      access.push({
        documentNumberText: n,
        kind: 'viewed' as AccessKind,
        at: iso(v.viewed_at),
        ip: v.ip === null ? null : String(v.ip),
        userAgent: v.user_agent,
        who: null,
      })
  }
  for (const s of signatures) {
    const n = docNumber(s.document_id)
    if (n && s.signer_role === 'client')
      access.push({
        documentNumberText: n,
        kind: 'signed',
        at: iso(s.signed_at),
        ip: s.ip === null ? null : String(s.ip),
        userAgent: s.user_agent,
        who: s.signer_name,
      })
  }

  return {
    settings,
    letterhead,
    project: { title: project.title, status: project.status, scopeSummary: project.scope_summary },
    client: {
      name: client?.name ?? 'Client',
      companyName: client?.company_name ?? null,
      emails: (client?.emails as string[] | null) ?? [],
      phones: (client?.phones as string[] | null) ?? [],
      notes: client?.notes ?? null,
    },
    property: {
      lines: property
        ? [
            property.address_line1,
            property.address_line2,
            [property.city, property.state].filter(Boolean).join(', ') +
              (property.zip ? ` ${property.zip}` : ''),
          ].filter((x): x is string => !!x && x.trim() !== '')
        : [],
      notes: property?.notes ?? null,
      accessNotes: property?.access_notes ?? null,
    },
    estimates: estimates
      .filter((e) => e.issued_at)
      .map((e) => ({
        id: e.id,
        version: e.version,
        title: e.title ?? 'Estimate',
        status: e.status,
        issuedAt: iso(e.issued_at as string),
        expiresAt: e.expires_at ? `${String(e.expires_at).slice(0, 10)}T23:59:59.999Z` : null,
        revisedFromId: e.revised_from_estimate_id,
        totalCents: e.total_cents,
        subtotalCents: e.subtotal_cents,
        discountCents: e.discount_cents,
        taxCents: e.tax_cents,
        estimatedCostCents: e.estimated_cost_cents ?? 0,
        marginCents: e.margin_cents ?? 0,
        marginBp: e.margin_bp ?? 0,
        internalNotes: e.internal_notes,
        documentNumberText: docNumber(e.pdf_document_id),
        documentSha256: docSha(e.pdf_document_id),
        lines: estimateLines
          .filter((l) => l.estimate_id === e.id)
          .map((l) => ({
            description: l.description,
            quantity: formatQuantity(Number(l.quantity)),
            unit: l.unit,
            unitPriceCents: l.unit_price_cents,
            unitCostCents: l.unit_cost_cents ?? 0,
            amountCents: Math.round(Number(l.quantity) * l.unit_price_cents),
            isOptional: l.is_optional,
            isSelected: l.is_selected,
          })),
      })),
    changeOrders: changeOrders
      .filter((c) => c.issued_at)
      .map((c) => ({
        id: c.id,
        numberText: docNumber(c.pdf_document_id) ?? `CO #${c.number}`,
        title: c.title,
        reason: c.reason,
        description: c.description,
        issuedAt: iso(c.issued_at as string),
        signedAt: c.client_signature_id
          ? iso(sigById.get(c.client_signature_id)?.signed_at ?? null)
          : null,
        declinedAt: iso(c.declined_at),
        voidedAt: iso(c.voided_at),
        voidReason: c.void_reason,
        totalCents: c.total_cents,
        scheduleImpactDays: c.schedule_impact_days,
        documentNumberText: docNumber(c.pdf_document_id),
        documentSha256: docSha(c.pdf_document_id),
        lines: coLines
          .filter((l) => l.change_order_id === c.id)
          .map((l) => ({
            description: l.description,
            quantity: formatQuantity(Number(l.quantity)),
            unit: l.unit,
            unitPriceCents: l.unit_price_cents,
            unitCostCents: l.unit_cost_cents ?? 0,
          })),
      })),
    signatures: await Promise.all(
      signatures.map(async (s) => ({
        entry: { ...(await certificateEntryFor(db, s)), signedAtISO: iso(s.signed_at) },
        sourceNumberText: docNumber(s.document_id) ?? 'Document',
        sourceSha256: docSha(s.document_id) ?? s.document_sha256,
      })),
    ),
    invoices: invoices
      .filter((v) => v.issued_at)
      .map((v) => ({
        id: v.id,
        numberText: v.number_text ?? `INV #${v.number}`,
        kind: v.kind,
        title: v.title,
        status: v.status,
        issuedAt: iso(v.issued_at as string),
        issueDate: String(v.issue_date),
        dueDate: String(v.due_date),
        totalCents: v.total_cents,
        amountPaidCents: v.amount_paid_cents,
        creditedCents: v.credited_cents,
        balanceCents: v.balance_cents ?? 0,
        creditsNumberText: v.credits_invoice_id
          ? (invById.get(v.credits_invoice_id)?.number_text ?? null)
          : null,
        voidedAt: iso(v.voided_at),
        writtenOffAt: iso(v.written_off_at),
      })),
    payments: payments.map((p) => ({
      id: p.id,
      invoiceId: p.invoice_id,
      invoiceNumberText: invById.get(p.invoice_id)?.number_text ?? '-',
      method: p.method,
      status: p.status,
      amountCents: p.amount_cents,
      feeCents: p.fee_cents ?? 0,
      netCents: p.net_cents,
      paidAt: iso(p.paid_at ?? (p.received_on ? `${p.received_on}T12:00:00Z` : p.created_at)),
      reference: p.reference,
      refunds: refunds
        .filter((r) => r.payment_id === p.id)
        .map((r) => ({
          amountCents: r.amount_cents,
          reason: r.reason,
          status: r.status,
          createdAt: iso(r.created_at),
        })),
    })),
    phases: phases.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      sortOrder: p.sort_order,
      estimatedHours: p.estimated_hours === null ? null : Number(p.estimated_hours),
      notes: p.notes,
      completedAt: iso(p.completed_at),
    })),
    timeEntries: timeEntries.map((t) => ({
      id: t.id,
      phaseId: t.phase_id,
      userName: userName.get(t.user_id) ?? 'Team member',
      startedAt: iso(t.started_at),
      endedAt: iso(t.ended_at),
      note: t.note,
    })),
    photos: photos.map((p) => {
      const s = sessionById.get(p.session_id)
      return {
        id: p.id,
        phaseId: s?.phase_id ?? '',
        sessionId: p.session_id,
        sessionKind: s?.kind ?? 'progress',
        sessionNotes: s?.notes ?? null,
        capturedAt: iso(p.captured_at),
        caption: p.caption,
        checklistLabel: p.checklist_label,
        internalOnly: p.internal_only,
        sha256: p.sha256,
        lat: p.device_lat === null ? null : Number(p.device_lat),
        lon: p.device_lon === null ? null : Number(p.device_lon),
        thumbnail: thumbs.get(p.id) ?? null,
      }
    }),
    access,
  }
}

async function renderFor(
  db: Db,
  packet: Tables<'evidence_packet'>,
  numberText: string,
): Promise<Uint8Array> {
  const settings: PacketSettings = {
    numberText,
    scope: packet.scope,
    fromDate: packet.from_date,
    toDate: packet.to_date,
    phaseId: packet.phase_id,
    includeInternal: packet.include_internal,
    asOfISO: iso(packet.as_of),
  }
  const input = await loadPacketInput(db, packet.company_id, packet.project_id, settings)
  return renderPacketPdf(buildPacketModel(input))
}

export type PacketOutcome =
  | { ok: true; packet: Tables<'evidence_packet'>; document: Tables<'document'> }
  | { ok: false; status: number; error: string }

export async function generatePacket(
  db: Db,
  params: {
    companyId: string
    projectId: string
    actorId: string
    actorEmail: string
    request: PacketRequest
  },
): Promise<PacketOutcome> {
  const { companyId, projectId, actorId, actorEmail, request } = params
  const { data: project } = await db
    .from('project')
    .select('id')
    .eq('id', projectId)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return { ok: false, status: 404, error: 'Project not found.' }

  // Millisecond precision, so the stored instant round-trips exactly.
  const asOf = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString()
  const { data: packet, error: insertError } = await db
    .from('evidence_packet')
    .insert({
      company_id: companyId,
      project_id: projectId,
      scope: request.scope,
      from_date: request.fromDate,
      to_date: request.toDate,
      phase_id: request.phaseId,
      include_internal: request.includeInternal,
      as_of: asOf,
      created_by: actorId,
    })
    .select()
    .single()
  if (insertError || !packet) {
    const status = insertError?.code === '23514' || insertError?.code === 'P0002' ? 400 : 500
    return { ok: false, status, error: insertError?.message ?? 'Could not create the packet.' }
  }

  const { data: number, error: ne } = await db.rpc('allocate_document_number', {
    p_company_id: companyId,
    p_kind: 'evidence_packet',
  })
  if (ne || typeof number !== 'number')
    return { ok: false, status: 500, error: ne?.message ?? 'No document number.' }
  const { data: numberText } = await db.rpc('document_number_text', {
    p_kind: 'evidence_packet',
    p_number: number,
  })
  if (typeof numberText !== 'string')
    return { ok: false, status: 500, error: 'Number formatting failed.' }

  let bytes: Uint8Array
  try {
    bytes = await renderFor(db, packet, numberText)
  } catch (err) {
    return { ok: false, status: 500, error: err instanceof Error ? err.message : String(err) }
  }
  const sha256 = sha256Hex(bytes)
  const storagePath = documentStoragePath(companyId, 'evidence_packet', numberText, 1)
  const { error: upErr } = await db.storage
    .from(DOCUMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: 'application/pdf', upsert: false })
  if (upErr) return { ok: false, status: 500, error: `Storage upload failed: ${upErr.message}` }

  const { data: document, error: re } = await db.rpc('record_document', {
    p_company_id: companyId,
    p_kind: 'evidence_packet',
    p_related_id: packet.id,
    p_version: 1,
    p_number: number,
    p_storage_path: storagePath,
    p_sha256: sha256,
    p_byte_size: bytes.length,
    p_actor: actorId,
  })
  if (re || !document)
    return { ok: false, status: 500, error: re?.message ?? 'Could not record the document.' }
  const doc = document as unknown as Tables<'document'>

  await recordAuditEvent(db, {
    companyId,
    entityType: 'project',
    entityId: projectId,
    action: 'document.packet_generated',
    actor: { kind: 'contractor', userId: actorId, companyId, email: actorEmail },
    detail: {
      packet_id: packet.id,
      document_id: doc.id,
      number_text: doc.number_text,
      sha256,
      scope: request.scope,
      include_internal: request.includeInternal,
      as_of: asOf,
    },
  })

  return { ok: true, packet: { ...packet, document_id: doc.id }, document: doc }
}

export async function loadPacket(db: Db, companyId: string, packetId: string) {
  const { data: packet } = await db
    .from('evidence_packet')
    .select('*')
    .eq('id', packetId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (!packet || !packet.document_id) return null
  const { data: document } = await db
    .from('document')
    .select('*')
    .eq('id', packet.document_id)
    .eq('company_id', companyId)
    .maybeSingle()
  return document ? { packet, document } : null
}

export interface VerifyResult {
  storedMatches: boolean
  regeneratedMatches: boolean
  storedSha256: string
  regeneratedSha256: string
}

/** The stored file against its hash, and a fresh render against the stored file. */
export async function verifyPacket(
  db: Db,
  packet: Tables<'evidence_packet'>,
  document: Tables<'document'>,
): Promise<VerifyResult> {
  const stored = await loadVerifiedDocumentBytes(db, document)
  const fresh = sha256Hex(await renderFor(db, packet, document.number_text))
  return {
    storedMatches: stored.ok,
    regeneratedMatches: fresh === document.sha256,
    storedSha256: document.sha256,
    regeneratedSha256: fresh,
  }
}

/**
 * The packet PDF plus the full-resolution photos it shows, and a manifest with
 * every file's SHA-256. Stored under packet-exports and handed out as a
 * short-lived signed URL: the archive is routinely larger than a function
 * response may be.
 */
export async function buildPacketZip(
  db: Db,
  packet: Tables<'evidence_packet'>,
  document: Tables<'document'>,
): Promise<
  { ok: true; url: string; bytes: number } | { ok: false; status: number; error: string }
> {
  const pdf = await loadVerifiedDocumentBytes(db, document)
  if (!pdf.ok) return pdf
  const input = await loadPacketInput(db, packet.company_id, packet.project_id, {
    numberText: document.number_text,
    scope: packet.scope,
    fromDate: packet.from_date,
    toDate: packet.to_date,
    phaseId: packet.phase_id,
    includeInternal: packet.include_internal,
    asOfISO: iso(packet.as_of),
  })
  // The same photo selection the PDF shows.
  const model = buildPacketModel(input)
  const shown = model.sections
    .find((s) => s.key === 'photos')!
    .blocks.flatMap((b) => (b.t === 'photo' ? [b.photoId] : []))
  const { data: rows } = await db
    .from('photo')
    .select('id, sha256, storage_path, captured_at')
    .eq('company_id', packet.company_id)
    .in('id', shown.length ? shown : ['00000000-0000-0000-0000-000000000000'])
    .order('captured_at')
    .order('id')
  const entries: ZipEntry[] = [{ name: `${document.number_text}.pdf`, bytes: pdf.bytes }]
  const manifest = [
    `${document.number_text} evidence packet`,
    `as of ${iso(packet.as_of)}`,
    '',
    `${document.number_text}.pdf  sha256 ${document.sha256}`,
  ]
  let i = 0
  for (const r of rows ?? []) {
    const bytes = await download(db, PROJECT_PHOTOS_BUCKET, r.storage_path)
    i += 1
    const name = `photos/${String(i).padStart(3, '0')}-${iso(r.captured_at).replace(/[:]/g, '').slice(0, 15)}.jpg`
    if (!bytes) {
      manifest.push(`${name}  MISSING from storage (recorded sha256 ${r.sha256})`)
      continue
    }
    const actual = sha256Hex(bytes)
    manifest.push(
      `${name}  sha256 ${actual}${actual === r.sha256 ? '' : `  DOES NOT MATCH recorded ${r.sha256}`}`,
    )
    entries.push({ name, bytes })
  }
  entries.push({
    name: 'manifest.txt',
    bytes: new TextEncoder().encode(manifest.join('\n') + '\n'),
  })
  const zip = buildZip(entries, new Date(iso(packet.as_of)))

  const path = `${packet.company_id}/${packet.project_id}/${document.number_text}-${randomUUID().slice(0, 8)}.zip`
  const { error: upErr } = await db.storage
    .from(PACKET_EXPORTS_BUCKET)
    .upload(path, zip, { contentType: 'application/zip', upsert: false })
  if (upErr) return { ok: false, status: 500, error: `Storage upload failed: ${upErr.message}` }
  const { data: signed, error: se } = await db.storage
    .from(PACKET_EXPORTS_BUCKET)
    .createSignedUrl(path, 600, { download: `${document.number_text}.zip` })
  if (se || !signed)
    return { ok: false, status: 500, error: se?.message ?? 'Could not sign the download.' }
  return { ok: true, url: signed.signedUrl, bytes: zip.length }
}
