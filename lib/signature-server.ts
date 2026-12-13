import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@/types/supabase'
import type { Tables } from '@/types/db'
import {
  DOCUMENTS_BUCKET,
  documentStoragePath,
  loadVerifiedDocumentBytes,
  sha256Hex,
} from '@/lib/document-server'
import { hashShareToken, type DocumentShareLink } from '@/lib/share-server'
export type { DocumentShareLink }
import {
  COUNTERSIGN_INTENT_STATEMENT,
  COUNTERSIGN_INTENT_VERSION,
  ESIGN_CONSENT_TEXT,
  ESIGN_CONSENT_VERSION,
  INTENT_STATEMENT,
  INTENT_STATEMENT_VERSION,
  SIGNATURE_IMAGE_MAX_BYTES,
  SIGNER_NAME_MAX,
  SIGNING_SESSION_MAX_AGE_MS,
  isPlausibleEmail,
} from '@/lib/esign'
import { renderSignedCopyPdf, type CertificateEntry } from '@/lib/signature-pdf'
import { sendEmail, type EmailResult } from '@/lib/email'

/**
 * E-signature mechanics (C11).
 *
 * The signing flow is four steps, and the server enforces the order rather than
 * trusting the page to have shown them:
 *
 *   1. consent  — POST records an audit_event; its id becomes the signing session
 *   2. review   — POST records that the document was opened and scrolled to the end,
 *                 tied to that session
 *   3. sign     — refused unless steps 1 and 2 exist for this session, on this link,
 *                 recently. The stored PDF is re-hashed, and record_signature()
 *                 writes the signature and the approval in one transaction
 *   4. confirm  — the signed copy (original + certificate) is generated, stored as
 *                 its own document row, and emailed to the signer
 *
 * Everything that happened is in audit_event, including email failures, so the
 * record can answer "what did this person see and do" without anyone's memory.
 */

type Db = SupabaseClient<Database>

export const SIGNATURES_BUCKET = 'signatures'

/** Signed-copy versions: the client's signature alone, then the fully executed copy. */
export const SIGNED_COPY_CLIENT_VERSION = 1
export const SIGNED_COPY_EXECUTED_VERSION = 2

export const CONSENT_TEXT_SHA256 = createHash('sha256').update(ESIGN_CONSENT_TEXT).digest('hex')

// ---------------------------------------------------------------------------
// Request access details
// ---------------------------------------------------------------------------

export interface AccessDetails {
  ip: string | null
  userAgent: string | null
}

/** IP and user agent from a request — the same derivation the C10 routes use. */
export function accessFromRequest(req: IncomingMessage): AccessDetails {
  const forwarded = req.headers['x-forwarded-for']
  const forwardedIp = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : null
  const raw = forwardedIp || req.socket?.remoteAddress || null
  // Node reports IPv4 peers on a dual-stack socket as ::ffff:1.2.3.4; inet takes
  // either, but the certificate should print what a human recognises.
  const ip = raw?.startsWith('::ffff:') ? raw.slice(7) : raw
  const ua = req.headers['user-agent']
  return { ip: ip || null, userAgent: typeof ua === 'string' ? ua.slice(0, 1000) : null }
}

// ---------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------

export type SigningActor =
  | { kind: 'client'; link: DocumentShareLink }
  | { kind: 'contractor'; userId: string; companyId: string; email: string }

function actorCompany(actor: SigningActor): string {
  return actor.kind === 'client' ? actor.link.company_id : actor.companyId
}

export type LinkLookup =
  { status: 'active'; link: DocumentShareLink } | { status: 'revoked' | 'expired' | 'not_found' }

/**
 * Resolve a raw share token WITHOUT counting a view.
 *
 * Opening the signing page counts as a view (it goes through resolveShareLink);
 * the individual signing steps do not, or one signature would read as five
 * visits. The steps are logged in audit_event instead, with IP and user agent,
 * so Law 7's "access logged" still holds for every request.
 */
export async function lookupShareLink(db: Db, rawToken: string): Promise<LinkLookup> {
  const { data: link } = await db
    .from('share_link')
    .select('*')
    .eq('token_hash', hashShareToken(rawToken))
    .maybeSingle()
  // A photo-set link (C16) never reaches signing or payment.
  if (!link || link.document_id === null) return { status: 'not_found' }
  if (link.revoked_at) return { status: 'revoked' }
  if (new Date(link.expires_at).getTime() <= Date.now()) return { status: 'expired' }
  return { status: 'active', link: { ...link, document_id: link.document_id } }
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export interface AuditInput {
  companyId: string
  entityType: string
  entityId: string
  action: string
  actor?: SigningActor | null
  actorLabel?: string | null
  access?: AccessDetails | null
  detail?: Record<string, unknown>
}

export async function recordAuditEvent(db: Db, input: AuditInput): Promise<Tables<'audit_event'>> {
  const actor = input.actor ?? null
  const { data, error } = await db
    .from('audit_event')
    .insert({
      company_id: input.companyId,
      entity_type: input.entityType,
      entity_id: input.entityId,
      action: input.action,
      actor_user_id: actor?.kind === 'contractor' ? actor.userId : null,
      actor_label: input.actorLabel ?? (actor?.kind === 'contractor' ? actor.email : null),
      share_link_id: actor?.kind === 'client' ? actor.link.id : null,
      ip: input.access?.ip ?? null,
      user_agent: input.access?.userAgent ?? null,
      detail: (input.detail ?? {}) as NonNullable<Json>,
    })
    .select()
    .single()
  if (error || !data)
    throw new Error(`Failed to record audit event: ${error?.message ?? 'unknown'}`)
  return data
}

// ---------------------------------------------------------------------------
// Signing state
// ---------------------------------------------------------------------------

export type SigningAvailability =
  | 'available' // issued, unsigned — the client may sign
  | 'signed' // the client has signed
  | 'unavailable' // not an estimate, not issued (draft/declined/superseded/expired)

export interface SigningState {
  availability: SigningAvailability
  reason: string | null
  document: Tables<'document'>
  clientSignature: Tables<'signature'> | null
  contractorSignature: Tables<'signature'> | null
}

export async function loadSigningState(
  db: Db,
  params: { companyId: string; documentId: string },
): Promise<SigningState | null> {
  const { data: document } = await db
    .from('document')
    .select('*')
    .eq('id', params.documentId)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!document) return null

  const { data: signatures } = await db
    .from('signature')
    .select('*')
    .eq('company_id', params.companyId)
    .eq('document_id', params.documentId)

  const clientSignature = signatures?.find((s) => s.signer_role === 'client') ?? null
  const contractorSignature = signatures?.find((s) => s.signer_role === 'contractor') ?? null

  if (clientSignature) {
    return { availability: 'signed', reason: null, document, clientSignature, contractorSignature }
  }

  if (document.kind === 'change_order') {
    // C12: same flow; record_signature() moves it issued → approved.
    const { data: co } = await db
      .from('change_order')
      .select('status, number')
      .eq('id', document.related_id)
      .eq('company_id', params.companyId)
      .maybeSingle()
    const coReason = !co
      ? 'This change order is no longer available.'
      : co.status !== 'issued'
        ? `Change order #${co.number} is ${co.status} and can no longer be signed.`
        : null
    return {
      availability: coReason ? 'unavailable' : 'available',
      reason: coReason,
      document,
      clientSignature,
      contractorSignature,
    }
  }

  if (document.kind !== 'estimate') {
    return {
      availability: 'unavailable',
      reason: 'This document type is not signed online.',
      document,
      clientSignature,
      contractorSignature,
    }
  }

  const { data: estimate } = await db
    .from('estimate')
    .select('status, expires_at, deleted_at')
    .eq('id', document.related_id)
    .eq('company_id', params.companyId)
    .maybeSingle()

  let reason: string | null = null
  if (!estimate || estimate.deleted_at) reason = 'This estimate is no longer available.'
  else if (estimate.status === 'superseded')
    reason = 'This estimate has been replaced by a newer version.'
  else if (estimate.status !== 'issued')
    reason = `This estimate is ${estimate.status} and can no longer be signed.`
  else if (estimate.expires_at && new Date(estimate.expires_at).getTime() <= Date.now()) {
    reason = 'This estimate has expired and can no longer be signed.'
  }

  return {
    availability: reason ? 'unavailable' : 'available',
    reason,
    document,
    clientSignature,
    contractorSignature,
  }
}

// ---------------------------------------------------------------------------
// Steps 1 and 2 — consent and review
// ---------------------------------------------------------------------------

export type StepOutcome<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

/** Step 1. The returned id is the signing session every later step must carry. */
export async function acceptConsent(
  db: Db,
  params: { actor: SigningActor; documentId: string; access: AccessDetails },
): Promise<StepOutcome<{ sessionId: string; consentVersion: string }>> {
  const companyId = actorCompany(params.actor)
  const event = await recordAuditEvent(db, {
    companyId,
    entityType: 'document',
    entityId: params.documentId,
    action: 'signing.consent_accepted',
    actor: params.actor,
    access: params.access,
    detail: {
      consent_version: ESIGN_CONSENT_VERSION,
      consent_sha256: CONSENT_TEXT_SHA256,
      signer_role: params.actor.kind,
    },
  })
  return { ok: true, sessionId: event.id, consentVersion: ESIGN_CONSENT_VERSION }
}

export interface ReviewInput {
  sessionId: string
  scrolledToEnd: boolean
  maxScrollPercent: number
  msOnDocument: number
}

/** Step 2. Ties "the document was opened and read to the end" to the session. */
export async function recordReview(
  db: Db,
  params: { actor: SigningActor; documentId: string; access: AccessDetails; review: ReviewInput },
): Promise<StepOutcome<{ reviewedAt: string }>> {
  const consent = await findConsent(db, params.actor, params.documentId, params.review.sessionId)
  if (!consent.ok) return consent

  // The client reviews the in-page rendering, whose scroll position the page can
  // observe, so reaching the end is required and recorded. The contractor reviews
  // by opening the stored PDF in a viewer the page cannot see into, so that is
  // recorded as exactly what it was — opened — rather than claimed as scrolled.
  const isClient = params.actor.kind === 'client'
  if (isClient && !params.review.scrolledToEnd) {
    return { ok: false, status: 409, error: 'Review the whole document before continuing.' }
  }

  const event = await recordAuditEvent(db, {
    companyId: actorCompany(params.actor),
    entityType: 'document',
    entityId: params.documentId,
    action: 'signing.document_reviewed',
    actor: params.actor,
    access: params.access,
    detail: {
      session_id: params.review.sessionId,
      scrolled_to_end: isClient,
      review_mode: isClient ? 'in_page_scroll' : 'opened_stored_pdf',
      max_scroll_percent: isClient ? clampInt(params.review.maxScrollPercent, 0, 100) : null,
      ms_on_document: clampInt(params.review.msOnDocument, 0, 24 * 60 * 60 * 1000),
    },
  })
  return { ok: true, reviewedAt: event.occurred_at }
}

function clampInt(value: unknown, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
  return Math.min(max, Math.max(min, n))
}

async function findConsent(
  db: Db,
  actor: SigningActor,
  documentId: string,
  sessionId: string,
): Promise<StepOutcome<{ event: Tables<'audit_event'> }>> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
    return { ok: false, status: 400, error: 'Invalid signing session.' }
  }
  let query = db
    .from('audit_event')
    .select('*')
    .eq('id', sessionId)
    .eq('company_id', actorCompany(actor))
    .eq('entity_type', 'document')
    .eq('entity_id', documentId)
    .eq('action', 'signing.consent_accepted')
  query =
    actor.kind === 'client'
      ? query.eq('share_link_id', actor.link.id)
      : query.eq('actor_user_id', actor.userId)

  const { data: event } = await query.maybeSingle()
  if (!event) {
    return { ok: false, status: 409, error: 'Accept the electronic records consent first.' }
  }
  if (Date.now() - new Date(event.occurred_at).getTime() > SIGNING_SESSION_MAX_AGE_MS) {
    return {
      ok: false,
      status: 409,
      error: 'This signing session has expired. Start again from the consent step.',
    }
  }
  return { ok: true, event }
}

async function findReview(
  db: Db,
  actor: SigningActor,
  documentId: string,
  sessionId: string,
): Promise<Tables<'audit_event'> | null> {
  const { data } = await db
    .from('audit_event')
    .select('*')
    .eq('company_id', actorCompany(actor))
    .eq('entity_type', 'document')
    .eq('entity_id', documentId)
    .eq('action', 'signing.document_reviewed')
    .eq('detail->>session_id', sessionId)
    .order('occurred_at', { ascending: false })
    .limit(1)
  return data?.[0] ?? null
}

// ---------------------------------------------------------------------------
// Step 3 — signing
// ---------------------------------------------------------------------------

export interface SignerInput {
  sessionId: string
  signerName: string
  signerEmail: string
  method: 'drawn' | 'typed'
  typedName?: string | null
  /** data:image/png;base64,… from the signature canvas. */
  imageDataUrl?: string | null
  /** Minutes east of UTC (i.e. -Date#getTimezoneOffset()). */
  tzOffsetMinutes?: number | null
  timeZone?: string | null
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Decode and check a canvas PNG. Rejects anything that is not a small, real PNG. */
export function parseSignatureImage(
  dataUrl: unknown,
): { ok: true; bytes: Uint8Array } | { ok: false; error: string } {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    return { ok: false, error: 'Drawn signature must be a PNG image.' }
  }
  const base64 = dataUrl.slice('data:image/png;base64,'.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
    return { ok: false, error: 'Drawn signature is not valid base64.' }
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  if (bytes.length > SIGNATURE_IMAGE_MAX_BYTES)
    return { ok: false, error: 'Drawn signature image is too large.' }
  if (bytes.length < 64 || PNG_MAGIC.some((b, i) => bytes[i] !== b)) {
    return { ok: false, error: 'Drawn signature is not a PNG image.' }
  }
  return { ok: true, bytes }
}

export interface NormalizedSigner {
  signerName: string
  signerEmail: string
  method: 'drawn' | 'typed'
  typedName: string | null
  image: Uint8Array | null
  tzOffsetMinutes: number | null
  timeZone: string | null
}

export function validateSignerInput(
  input: Partial<SignerInput>,
): StepOutcome<{ signer: NormalizedSigner }> {
  const name = typeof input.signerName === 'string' ? input.signerName.trim() : ''
  if (!name || name.length > SIGNER_NAME_MAX) {
    return { ok: false, status: 400, error: 'Enter your full name.' }
  }
  const email = typeof input.signerEmail === 'string' ? input.signerEmail.trim().toLowerCase() : ''
  if (!isPlausibleEmail(email)) {
    return { ok: false, status: 400, error: 'Enter a valid email address for your signed copy.' }
  }

  let typedName: string | null = null
  let image: Uint8Array | null = null
  if (input.method === 'typed') {
    typedName = typeof input.typedName === 'string' ? input.typedName.trim() : ''
    if (!typedName || typedName.length > SIGNER_NAME_MAX) {
      return { ok: false, status: 400, error: 'Type your name to sign.' }
    }
  } else if (input.method === 'drawn') {
    const parsed = parseSignatureImage(input.imageDataUrl)
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
    image = parsed.bytes
  } else {
    return { ok: false, status: 400, error: 'Choose to draw or type your signature.' }
  }

  const offset =
    typeof input.tzOffsetMinutes === 'number' &&
    Number.isInteger(input.tzOffsetMinutes) &&
    Math.abs(input.tzOffsetMinutes) <= 14 * 60
      ? input.tzOffsetMinutes
      : null
  const zone =
    typeof input.timeZone === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(input.timeZone)
      ? input.timeZone
      : null

  return {
    ok: true,
    signer: {
      signerName: name,
      signerEmail: email,
      method: input.method,
      typedName,
      image,
      tzOffsetMinutes: offset,
      timeZone: zone,
    },
  }
}

export interface SignOutcomeData {
  signature: Tables<'signature'>
  signedCopy: Tables<'document'> | null
  signedCopyError: string | null
  email: EmailResult
}

/**
 * Step 3 for either party. The server re-hashes the stored PDF first: a signature
 * is only ever recorded against bytes that still match their recorded hash, so
 * `document_sha256` on the row is the hash of what was actually signed.
 */
export async function signDocument(
  db: Db,
  params: {
    actor: SigningActor
    documentId: string
    access: AccessDetails
    input: Partial<SignerInput>
  },
): Promise<StepOutcome<SignOutcomeData>> {
  const { actor, documentId, access } = params
  const companyId = actorCompany(actor)

  const validated = validateSignerInput(params.input)
  if (!validated.ok) return validated
  const signer = validated.signer
  const sessionId = String(params.input.sessionId ?? '')

  const consent = await findConsent(db, actor, documentId, sessionId)
  if (!consent.ok) return consent
  const review = await findReview(db, actor, documentId, sessionId)
  if (!review) {
    return { ok: false, status: 409, error: 'Review the whole document before signing.' }
  }

  const { data: document } = await db
    .from('document')
    .select('*')
    .eq('id', documentId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (!document) return { ok: false, status: 404, error: 'Document not found.' }

  // Tamper check at the moment of signing (Law 3 / 8).
  const verified = await loadVerifiedDocumentBytes(db, document)
  if (!verified.ok) {
    return {
      ok: false,
      status: 409,
      error:
        'This document could not be verified against its recorded fingerprint, so it cannot be signed. ' +
        'Please contact the contractor.',
    }
  }
  const presentedHash = sha256Hex(verified.bytes)

  // Upload the drawn image before recording: an orphaned PNG is litter, a
  // signature row pointing at a missing image is a broken evidence chain.
  let imagePath: string | null = null
  if (signer.method === 'drawn' && signer.image) {
    imagePath = `${companyId}/${documentId}/${actor.kind}-${randomUUID()}.png`
    const { error: uploadError } = await db.storage
      .from(SIGNATURES_BUCKET)
      .upload(imagePath, signer.image, { contentType: 'image/png', upsert: false })
    if (uploadError) {
      return {
        ok: false,
        status: 500,
        error: `Could not store the signature image: ${uploadError.message}`,
      }
    }
  }

  const reviewDetail = (review.detail ?? {}) as Record<string, unknown>
  const auditJson = {
    signing_session_id: sessionId,
    consent_sha256:
      (consent.event.detail as Record<string, unknown>)?.consent_sha256 ?? CONSENT_TEXT_SHA256,
    consent_event_id: consent.event.id,
    review_event_id: review.id,
    reviewed_at: review.occurred_at,
    scrolled_to_end: reviewDetail.scrolled_to_end === true,
    max_scroll_percent: reviewDetail.max_scroll_percent ?? null,
    ms_on_document: reviewDetail.ms_on_document ?? null,
    tz_offset_minutes: signer.tzOffsetMinutes,
    time_zone: signer.timeZone,
    intent_statement: actor.kind === 'client' ? INTENT_STATEMENT : COUNTERSIGN_INTENT_STATEMENT,
  }

  type Args = Database['public']['Functions']['record_signature']['Args']
  const args: Args = {
    p_company_id: companyId,
    p_document_id: documentId,
    p_share_link_id: (actor.kind === 'client' ? actor.link.id : null) as unknown as string,
    p_signer_user_id: (actor.kind === 'contractor' ? actor.userId : null) as unknown as string,
    p_signer_name: signer.signerName,
    p_signer_email: signer.signerEmail,
    p_signer_role: actor.kind,
    p_method: signer.method,
    p_signature_image_path: imagePath as unknown as string,
    p_typed_name: signer.typedName as unknown as string,
    p_ip: access.ip,
    p_user_agent: access.userAgent as unknown as string,
    p_consent_version: ESIGN_CONSENT_VERSION,
    p_consent_accepted_at: consent.event.occurred_at,
    p_intent_version:
      actor.kind === 'client' ? INTENT_STATEMENT_VERSION : COUNTERSIGN_INTENT_VERSION,
    p_document_sha256: presentedHash,
    p_audit_json: auditJson as unknown as Json,
  }

  const { data: signature, error: signError } = await db.rpc('record_signature', args)
  if (signError || !signature) {
    const message = signError?.message ?? 'Signature was not recorded.'
    if (signError?.code === '23505') {
      return { ok: false, status: 409, error: 'This document has already been signed.' }
    }
    return { ok: false, status: signError?.code === '42501' ? 403 : 409, error: message }
  }

  const sig = signature as unknown as Tables<'signature'>

  // Step 4 — the signed copy. A failure here does not undo the signature (it is
  // already the record); ensureSignedCopy is idempotent and is retried by the
  // confirmation page and the staff panel.
  const version =
    actor.kind === 'client' ? SIGNED_COPY_CLIENT_VERSION : SIGNED_COPY_EXECUTED_VERSION
  const copy = await ensureSignedCopy(db, {
    companyId,
    documentId,
    version,
    actorId: actor.kind === 'contractor' ? actor.userId : null,
  })

  let email: EmailResult = { status: 'not_configured' }
  if (copy.ok) {
    email = await emailSignedCopy(db, {
      companyId,
      sourceDocument: document,
      signedCopy: copy.document,
      signature: sig,
    })
  }

  return {
    ok: true,
    signature: sig,
    signedCopy: copy.ok ? copy.document : null,
    signedCopyError: copy.ok ? null : copy.error,
    email,
  }
}

// ---------------------------------------------------------------------------
// Step 4 — signed copy
// ---------------------------------------------------------------------------

async function loadSignatureImage(db: Db, path: string | null): Promise<Uint8Array | null> {
  if (!path) return null
  const { data, error } = await db.storage.from(SIGNATURES_BUCKET).download(path)
  if (error || !data)
    throw new Error(`Signature image ${path} could not be read: ${error?.message ?? 'missing'}`)
  return new Uint8Array(await data.arrayBuffer())
}

export async function certificateEntryFor(
  db: Db,
  sig: Tables<'signature'>,
): Promise<CertificateEntry> {
  const audit = (sig.audit_json ?? {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : null)
  return {
    signatureId: sig.id,
    signerRole: sig.signer_role,
    signerName: sig.signer_name,
    signerEmail: sig.signer_email,
    method: sig.method,
    signedAtISO: sig.signed_at,
    tzOffsetMinutes: typeof audit.tz_offset_minutes === 'number' ? audit.tz_offset_minutes : null,
    timeZone: str(audit.time_zone),
    ip: sig.ip === null ? null : String(sig.ip),
    userAgent: sig.user_agent,
    consentVersion: sig.consent_shown_version,
    consentAcceptedAtISO: sig.consent_accepted_at,
    consentSha256: str(audit.consent_sha256),
    intentVersion: sig.intent_statement_version,
    intentStatement:
      str(audit.intent_statement) ??
      (sig.signer_role === 'client' ? INTENT_STATEMENT : COUNTERSIGN_INTENT_STATEMENT),
    reviewedAtISO: str(audit.reviewed_at),
    scrolledToEnd: typeof audit.scrolled_to_end === 'boolean' ? audit.scrolled_to_end : null,
    signingSessionId: str(audit.signing_session_id),
    documentSha256: sig.document_sha256,
    image: await loadSignatureImage(db, sig.signature_image_path),
    typedName: sig.typed_name,
  }
}

/**
 * Generate and store the signed copy for a document, or return the one that exists.
 *
 * version 1 — the client's signature: original pages + client certificate
 * version 2 — fully executed: original pages + client and contractor certificates
 *
 * Idempotent through the same (company, kind, related_id, version) uniqueness that
 * makes estimate generation idempotent; related_id is the SOURCE document's id.
 */
export async function ensureSignedCopy(
  db: Db,
  params: { companyId: string; documentId: string; version: number; actorId: string | null },
): Promise<
  { ok: true; document: Tables<'document'>; created: boolean } | { ok: false; error: string }
> {
  const { companyId, documentId, version } = params

  const existing = await findSignedCopy(db, companyId, documentId, version)
  if (existing) return { ok: true, document: existing, created: false }

  const { data: source } = await db
    .from('document')
    .select('*')
    .eq('id', documentId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (!source) return { ok: false, error: 'Source document not found.' }

  const { data: signatures } = await db
    .from('signature')
    .select('*')
    .eq('company_id', companyId)
    .eq('document_id', documentId)
  const client = signatures?.find((s) => s.signer_role === 'client')
  const contractor = signatures?.find((s) => s.signer_role === 'contractor')
  if (!client) return { ok: false, error: 'The document has no client signature.' }
  if (version === SIGNED_COPY_EXECUTED_VERSION && !contractor) {
    return { ok: false, error: 'The document has no countersignature.' }
  }

  const original = await loadVerifiedDocumentBytes(db, source)
  if (!original.ok) return { ok: false, error: original.error }

  const { data: company } = await db
    .from('company')
    .select('name, legal_name')
    .eq('id', companyId)
    .maybeSingle()

  const ordered = version === SIGNED_COPY_EXECUTED_VERSION ? [client, contractor!] : [client]
  let certificates: CertificateEntry[]
  try {
    certificates = await Promise.all(ordered.map((s) => certificateEntryFor(db, s)))
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }

  const { data: number, error: numberError } = await db.rpc('allocate_document_number', {
    p_company_id: companyId,
    p_kind: 'signed_copy',
  })
  if (numberError || typeof number !== 'number') {
    return { ok: false, error: `Number allocation failed: ${numberError?.message ?? 'no number'}` }
  }
  const { data: numberText } = await db.rpc('document_number_text', {
    p_kind: 'signed_copy',
    p_number: number,
  })
  if (typeof numberText !== 'string') return { ok: false, error: 'Number formatting failed.' }

  const bytes = await renderSignedCopyPdf(original.bytes, {
    numberText,
    title: version === SIGNED_COPY_EXECUTED_VERSION ? 'Fully executed copy' : 'Signed copy',
    sourceNumberText: source.number_text,
    sourceSha256: source.sha256,
    companyName: (company?.legal_name ?? '').trim() || company?.name || 'Contractor',
    certificates,
  })
  const sha256 = sha256Hex(bytes)
  const storagePath = documentStoragePath(companyId, 'signed_copy', numberText, version)

  const { error: uploadError } = await db.storage
    .from(DOCUMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) return { ok: false, error: `Storage upload failed: ${uploadError.message}` }

  const { data: recorded, error: recordError } = await db.rpc('record_document', {
    p_company_id: companyId,
    p_kind: 'signed_copy',
    p_related_id: documentId,
    p_version: version,
    p_number: number,
    p_storage_path: storagePath,
    p_sha256: sha256,
    p_byte_size: bytes.length,
    ...(params.actorId ? { p_actor: params.actorId } : {}),
  })

  if (recordError || !recorded) {
    const raced = await findSignedCopy(db, companyId, documentId, version)
    if (raced) return { ok: true, document: raced, created: false }
    return { ok: false, error: recordError?.message ?? 'Signed copy was not recorded.' }
  }

  const doc = recorded as unknown as Tables<'document'>
  await recordAuditEvent(db, {
    companyId,
    entityType: 'document',
    entityId: doc.id,
    action: 'document.signed_copy_generated',
    actorLabel: 'system',
    detail: {
      source_document_id: documentId,
      source_number: source.number_text,
      number: doc.number_text,
      version,
      sha256,
    },
  })

  return { ok: true, document: doc, created: true }
}

export async function findSignedCopy(
  db: Db,
  companyId: string,
  documentId: string,
  version: number,
): Promise<Tables<'document'> | null> {
  const { data } = await db
    .from('document')
    .select('*')
    .eq('company_id', companyId)
    .eq('kind', 'signed_copy')
    .eq('related_id', documentId)
    .eq('version', version)
    .maybeSingle()
  return data ?? null
}

/** The most complete signed copy that exists: executed if there is one, else the client's. */
export async function latestSignedCopy(
  db: Db,
  companyId: string,
  documentId: string,
): Promise<Tables<'document'> | null> {
  return (
    (await findSignedCopy(db, companyId, documentId, SIGNED_COPY_EXECUTED_VERSION)) ??
    (await findSignedCopy(db, companyId, documentId, SIGNED_COPY_CLIENT_VERSION))
  )
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

async function emailSignedCopy(
  db: Db,
  params: {
    companyId: string
    sourceDocument: Tables<'document'>
    signedCopy: Tables<'document'>
    signature: Tables<'signature'>
  },
): Promise<EmailResult> {
  const { companyId, sourceDocument, signedCopy, signature } = params
  const loaded = await loadVerifiedDocumentBytes(db, signedCopy)
  if (!loaded.ok) return { status: 'failed', error: loaded.error }

  const { data: company } = await db
    .from('company')
    .select('name, legal_name, email')
    .eq('id', companyId)
    .maybeSingle()
  const companyName = (company?.legal_name ?? '').trim() || company?.name || 'Your contractor'

  // The client's copy goes to the client. The fully executed copy goes to both
  // parties, because it is the one the client does not yet have.
  const recipients = new Set<string>([signature.signer_email])
  if (signature.signer_role === 'contractor') {
    const { data: client } = await db
      .from('signature')
      .select('signer_email')
      .eq('document_id', sourceDocument.id)
      .eq('signer_role', 'client')
      .maybeSingle()
    if (client?.signer_email) recipients.add(client.signer_email)
  }

  const executed = signature.signer_role === 'contractor'
  const result = await sendEmail({
    to: [...recipients],
    subject: `${executed ? 'Fully executed' : 'Signed'} copy of ${sourceDocument.number_text} from ${companyName}`,
    text:
      `Attached is the ${executed ? 'fully executed' : 'signed'} copy of ${sourceDocument.number_text} ` +
      `(${signedCopy.number_text}), including the signature certificate.\n\n` +
      `Document fingerprint (SHA-256): ${sourceDocument.sha256}\n` +
      `Signed copy fingerprint (SHA-256): ${signedCopy.sha256}\n\n` +
      `Keep this email and attachment for your records. To ask for a paper copy, contact ${companyName}` +
      `${company?.email ? ` at ${company.email}` : ''}.`,
    replyTo: company?.email ?? null,
    attachments: [{ filename: `${signedCopy.number_text}.pdf`, content: loaded.bytes }],
  })

  await recordAuditEvent(db, {
    companyId,
    entityType: 'document',
    entityId: signedCopy.id,
    action:
      result.status === 'sent'
        ? 'email.sent'
        : result.status === 'failed'
          ? 'email.failed'
          : 'email.not_configured',
    actorLabel: 'system',
    detail: {
      recipients: [...recipients],
      provider: 'resend',
      provider_id: result.status === 'sent' ? result.providerId : null,
      error: result.status === 'failed' ? result.error : null,
      signature_id: signature.id,
    },
  })

  return result
}

// ---------------------------------------------------------------------------
// Verification — tamper evidence for the staff UI
// ---------------------------------------------------------------------------

export interface SignatureVerification {
  signature: Tables<'signature'>
  /** The hash frozen at signing equals the document row's recorded hash. */
  recordMatches: boolean
}

export interface DocumentSignatureReport {
  document: Pick<Tables<'document'>, 'id' | 'number_text' | 'sha256'>
  /** The stored source PDF still hashes to its recorded value. */
  storedBytesMatch: boolean
  storedBytesError: string | null
  signatures: SignatureVerification[]
  signedCopies: Array<{
    id: string
    number_text: string
    version: number
    sha256: string
    generated_at: string
    storedBytesMatch: boolean
  }>
  /** True when anything above fails — the UI shows a warning. */
  tampered: boolean
  events: Tables<'audit_event'>[]
}

export async function verifyDocumentSignatures(
  db: Db,
  params: { companyId: string; documentId: string },
): Promise<DocumentSignatureReport | null> {
  const { companyId, documentId } = params
  const { data: document } = await db
    .from('document')
    .select('*')
    .eq('id', documentId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (!document) return null

  const [{ data: signatures }, { data: copies }] = await Promise.all([
    db
      .from('signature')
      .select('*')
      .eq('company_id', companyId)
      .eq('document_id', documentId)
      .order('signed_at'),
    db
      .from('document')
      .select('*')
      .eq('company_id', companyId)
      .eq('kind', 'signed_copy')
      .eq('related_id', documentId)
      .order('version'),
  ])

  const stored = await loadVerifiedDocumentBytes(db, document)
  const signatureChecks = (signatures ?? []).map((signature) => ({
    signature,
    recordMatches: signature.document_sha256 === document.sha256,
  }))

  const signedCopies = await Promise.all(
    (copies ?? []).map(async (copy) => ({
      id: copy.id,
      number_text: copy.number_text,
      version: copy.version,
      sha256: copy.sha256,
      generated_at: copy.generated_at,
      storedBytesMatch: (await loadVerifiedDocumentBytes(db, copy)).ok,
    })),
  )

  const entityIds = [
    documentId,
    ...signatureChecks.map((s) => s.signature.id),
    ...signedCopies.map((c) => c.id),
  ]
  const { data: events } = await db
    .from('audit_event')
    .select('*')
    .eq('company_id', companyId)
    .in('entity_id', entityIds)
    .order('occurred_at', { ascending: true })

  const tampered =
    signatureChecks.length > 0 &&
    (!stored.ok ||
      signatureChecks.some((s) => !s.recordMatches) ||
      signedCopies.some((c) => !c.storedBytesMatch))

  return {
    document: { id: document.id, number_text: document.number_text, sha256: document.sha256 },
    storedBytesMatch: stored.ok,
    storedBytesError: stored.ok ? null : stored.error,
    signatures: signatureChecks,
    signedCopies,
    tampered,
    events: events ?? [],
  }
}
