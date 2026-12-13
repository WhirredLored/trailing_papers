import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { LINE_KINDS, LINE_UNITS } from '@/lib/estimate-server'
import type { EstimateLineKind, EstimateLineUnit } from '@/lib/estimate'
import {
  DOCUMENTS_BUCKET,
  buildLetterhead,
  buildPartyBlocks,
  documentStoragePath,
  formatBasisPoints,
  formatQuantity,
  loadCompanyLogo,
  sha256Hex,
} from '@/lib/document-server'
import {
  renderDocumentPdf,
  type DocumentLogo,
  type DocumentModel,
  type DocumentTotalRow,
} from '@/lib/pdf'
import { multiplyCents } from '@/lib/money'
import {
  CHANGE_ORDER_REASONS,
  changeOrderFigures,
  computeChangeOrderTotals,
  contractPicture,
  formatDriftBp,
  reasonLabel,
  totalsJson,
  type ChangeOrderLineDraft,
  type ChangeOrderReason,
  type ContractPicture,
} from '@/lib/change-order'

/**
 * Change orders (C12) — server side.
 *
 * Totals are recomputed here from the lines on every save and at issue; a
 * figure from the browser is never stored (Law 4). Every state change goes
 * through a SQL function that locks the rows it reads (Law 5).
 */

type Db = SupabaseClient<Database>

export const CHANGE_ORDER_PHOTOS_BUCKET = 'change-order-photos'

export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

// ---------------------------------------------------------------------------
// Line validation — like estimate parseLines(), but prices are signed
// ---------------------------------------------------------------------------

export interface ChangeOrderLinePayload {
  kind: EstimateLineKind
  catalog_item_id: string | null
  description: string
  quantity: number
  unit: EstimateLineUnit
  unit_price_cents: number
  unit_cost_cents: number
  taxable: boolean
  group_label: string | null
}

const MAX_ABS_CENTS = 2_000_000_000

function signedCents(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && Math.abs(n) <= MAX_ABS_CENTS ? n : null
}

export function parseChangeOrderLines(
  input: unknown,
): { ok: true; lines: ChangeOrderLinePayload[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'lines must be an array.' }
  if (input.length > 500) return { ok: false, error: 'Too many lines.' }
  const lines: ChangeOrderLinePayload[] = []
  for (const [i, value] of input.entries()) {
    const raw = (value ?? {}) as Record<string, unknown>
    const at = `Line ${i + 1}`
    const description = typeof raw.description === 'string' ? raw.description.trim() : ''
    if (!description || description.length > 500)
      return { ok: false, error: `${at}: description is required.` }
    const kind = (raw.kind ?? 'material') as EstimateLineKind
    if (!LINE_KINDS.includes(kind)) return { ok: false, error: `${at}: unknown kind.` }
    const unit = (raw.unit ?? 'ea') as EstimateLineUnit
    if (!LINE_UNITS.includes(unit)) return { ok: false, error: `${at}: unknown unit.` }
    const quantity = typeof raw.quantity === 'string' ? Number(raw.quantity) : raw.quantity
    if (
      typeof quantity !== 'number' ||
      !Number.isFinite(quantity) ||
      quantity < 0 ||
      quantity > 99_999_999
    ) {
      return {
        ok: false,
        error: `${at}: quantity must be zero or more. Use a negative price for a credit.`,
      }
    }
    const price = signedCents(raw.unit_price_cents)
    if (price === null)
      return { ok: false, error: `${at}: unit_price_cents must be integer cents.` }
    const cost = signedCents(raw.unit_cost_cents ?? 0)
    if (cost === null) return { ok: false, error: `${at}: unit_cost_cents must be integer cents.` }
    const catalog =
      typeof raw.catalog_item_id === 'string' && /^[0-9a-f-]{36}$/i.test(raw.catalog_item_id)
        ? raw.catalog_item_id
        : null
    const group =
      typeof raw.group_label === 'string' && raw.group_label.trim()
        ? raw.group_label.trim().slice(0, 200)
        : null
    lines.push({
      kind,
      catalog_item_id: catalog,
      description,
      quantity,
      unit,
      unit_price_cents: price,
      unit_cost_cents: cost,
      taxable: raw.taxable !== false,
      group_label: group,
    })
  }
  return { ok: true, lines }
}

export function payloadToDraft(l: ChangeOrderLinePayload): ChangeOrderLineDraft {
  return {
    description: l.description,
    quantity: l.quantity,
    unit: l.unit,
    kind: l.kind,
    unitPriceCents: l.unit_price_cents,
    unitCostCents: l.unit_cost_cents,
    taxable: l.taxable,
    groupLabel: l.group_label,
    catalogItemId: l.catalog_item_id,
  }
}

export function rowToDraft(row: Tables<'change_order_line'>): ChangeOrderLineDraft {
  return {
    description: row.description,
    quantity: Number(row.quantity),
    unit: row.unit,
    kind: row.kind,
    unitPriceCents: row.unit_price_cents,
    unitCostCents: row.unit_cost_cents,
    taxable: row.taxable,
    groupLabel: row.group_label,
    catalogItemId: row.catalog_item_id,
  }
}

export function isReason(value: unknown): value is ChangeOrderReason {
  return CHANGE_ORDER_REASONS.some((r) => r.value === value)
}

function rpcError(
  error: { message: string; code?: string } | null,
  fallback: string,
): { ok: false; status: number; error: string } {
  const code = error?.code
  const status = code === 'P0002' ? 404 : code === '42501' ? 409 : code === '22000' ? 409 : 500
  return { ok: false, status, error: error?.message ?? fallback }
}

// ---------------------------------------------------------------------------
// Contract picture for a project
// ---------------------------------------------------------------------------

export interface ProjectContract {
  baseEstimate: Pick<
    Tables<'estimate'>,
    'id' | 'version' | 'total_cents' | 'tax_rate_bp' | 'status'
  > | null
  changeOrders: Tables<'change_order'>[]
  picture: ContractPicture | null
  /** Draft or issued-but-unsigned: the work gate. */
  unsigned: Array<
    Pick<Tables<'change_order'>, 'id' | 'number' | 'title' | 'status' | 'total_cents'>
  >
}

export async function loadProjectContract(
  db: Db,
  params: { companyId: string; projectId: string },
): Promise<ProjectContract> {
  const { companyId, projectId } = params
  const [{ data: base }, { data: cos }] = await Promise.all([
    db
      .from('estimate')
      .select('id, version, total_cents, tax_rate_bp, status')
      .eq('company_id', companyId)
      .eq('project_id', projectId)
      .eq('status', 'approved')
      .is('deleted_at', null)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from('change_order')
      .select('*')
      .eq('company_id', companyId)
      .eq('project_id', projectId)
      .order('number', { ascending: true }),
  ])
  const changeOrders = cos ?? []
  return {
    baseEstimate: base ?? null,
    changeOrders,
    picture: base ? contractPicture(base.total_cents, changeOrders) : null,
    unsigned: changeOrders
      .filter((c) => c.status === 'draft' || c.status === 'issued')
      .map((c) => ({
        id: c.id,
        number: c.number,
        title: c.title,
        status: c.status,
        total_cents: c.total_cents,
      })),
  }
}

// ---------------------------------------------------------------------------
// Create, save, fast capture
// ---------------------------------------------------------------------------

export async function createChangeOrder(
  db: Db,
  params: {
    companyId: string
    projectId: string
    actorId: string
    title: string
    reason?: ChangeOrderReason
    description?: string | null
    capturedVia?: 'builder' | 'fast_capture'
    photoPath?: string | null
  },
): Promise<Outcome<{ changeOrder: Tables<'change_order'> }>> {
  const title = params.title.trim()
  if (!title || title.length > 200)
    return { ok: false, status: 400, error: 'A one-line description is required.' }
  const { data, error } = await db.rpc('create_change_order', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_actor: params.actorId,
    p_title: title,
    p_reason: params.reason ?? 'other',
    p_description: (params.description ?? null) as unknown as string,
    p_captured_via: params.capturedVia ?? 'builder',
    p_photo_path: (params.photoPath ?? null) as unknown as string,
  })
  if (error || !data) return rpcError(error, 'Change order was not created.')
  return { ok: true, changeOrder: data as unknown as Tables<'change_order'> }
}

export interface DraftFields {
  title?: string
  reason?: ChangeOrderReason
  description?: string | null
  schedule_impact_days?: number
}

export async function saveChangeOrderDraft(
  db: Db,
  params: {
    companyId: string
    id: string
    actorId: string
    fields: DraftFields
    lines: ChangeOrderLinePayload[]
  },
): Promise<Outcome<{ changeOrder: Tables<'change_order'> }>> {
  const { data: co } = await db
    .from('change_order')
    .select('tax_rate_bp, status')
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!co) return { ok: false, status: 404, error: 'Change order not found.' }

  const fields: Record<string, unknown> = {}
  if (params.fields.title !== undefined) fields.title = params.fields.title
  if (params.fields.reason !== undefined) {
    if (!isReason(params.fields.reason)) return { ok: false, status: 400, error: 'Unknown reason.' }
    fields.reason = params.fields.reason
  }
  if (params.fields.description !== undefined) fields.description = params.fields.description
  if (params.fields.schedule_impact_days !== undefined) {
    const d = params.fields.schedule_impact_days
    if (!Number.isInteger(d) || Math.abs(d) > 365) {
      return {
        ok: false,
        status: 400,
        error: 'Schedule impact must be a whole number of days (±365).',
      }
    }
    fields.schedule_impact_days = d
  }

  // Server recomputation — the only totals that are ever stored.
  const totals = computeChangeOrderTotals(params.lines.map(payloadToDraft), co.tax_rate_bp)

  const { data, error } = await db.rpc('save_change_order_draft', {
    p_company_id: params.companyId,
    p_id: params.id,
    p_actor: params.actorId,
    p_fields: fields as Json,
    p_lines: params.lines as unknown as Json,
    p_totals: totalsJson(totals) as Json,
  })
  if (error || !data) return rpcError(error, 'Change order was not saved.')
  return { ok: true, changeOrder: data as unknown as Tables<'change_order'> }
}

/** Decode a data: URL from the fast-capture camera into bytes + content type. */
export function parsePhotoDataUrl(
  dataUrl: unknown,
):
  { ok: true; bytes: Uint8Array; contentType: string; ext: string } | { ok: false; error: string } {
  if (typeof dataUrl !== 'string') return { ok: false, error: 'Photo must be an image.' }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!m) return { ok: false, error: 'Photo must be a JPEG, PNG or WebP image.' }
  const bytes = new Uint8Array(Buffer.from(m[2]!, 'base64'))
  if (bytes.length < 100) return { ok: false, error: 'Photo is empty.' }
  if (bytes.length > 8 * 1024 * 1024) return { ok: false, error: 'Photo is too large.' }
  const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg'
  return { ok: true, bytes, contentType: m[1]!, ext }
}

/**
 * The jobsite path: photo + one line + rough amount → a draft with one line.
 * The amount is a placeholder to refine later, so it goes on a single
 * untaxed "allowance" line rather than pretending to be a priced takeoff.
 */
export async function fastCaptureChangeOrder(
  db: Db,
  params: {
    companyId: string
    projectId: string
    actorId: string
    description: string
    amountCents: number
    photoDataUrl?: string | null
    /** C17: the phone's id for this capture — its idempotency key when queued offline. */
    clientCaptureId?: string | null
    capturedOffline?: boolean
  },
): Promise<Outcome<{ changeOrder: Tables<'change_order'>; duplicate?: boolean }>> {
  const description = params.description.trim()
  if (!description) return { ok: false, status: 400, error: 'Say what changed in one line.' }
  if (!Number.isInteger(params.amountCents) || Math.abs(params.amountCents) > MAX_ABS_CENTS) {
    return { ok: false, status: 400, error: 'Rough amount must be a dollar figure.' }
  }

  let photoPath: string | null = null
  if (params.photoDataUrl) {
    const photo = parsePhotoDataUrl(params.photoDataUrl)
    if (!photo.ok) return { ok: false, status: 400, error: photo.error }
    // A queued capture's photo path derives from its capture id, so a replay
    // finds the object it already stored instead of leaving an orphan.
    photoPath = `${params.companyId}/${params.projectId}/${params.clientCaptureId ?? randomUUID()}.${photo.ext}`
    const { error } = await db.storage
      .from(CHANGE_ORDER_PHOTOS_BUCKET)
      .upload(photoPath, photo.bytes, { contentType: photo.contentType, upsert: false })
    if (error && !(params.clientCaptureId && /exists|duplicate/i.test(error.message)))
      return { ok: false, status: 500, error: `Photo upload failed: ${error.message}` }
  }

  if (params.clientCaptureId) {
    const { data: co, error } = await db.rpc('create_change_order_capture', {
      p_company_id: params.companyId,
      p_project_id: params.projectId,
      p_actor: params.actorId,
      p_title: description.slice(0, 200),
      p_description: description,
      p_photo_path: (photoPath ?? null) as unknown as string,
      p_client_capture_id: params.clientCaptureId,
      p_captured_offline: params.capturedOffline ?? false,
    })
    if (error || !co) return rpcError(error, 'Change order was not created.')
    const existing = co as unknown as Tables<'change_order'>
    // Already synced (it has its line): return it untouched — it may have been
    // refined in the builder since, and a late replay must not overwrite that.
    const { count } = await db
      .from('change_order_line')
      .select('id', { count: 'exact', head: true })
      .eq('change_order_id', existing.id)
      .eq('company_id', params.companyId)
    if ((count ?? 0) > 0 || existing.status !== 'draft') {
      return { ok: true, changeOrder: existing, duplicate: true }
    }
    return saveFastCaptureLine(db, params, existing.id, description)
  }

  const created = await createChangeOrder(db, {
    companyId: params.companyId,
    projectId: params.projectId,
    actorId: params.actorId,
    title: description.slice(0, 200),
    reason: 'other',
    description,
    capturedVia: 'fast_capture',
    photoPath,
  })
  if (!created.ok) return created
  return saveFastCaptureLine(db, params, created.changeOrder.id, description)
}

async function saveFastCaptureLine(
  db: Db,
  params: { companyId: string; actorId: string; amountCents: number },
  id: string,
  description: string,
): Promise<Outcome<{ changeOrder: Tables<'change_order'>; duplicate?: boolean }>> {
  const saved = await saveChangeOrderDraft(db, {
    companyId: params.companyId,
    id,
    actorId: params.actorId,
    fields: {},
    lines: [
      {
        kind: 'other',
        catalog_item_id: null,
        description: `${description.slice(0, 460)} (rough amount — refine before issuing)`,
        quantity: 1,
        unit: 'ea',
        unit_price_cents: params.amountCents,
        unit_cost_cents: 0,
        taxable: false,
        group_label: null,
      },
    ],
  })
  if (!saved.ok) return saved
  return { ok: true, changeOrder: saved.changeOrder }
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

export interface ChangeOrderDetail {
  changeOrder: Tables<'change_order'>
  lines: Tables<'change_order_line'>[]
  project: Tables<'project'>
  property: Tables<'property'> | null
  client: Tables<'client'> | null
  baseEstimate: Tables<'estimate'>
  /** For a draft: live prior approved changes. For issued+: the frozen value. */
  priorChangesCents: number
  document: Tables<'document'> | null
}

export async function loadChangeOrder(
  db: Db,
  params: { companyId: string; id: string },
): Promise<ChangeOrderDetail | null> {
  const { data: co } = await db
    .from('change_order')
    .select('*')
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!co) return null

  const [
    { data: lines },
    { data: project },
    { data: estimate },
    { data: siblings },
    { data: document },
  ] = await Promise.all([
    db.from('change_order_line').select('*').eq('change_order_id', co.id).order('sort_order'),
    db
      .from('project')
      .select('*, property:property_id ( *, client:client_id ( * ) )')
      .eq('id', co.project_id)
      .eq('company_id', params.companyId)
      .maybeSingle(),
    db
      .from('estimate')
      .select('*')
      .eq('id', co.estimate_id)
      .eq('company_id', params.companyId)
      .maybeSingle(),
    db
      .from('change_order')
      .select('id, status, total_cents')
      .eq('project_id', co.project_id)
      .eq('company_id', params.companyId),
    co.pdf_document_id
      ? db
          .from('document')
          .select('*')
          .eq('id', co.pdf_document_id)
          .eq('company_id', params.companyId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  if (!project || !estimate) return null

  const joined = project as unknown as Tables<'project'> & {
    property: (Tables<'property'> & { client: Tables<'client'> | null }) | null
  }
  const livePrior = (siblings ?? [])
    .filter((s) => s.status === 'approved' && s.id !== co.id)
    .reduce((sum, s) => sum + s.total_cents, 0)

  return {
    changeOrder: co,
    lines: lines ?? [],
    project: joined,
    property: joined.property,
    client: joined.property?.client ?? null,
    baseEstimate: estimate,
    priorChangesCents: co.prior_changes_cents ?? livePrior,
    document: (document as Tables<'document'> | null) ?? null,
  }
}

// ---------------------------------------------------------------------------
// Document model and generation
// ---------------------------------------------------------------------------

export function buildChangeOrderDocumentModel(input: {
  detail: Pick<
    ChangeOrderDetail,
    'changeOrder' | 'lines' | 'project' | 'property' | 'client' | 'baseEstimate'
  >
  company: Tables<'company'>
  numberText: string
  logo: DocumentLogo | null
}): DocumentModel {
  const { changeOrder: co, lines, project, property, client, baseEstimate } = input.detail
  if (
    co.original_contract_cents === null ||
    co.prior_changes_cents === null ||
    co.issued_at === null
  ) {
    throw new Error(
      'Only an issued change order has a document: its contract figures are frozen at issue.',
    )
  }
  const figures = changeOrderFigures(
    co.original_contract_cents,
    co.prior_changes_cents,
    co.total_cents,
  )

  const totals: DocumentTotalRow[] = [{ label: 'Subtotal', amountCents: co.subtotal_cents }]
  if (co.tax_cents !== 0 || co.tax_rate_bp !== 0) {
    if (co.taxable_subtotal_cents !== co.subtotal_cents) {
      totals.push({ label: 'Taxable subtotal', amountCents: co.taxable_subtotal_cents })
    }
    totals.push({ label: `Tax (${formatBasisPoints(co.tax_rate_bp)}%)`, amountCents: co.tax_cents })
  }
  totals.push(
    { label: 'This change', amountCents: co.total_cents, emphasis: true },
    {
      label: `Original contract (estimate v${baseEstimate.version})`,
      amountCents: figures.originalCents,
    },
    { label: 'Previously approved changes', amountCents: figures.priorChangesCents },
    { label: 'This change', amountCents: figures.thisChangeCents },
    { label: 'New contract total', amountCents: figures.newContractCents, emphasis: true },
    {
      label: `Cumulative change (${formatDriftBp(figures.cumulativeDriftBp)} of original)`,
      amountCents: figures.priorChangesCents + figures.thisChangeCents,
    },
  )

  const impact =
    co.schedule_impact_days === 0
      ? 'No schedule impact.'
      : `Schedule impact: ${co.schedule_impact_days > 0 ? '+' : ''}${co.schedule_impact_days} working day${
          Math.abs(co.schedule_impact_days) === 1 ? '' : 's'
        }.`
  const notes = [`Reason: ${reasonLabel(co.reason)}. ${impact}`, (co.description ?? '').trim()]
    .filter(Boolean)
    .join('\n\n')

  const parties = buildPartyBlocks(client, property)

  return {
    kind: 'change_order',
    numberText: input.numberText,
    documentTitle: `Change Order #${co.number}`,
    projectTitle: `${project.title} — ${co.title}`,
    issuedAtISO: co.issued_at,
    expiresAtISO: null,
    letterhead: buildLetterhead(input.company, input.logo),
    client: parties.client,
    property: parties.property,
    detailLevel: 'itemized',
    lines: lines.map((row) => ({
      description: row.description,
      quantity: formatQuantity(Number(row.quantity)),
      unit: row.unit,
      unitPriceCents: row.unit_price_cents,
      amountCents: multiplyCents(row.unit_price_cents, Number(row.quantity)),
      derivation: null,
      isOptional: false,
      groupLabel: (row.group_label ?? '').trim() || null,
    })),
    groups: [],
    totals,
    terms: null,
    notesToClient: notes || null,
    showSignatureBlock: true,
  }
}

export async function generateChangeOrderDocument(
  db: Db,
  params: { companyId: string; id: string; actorId: string },
): Promise<Outcome<{ document: Tables<'document'>; created: boolean }>> {
  const detail = await loadChangeOrder(db, params)
  if (!detail) return { ok: false, status: 404, error: 'Change order not found.' }
  if (detail.changeOrder.status === 'draft') {
    return {
      ok: false,
      status: 409,
      error: 'Issue the change order before generating its document.',
    }
  }
  if (detail.document) return { ok: true, document: detail.document, created: false }

  const { data: company } = await db
    .from('company')
    .select('*')
    .eq('id', params.companyId)
    .maybeSingle()
  if (!company) return { ok: false, status: 404, error: 'Company not found.' }

  const { data: number, error: numberError } = await db.rpc('allocate_document_number', {
    p_company_id: params.companyId,
    p_kind: 'change_order',
  })
  if (numberError || typeof number !== 'number')
    return rpcError(numberError, 'Number allocation failed.')
  const { data: numberText } = await db.rpc('document_number_text', {
    p_kind: 'change_order',
    p_number: number,
  })
  if (typeof numberText !== 'string')
    return { ok: false, status: 500, error: 'Number formatting failed.' }

  const model = buildChangeOrderDocumentModel({
    detail,
    company,
    numberText,
    logo: await loadCompanyLogo(db, company.logo_path),
  })
  const bytes = await renderDocumentPdf(model)
  const sha256 = sha256Hex(bytes)
  const storagePath = documentStoragePath(params.companyId, 'change_order', numberText, 1)

  const { error: uploadError } = await db.storage
    .from(DOCUMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError)
    return { ok: false, status: 500, error: `Storage upload failed: ${uploadError.message}` }

  const { data: recorded, error } = await db.rpc('record_document', {
    p_company_id: params.companyId,
    p_kind: 'change_order',
    p_related_id: params.id,
    p_version: 1,
    p_number: number,
    p_storage_path: storagePath,
    p_sha256: sha256,
    p_byte_size: bytes.length,
    p_actor: params.actorId,
  })
  if (error || !recorded) {
    const { data: raced } = await db
      .from('document')
      .select('*')
      .eq('company_id', params.companyId)
      .eq('kind', 'change_order')
      .eq('related_id', params.id)
      .eq('version', 1)
      .maybeSingle()
    if (raced) return { ok: true, document: raced, created: false }
    return rpcError(error, 'Document was not recorded.')
  }
  return { ok: true, document: recorded as unknown as Tables<'document'>, created: true }
}

/**
 * Issue: recompute from the stored lines, freeze (with the contract context),
 * then take the PDF snapshot. As with estimates, a generation failure after the
 * freeze is reported separately, not as a failure to issue.
 */
export async function issueChangeOrder(
  db: Db,
  params: { companyId: string; id: string; actorId: string },
): Promise<
  Outcome<{
    changeOrder: Tables<'change_order'>
    document: Tables<'document'> | null
    documentError: string | null
  }>
> {
  const detail = await loadChangeOrder(db, params)
  if (!detail) return { ok: false, status: 404, error: 'Change order not found.' }
  if (detail.lines.length === 0)
    return { ok: false, status: 400, error: 'Add at least one line before issuing.' }

  const totals = computeChangeOrderTotals(
    detail.lines.map(rowToDraft),
    detail.changeOrder.tax_rate_bp,
  )
  const { data, error } = await db.rpc('issue_change_order', {
    p_company_id: params.companyId,
    p_id: params.id,
    p_actor: params.actorId,
    p_totals: totalsJson(totals) as Json,
  })
  if (error || !data) return rpcError(error, 'Change order was not issued.')

  const generated = await generateChangeOrderDocument(db, params)
  return {
    ok: true,
    changeOrder: data as unknown as Tables<'change_order'>,
    document: generated.ok ? generated.document : null,
    documentError: generated.ok ? null : generated.error,
  }
}

export async function closeChangeOrder(
  db: Db,
  params: {
    companyId: string
    id: string
    actorId: string
    status: 'void' | 'declined'
    reason: string | null
  },
): Promise<Outcome<{ changeOrder: Tables<'change_order'> }>> {
  const { data, error } = await db.rpc('close_change_order', {
    p_company_id: params.companyId,
    p_id: params.id,
    p_actor: params.actorId,
    p_status: params.status,
    p_reason: (params.reason ?? null) as unknown as string,
  })
  if (error || !data) return rpcError(error, 'Change order was not updated.')
  return { ok: true, changeOrder: data as unknown as Tables<'change_order'> }
}

// ---------------------------------------------------------------------------
// Work gate (C12 item 4): warn, never block — and record that the warning was seen
// ---------------------------------------------------------------------------

export type WorkGateContext = 'project_view' | 'field_capture' | 'phase_log' | 'time_entry'

/**
 * Record that a person was shown "NOT APPROVED — do not proceed" for these
 * change orders and chose to continue. The record is evidence in its own right:
 * "you were told it wasn't signed" is half of most change-order disputes.
 *
 * Exported for C15/C16: logging a phase or a time entry against a project with
 * unsigned change orders must call this after the person acknowledges.
 */
export async function acknowledgeWorkGate(
  db: Db,
  params: {
    companyId: string
    projectId: string
    actorId: string
    actorEmail: string
    context: WorkGateContext
    ip: string | null
    userAgent: string | null
    /** C17: captured without signal, so the warning could not be shown at the time. */
    offline?: boolean
  },
): Promise<Outcome<{ acknowledged: number; eventId: string | null }>> {
  const contract = await loadProjectContract(db, params)
  if (contract.unsigned.length === 0) return { ok: true, acknowledged: 0, eventId: null }

  const { data, error } = await db
    .from('audit_event')
    .insert({
      company_id: params.companyId,
      entity_type: 'project',
      entity_id: params.projectId,
      action: params.offline ? 'work_gate.offline_capture' : 'work_gate.acknowledged',
      actor_user_id: params.actorId,
      actor_label: params.actorEmail,
      ip: params.ip,
      user_agent: params.userAgent,
      detail: {
        context: params.context,
        warning: params.offline
          ? 'Captured without signal: the NOT APPROVED warning could not be shown at the time'
          : 'NOT APPROVED — do not proceed',
        change_orders: contract.unsigned.map((c) => ({
          id: c.id,
          number: c.number,
          status: c.status,
          total_cents: c.total_cents,
        })),
      } as unknown as NonNullable<Json>,
    })
    .select('id')
    .single()
  if (error || !data)
    return { ok: false, status: 500, error: error?.message ?? 'Acknowledgement not recorded.' }
  return { ok: true, acknowledged: contract.unsigned.length, eventId: data.id }
}
