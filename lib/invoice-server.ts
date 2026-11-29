import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@/types/supabase'
import type { Tables } from '@/types/db'
import {
  DOCUMENTS_BUCKET,
  buildLetterhead,
  buildPartyBlocks,
  documentStoragePath,
  loadCompanyLogo,
  loadVerifiedDocumentBytes,
  sha256Hex,
} from '@/lib/document-server'
import { formatDateStable } from '@/lib/dates'
import { renderDocumentPdf, type DocumentModel, type DocumentTotalRow } from '@/lib/pdf'
import { sendEmail } from '@/lib/email'
import { UNGROUPED_LABEL, isBillable } from '@/lib/estimate'
import { rowToDraft as estimateRowToDraft } from '@/lib/estimate-server'
import {
  addDays,
  agingReport,
  allocateExactly,
  depositFromPolicy,
  extended,
  finalLine,
  plausibleToday,
  progressByPercent,
  progressBySelection,
  scaledLineValue,
  taxPortion,
  type AgingInvoice,
  type BillableGroup,
  type ContractBasis,
  type DraftLine,
} from '@/lib/invoice'

/**
 * Invoicing (C13) — server side. Every amount on a draft is computed here from
 * stored rows; nothing billed is ever a number a browser sent, except the
 * free-text lines of a standalone invoice and the amount of a credit note,
 * which are validated and capped by the database at issue.
 */

type Db = SupabaseClient<Database>
export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

const CONTRACT_KINDS = ['deposit', 'progress', 'final'] as const
const COUNTED = ['issued', 'partially_paid', 'paid', 'written_off']

function rpcError(
  error: { message: string; code?: string } | null,
  fallback: string,
): { ok: false; status: number; error: string } {
  const code = error?.code
  const status =
    code === 'P0002'
      ? 404
      : code === '23514'
        ? 409
        : code === '22000' || code === '42501'
          ? 409
          : 500
  return { ok: false, status, error: error?.message ?? fallback }
}

// ---------------------------------------------------------------------------
// Billing context
// ---------------------------------------------------------------------------

export type InvoiceWithLines = Tables<'invoice'> & { lines: Tables<'invoice_line'>[] }

export interface SelectableUnit {
  key: string
  label: string
  groupKey: string
  valueCents: number
  billedCents: number
}

export interface BillingContext {
  project: Tables<'project'>
  client: Tables<'client'> | null
  property: Tables<'property'> | null
  company: Tables<'company'>
  estimate: Tables<'estimate'> | null
  basis: ContractBasis | null
  groups: BillableGroup[]
  units: SelectableUnit[]
  invoices: InvoiceWithLines[]
  /** What a deposit invoice would bill now, or 0 when one already exists. */
  suggestedDepositCents: number
}

export async function loadBillingContext(
  db: Db,
  params: { companyId: string; projectId: string },
): Promise<BillingContext | null> {
  const { companyId, projectId } = params
  const { data: project } = await db
    .from('project')
    .select('*, property:property_id ( *, client:client_id ( * ) )')
    .eq('id', projectId)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return null
  const joined = project as unknown as Tables<'project'> & {
    property: (Tables<'property'> & { client: Tables<'client'> | null }) | null
  }

  const [{ data: company }, { data: estimate }, { data: cos }, { data: invoices }] =
    await Promise.all([
      db.from('company').select('*').eq('id', companyId).single(),
      db
        .from('estimate')
        .select('*')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .eq('status', 'approved')
        .is('deleted_at', null)
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('change_order')
        .select('*, lines:change_order_line(*)')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .eq('status', 'approved')
        .order('number'),
      db
        .from('invoice')
        .select('*, lines:invoice_line(*)')
        .eq('company_id', companyId)
        .eq('project_id', projectId)
        .order('created_at'),
    ])
  if (!company) return null

  const allInvoices = ((invoices ?? []) as unknown as InvoiceWithLines[]).map((i) => ({
    ...i,
    lines: [...i.lines].sort((a, b) => a.sort_order - b.sort_order),
  }))
  const base = {
    project: joined,
    client: joined.property?.client ?? null,
    property: joined.property,
    company,
    invoices: allInvoices,
  }
  if (!estimate) {
    return { ...base, estimate: null, basis: null, groups: [], units: [], suggestedDepositCents: 0 }
  }

  const { data: estLines } = await db
    .from('estimate_line')
    .select('*')
    .eq('estimate_id', estimate.id)
    .order('sort_order')
  const approved = (cos ?? []) as unknown as Array<
    Tables<'change_order'> & { lines: Tables<'change_order_line'>[] }
  >

  const { data: pos } = await db.rpc('project_billing_position', {
    p_company_id: companyId,
    p_project_id: projectId,
  })
  const position = (
    pos as unknown as Array<{
      contract_total_cents: number
      contract_tax_cents: number
      billed_cents: number
      billed_tax_cents: number
    }>
  )?.[0]

  const counted = allInvoices.filter((i) => COUNTED.includes(i.status))
  const contractInvoices = counted.filter((i) =>
    (CONTRACT_KINDS as readonly string[]).includes(i.kind),
  )
  const depositBilled = contractInvoices
    .filter((i) => i.kind === 'deposit')
    .reduce((s, i) => s + i.total_cents - i.credited_cents, 0)
  const depositApplied = contractInvoices
    .flatMap((i) => i.lines)
    .filter((l) => l.source_key === 'deposit_applied')
    .reduce((s, l) => s - l.amount_cents, 0)

  // Billed tax must be NET of credit notes against contract invoices, or the
  // final invoice cannot restore the tax a credit took back and the project's
  // tax portions stop summing to the contract tax (found by invoice-db.test).
  // Computed here rather than taken from project_billing_position(), whose
  // billed_tax_cents does not net credit notes; the over-billing guard there
  // uses amounts only, which ARE net of credits.
  const contractIds = new Set(contractInvoices.map((i) => i.id))
  const billedTax =
    contractInvoices.reduce((s, i) => s + i.tax_portion_cents, 0) +
    counted
      .filter(
        (i) =>
          i.kind === 'credit_note' && i.credits_invoice_id && contractIds.has(i.credits_invoice_id),
      )
      .reduce((s, i) => s + i.tax_portion_cents, 0)

  const basis: ContractBasis = {
    contractTotalCents: Number(position?.contract_total_cents ?? estimate.total_cents),
    contractTaxCents: Number(position?.contract_tax_cents ?? estimate.tax_cents),
    billedCents: Number(position?.billed_cents ?? 0),
    billedTaxCents: billedTax,
    depositBilledCents: depositBilled,
    depositAppliedCents: depositApplied,
  }

  // Estimate phase groups: billable subtotal per group label, scaled exactly to the estimate total.
  const billable = (estLines ?? []).filter((l) => isBillable(estimateRowToDraft(l)))
  const groupLabels: string[] = []
  const groupSubtotal = new Map<string, number>()
  for (const l of billable) {
    const label = (l.group_label ?? '').trim() || UNGROUPED_LABEL
    if (!groupSubtotal.has(label)) groupLabels.push(label)
    groupSubtotal.set(
      label,
      (groupSubtotal.get(label) ?? 0) + extended(l.unit_price_cents, Number(l.quantity)),
    )
  }
  const groupValues = allocateExactly(
    estimate.total_cents,
    groupLabels.map((g) => Math.max(0, groupSubtotal.get(g) ?? 0)),
  )

  const lineGroup = new Map<string, string>()
  for (const l of billable)
    lineGroup.set(`eline:${l.id}`, `group:${(l.group_label ?? '').trim() || UNGROUPED_LABEL}`)
  for (const co of approved)
    for (const l of co.lines) lineGroup.set(`coline:${l.id}`, `co:${co.id}`)

  const billedByKey = new Map<string, number>()
  for (const line of contractInvoices.flatMap((i) => i.lines)) {
    if (!line.source_key) continue
    const groupKey =
      line.source_key.startsWith('group:') || line.source_key.startsWith('co:')
        ? line.source_key
        : lineGroup.get(line.source_key)
    if (groupKey) billedByKey.set(groupKey, (billedByKey.get(groupKey) ?? 0) + line.amount_cents)
    if (line.source_key.startsWith('eline:') || line.source_key.startsWith('coline:')) {
      billedByKey.set(line.source_key, (billedByKey.get(line.source_key) ?? 0) + line.amount_cents)
    }
  }

  const groups: BillableGroup[] = [
    ...groupLabels.map((label, i) => ({
      key: `group:${label}`,
      label,
      valueCents: groupValues[i]!,
      billedCents: billedByKey.get(`group:${label}`) ?? 0,
    })),
    ...approved.map((co) => ({
      key: `co:${co.id}`,
      label: `Change Order #${co.number} — ${co.title}`,
      valueCents: co.total_cents,
      billedCents: billedByKey.get(`co:${co.id}`) ?? 0,
    })),
  ]

  const units: SelectableUnit[] = [
    ...billable.map((l) => ({
      key: `eline:${l.id}`,
      label: l.description,
      groupKey: lineGroup.get(`eline:${l.id}`)!,
      valueCents: scaledLineValue(
        extended(l.unit_price_cents, Number(l.quantity)),
        estimate.subtotal_cents,
        estimate.total_cents,
      ),
      billedCents: billedByKey.get(`eline:${l.id}`) ?? 0,
    })),
    ...approved.flatMap((co) =>
      co.lines.map((l) => ({
        key: `coline:${l.id}`,
        label: `CO #${co.number}: ${l.description}`,
        groupKey: `co:${co.id}`,
        valueCents: scaledLineValue(
          extended(l.unit_price_cents, Number(l.quantity)),
          co.subtotal_cents,
          co.total_cents,
        ),
        billedCents: billedByKey.get(`coline:${l.id}`) ?? 0,
      })),
    ),
  ]

  const hasDeposit = allInvoices.some((i) => i.kind === 'deposit' && i.status !== 'void')
  const agreedDeposit =
    estimate.deposit_due_cents > 0
      ? estimate.deposit_due_cents
      : depositFromPolicy(estimate.total_cents, {
          depositPct: company.deposit_pct,
          depositFixedCents: company.deposit_fixed_cents,
        })

  return {
    ...base,
    estimate,
    basis,
    groups,
    units,
    suggestedDepositCents: hasDeposit ? 0 : agreedDeposit,
  }
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

async function insertDraft(
  db: Db,
  params: {
    companyId: string
    projectId: string
    actorId: string
    kind: Tables<'invoice'>['kind']
    estimateId: string | null
    creditsInvoiceId?: string | null
    title: string
    terms?: string | null
    notes?: string | null
    lines: DraftLine[]
  },
): Promise<Outcome<{ invoice: Tables<'invoice'> }>> {
  if (params.lines.length === 0)
    return { ok: false, status: 409, error: 'There is nothing left to bill.' }
  const { data, error } = await db.rpc('create_invoice_draft', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_actor: params.actorId,
    p_kind: params.kind,
    p_estimate_id: params.estimateId as unknown as string,
    p_credits_invoice_id: (params.creditsInvoiceId ?? null) as unknown as string,
    p_title: params.title,
    p_terms: (params.terms ?? null) as unknown as string,
    p_notes: (params.notes ?? null) as unknown as string,
    p_lines: params.lines as unknown as Json,
  })
  if (error || !data) return rpcError(error, 'Invoice draft was not created.')
  return { ok: true, invoice: data as unknown as Tables<'invoice'> }
}

function termsText(company: Tables<'company'>): string {
  return `Payment due within ${company.payment_terms_days} days of the invoice date.`
}

export type DraftRequest =
  | { kind: 'deposit' }
  | { kind: 'progress'; mode: 'percent'; percents: Record<string, number> }
  | { kind: 'progress'; mode: 'lines'; keys: string[] }
  | { kind: 'final' }
  | {
      kind: 'standalone'
      title: string
      lines: Array<{ description: string; amount_cents: number }>
    }
  | { kind: 'credit_note'; invoiceId: string; amount_cents: number; reason: string }

export async function createInvoiceDraft(
  db: Db,
  params: { companyId: string; projectId: string; actorId: string; request: DraftRequest },
): Promise<Outcome<{ invoice: Tables<'invoice'> }>> {
  const ctx = await loadBillingContext(db, params)
  if (!ctx) return { ok: false, status: 404, error: 'Project not found.' }
  const { request: r } = params
  const common = {
    companyId: params.companyId,
    projectId: params.projectId,
    actorId: params.actorId,
    estimateId: ctx.estimate?.id ?? null,
    terms: termsText(ctx.company),
  }

  if (r.kind === 'standalone') {
    const title = (r.title ?? '').trim()
    if (!title) return { ok: false, status: 400, error: 'A standalone invoice needs a title.' }
    if (!Array.isArray(r.lines) || r.lines.length === 0 || r.lines.length > 100) {
      return { ok: false, status: 400, error: 'Add between 1 and 100 lines.' }
    }
    const lines: DraftLine[] = []
    for (const [i, l] of r.lines.entries()) {
      const d = typeof l.description === 'string' ? l.description.trim() : ''
      if (!d || d.length > 500)
        return { ok: false, status: 400, error: `Line ${i + 1}: description required.` }
      if (
        !Number.isInteger(l.amount_cents) ||
        l.amount_cents < 0 ||
        l.amount_cents > 2_000_000_000
      ) {
        return {
          ok: false,
          status: 400,
          error: `Line ${i + 1}: amount must be non-negative integer cents.`,
        }
      }
      lines.push({
        description: d,
        source_key: 'standalone',
        percent_complete: null,
        amount_cents: l.amount_cents,
        tax_portion_cents: 0,
      })
    }
    return insertDraft(db, { ...common, kind: 'standalone', title, lines })
  }

  if (r.kind === 'credit_note') {
    const target = ctx.invoices.find((i) => i.id === r.invoiceId)
    if (!target)
      return { ok: false, status: 404, error: 'Invoice to credit not found on this project.' }
    const reason = (r.reason ?? '').trim()
    if (!reason) return { ok: false, status: 400, error: 'A credit note needs a reason.' }
    if (!Number.isInteger(r.amount_cents) || r.amount_cents <= 0) {
      return { ok: false, status: 400, error: 'Credit amount must be positive integer cents.' }
    }
    const share =
      target.total_cents === 0
        ? 0
        : Math.round((r.amount_cents * target.tax_portion_cents) / target.total_cents)
    return insertDraft(db, {
      ...common,
      kind: 'credit_note',
      creditsInvoiceId: target.id,
      title: `Credit note against ${target.number_text ?? 'invoice'}`,
      notes: reason,
      terms: null,
      lines: [
        {
          description: `Credit against ${target.number_text}: ${reason}`.slice(0, 500),
          source_key: 'credit',
          percent_complete: null,
          amount_cents: -r.amount_cents,
          tax_portion_cents: -share,
        },
      ],
    })
  }

  if (!ctx.estimate || !ctx.basis) {
    return {
      ok: false,
      status: 409,
      error: 'This project has no approved estimate, so there is no contract to bill.',
    }
  }

  if (r.kind === 'deposit') {
    if (ctx.suggestedDepositCents <= 0) {
      return {
        ok: false,
        status: 409,
        error:
          'A deposit invoice already exists, or no deposit was agreed (estimate terms and company policy are both zero).',
      }
    }
    const amount = Math.min(
      ctx.suggestedDepositCents,
      ctx.basis.contractTotalCents - ctx.basis.billedCents,
    )
    return insertDraft(db, {
      ...common,
      kind: 'deposit',
      title: 'Deposit',
      lines: [
        {
          description: `Deposit on estimate v${ctx.estimate.version}${ctx.estimate.title ? ` — ${ctx.estimate.title}` : ''}`,
          source_key: 'deposit',
          percent_complete: null,
          amount_cents: amount,
          tax_portion_cents: taxPortion(amount, ctx.basis),
        },
      ],
    })
  }

  if (r.kind === 'progress') {
    let lines: DraftLine[]
    if (r.mode === 'percent') {
      const percents: Record<string, number> = {}
      for (const [k, v] of Object.entries(r.percents ?? {})) {
        const n = Number(v)
        if (!ctx.groups.some((g) => g.key === k))
          return { ok: false, status: 400, error: `Unknown group ${k}.` }
        if (!Number.isFinite(n) || n < 0 || n > 100)
          return { ok: false, status: 400, error: 'Percent complete must be 0–100.' }
        percents[k] = n
      }
      lines = progressByPercent(ctx.groups, percents, ctx.basis)
    } else {
      const chosen = ctx.units.filter((u) => (r.keys ?? []).includes(u.key))
      if (chosen.length === 0)
        return { ok: false, status: 400, error: 'Select at least one line to bill.' }
      lines = progressBySelection(chosen, ctx.basis)
    }
    if (lines.every((l) => l.amount_cents <= 0)) {
      return { ok: false, status: 409, error: 'Nothing new to bill at those percentages.' }
    }
    const n = ctx.invoices.filter((i) => i.kind === 'progress' && i.status !== 'void').length + 1
    return insertDraft(db, { ...common, kind: 'progress', title: `Progress billing #${n}`, lines })
  }

  if (r.kind === 'final') {
    const line = finalLine(ctx.basis)
    if (!line) return { ok: false, status: 409, error: 'The contract is fully billed.' }
    return insertDraft(db, { ...common, kind: 'final', title: 'Final invoice', lines: [line] })
  }

  return { ok: false, status: 400, error: 'Unknown invoice kind.' }
}

export async function deleteInvoiceDraft(
  db: Db,
  params: { companyId: string; id: string },
): Promise<Outcome<object>> {
  const { data, error } = await db
    .from('invoice')
    .delete()
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .eq('status', 'draft')
    .select('id')
  if (error) return rpcError(error, 'Draft not deleted.')
  if (!data?.length)
    return {
      ok: false,
      status: 404,
      error: 'Draft not found (an issued invoice is voided, not deleted).',
    }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Load one, document, issue, close
// ---------------------------------------------------------------------------

export interface InvoiceDetail {
  invoice: InvoiceWithLines
  project: Tables<'project'>
  client: Tables<'client'> | null
  property: Tables<'property'> | null
  credits: Tables<'invoice'> | null
  creditNotes: Tables<'invoice'>[]
  reminders: Tables<'invoice_reminder'>[]
  document: Tables<'document'> | null
}

export async function loadInvoice(
  db: Db,
  params: { companyId: string; id: string },
): Promise<InvoiceDetail | null> {
  const { data: inv } = await db
    .from('invoice')
    .select('*, lines:invoice_line(*)')
    .eq('id', params.id)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!inv) return null
  const invoice = inv as unknown as InvoiceWithLines
  invoice.lines = [...invoice.lines].sort((a, b) => a.sort_order - b.sort_order)

  const [
    { data: project },
    { data: credits },
    { data: creditNotes },
    { data: reminders },
    { data: document },
  ] = await Promise.all([
    db
      .from('project')
      .select('*, property:property_id ( *, client:client_id ( * ) )')
      .eq('id', invoice.project_id)
      .eq('company_id', params.companyId)
      .single(),
    invoice.credits_invoice_id
      ? db.from('invoice').select('*').eq('id', invoice.credits_invoice_id).maybeSingle()
      : Promise.resolve({ data: null }),
    db
      .from('invoice')
      .select('*')
      .eq('credits_invoice_id', invoice.id)
      .eq('company_id', params.companyId),
    db
      .from('invoice_reminder')
      .select('*')
      .eq('invoice_id', invoice.id)
      .order('sent_at', { ascending: false }),
    invoice.pdf_document_id
      ? db.from('document').select('*').eq('id', invoice.pdf_document_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const joined = project as unknown as Tables<'project'> & {
    property: (Tables<'property'> & { client: Tables<'client'> | null }) | null
  }
  return {
    invoice,
    project: joined,
    client: joined?.property?.client ?? null,
    property: joined?.property ?? null,
    credits: (credits as Tables<'invoice'> | null) ?? null,
    creditNotes: creditNotes ?? [],
    reminders: reminders ?? [],
    document: (document as Tables<'document'> | null) ?? null,
  }
}

export function buildInvoiceDocumentModel(input: {
  detail: Pick<InvoiceDetail, 'invoice' | 'project' | 'client' | 'property' | 'credits'>
  company: Tables<'company'>
}): DocumentModel {
  const { invoice: inv, project, client, property, credits } = input.detail
  if (!inv.number_text || !inv.issued_at || !inv.issue_date || !inv.due_date) {
    throw new Error('Only an issued invoice has a document.')
  }
  const isCredit = inv.kind === 'credit_note'
  const totals: DocumentTotalRow[] = [
    {
      label: isCredit ? 'Credit total' : 'Invoice total',
      amountCents: inv.total_cents,
      emphasis: true,
    },
  ]
  if (inv.tax_portion_cents !== 0) {
    totals.push({ label: 'Includes sales tax of', amountCents: inv.tax_portion_cents })
  }
  if (inv.contract_total_cents !== null && inv.billed_before_cents !== null) {
    totals.push(
      {
        label: 'Contract total (approved estimate + approved change orders)',
        amountCents: inv.contract_total_cents,
      },
      { label: 'Billed before this invoice', amountCents: inv.billed_before_cents },
      {
        label: 'Remaining on contract after this invoice',
        amountCents: inv.contract_total_cents - inv.billed_before_cents - inv.total_cents,
      },
    )
  }

  const parties = buildPartyBlocks(client, property)
  const dueLine = isCredit
    ? `Applied as a credit to ${credits?.number_text ?? 'the invoice referenced'}.`
    : `Payment due by ${formatDateStable(`${inv.due_date}T00:00:00Z`)}.`

  return {
    kind: 'invoice',
    numberText: inv.number_text,
    documentTitle: isCredit
      ? 'Credit Note'
      : inv.kind === 'standalone'
        ? 'Invoice'
        : `Invoice — ${capitalize(inv.kind)}`,
    projectTitle: `${project.title} — ${inv.title}`,
    issuedAtISO: `${inv.issue_date}T00:00:00Z`,
    expiresAtISO: null,
    letterhead: buildLetterhead(input.company, null),
    client: parties.client,
    property: parties.property,
    detailLevel: 'itemized',
    lines: inv.lines.map((l) => ({
      description: l.description,
      quantity: '1',
      unit: 'ea',
      unitPriceCents: l.amount_cents,
      amountCents: l.amount_cents,
      derivation: null,
      isOptional: false,
      groupLabel: null,
    })),
    groups: [],
    totals,
    terms: inv.terms,
    notesToClient: [dueLine, (inv.notes ?? '').trim()].filter(Boolean).join('\n\n'),
    showSignatureBlock: false,
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export async function generateInvoiceDocument(
  db: Db,
  params: { companyId: string; id: string; actorId: string | null },
): Promise<Outcome<{ document: Tables<'document'> }>> {
  const detail = await loadInvoice(db, params)
  if (!detail) return { ok: false, status: 404, error: 'Invoice not found.' }
  if (detail.invoice.status === 'draft')
    return { ok: false, status: 409, error: 'Issue the invoice first.' }
  if (detail.document) return { ok: true, document: detail.document }

  const { data: company } = await db.from('company').select('*').eq('id', params.companyId).single()
  if (!company) return { ok: false, status: 404, error: 'Company not found.' }
  const model = buildInvoiceDocumentModel({ detail, company })
  model.letterhead = buildLetterhead(company, await loadCompanyLogo(db, company.logo_path))
  const bytes = await renderDocumentPdf(model)
  const sha256 = sha256Hex(bytes)
  const docKind = detail.invoice.kind === 'credit_note' ? 'credit_note' : 'invoice'
  const storagePath = documentStoragePath(params.companyId, docKind, detail.invoice.number_text!, 1)

  const { error: uploadError } = await db.storage
    .from(DOCUMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError)
    return { ok: false, status: 500, error: `Storage upload failed: ${uploadError.message}` }

  const { data: recorded, error } = await db.rpc('record_document', {
    p_company_id: params.companyId,
    p_kind: docKind,
    p_related_id: params.id,
    p_version: 1,
    p_number: detail.invoice.number!,
    p_storage_path: storagePath,
    p_sha256: sha256,
    p_byte_size: bytes.length,
    ...(params.actorId ? { p_actor: params.actorId } : {}),
  })
  if (error || !recorded) return rpcError(error, 'Document was not recorded.')
  return { ok: true, document: recorded as unknown as Tables<'document'> }
}

export async function issueInvoice(
  db: Db,
  params: { companyId: string; id: string; actorId: string; issueDate?: string },
): Promise<Outcome<{ invoice: Tables<'invoice'>; documentError: string | null }>> {
  const { data: company } = await db
    .from('company')
    .select('payment_terms_days')
    .eq('id', params.companyId)
    .single()
  if (!company) return { ok: false, status: 404, error: 'Company not found.' }
  const issueDate = plausibleToday(params.issueDate)
  const dueDate = addDays(issueDate, company.payment_terms_days)

  const { data, error } = await db.rpc('issue_invoice', {
    p_company_id: params.companyId,
    p_id: params.id,
    p_actor: params.actorId,
    p_issue_date: issueDate,
    p_due_date: dueDate,
  })
  if (error || !data) return rpcError(error, 'Invoice was not issued.')
  const doc = await generateInvoiceDocument(db, params)
  return {
    ok: true,
    invoice: data as unknown as Tables<'invoice'>,
    documentError: doc.ok ? null : doc.error,
  }
}

export async function closeInvoice(
  db: Db,
  params: {
    companyId: string
    id: string
    actorId: string
    status: 'void' | 'written_off'
    reason: string
  },
): Promise<Outcome<{ invoice: Tables<'invoice'> }>> {
  const { data, error } = await db.rpc('close_invoice', {
    p_company_id: params.companyId,
    p_id: params.id,
    p_actor: params.actorId,
    p_status: params.status,
    p_reason: params.reason,
  })
  if (error || !data) return rpcError(error, 'Invoice was not updated.')
  return { ok: true, invoice: data as unknown as Tables<'invoice'> }
}

// ---------------------------------------------------------------------------
// Reminders (manual only — automated scheduling is deliberately out of scope)
// ---------------------------------------------------------------------------

export async function sendInvoiceReminder(
  db: Db,
  params: {
    companyId: string
    id: string
    actorId: string
    channel: 'email' | 'logged'
    message?: string | null
  },
): Promise<Outcome<{ reminder: Tables<'invoice_reminder'> }>> {
  const detail = await loadInvoice(db, params)
  if (!detail) return { ok: false, status: 404, error: 'Invoice not found.' }
  const inv = detail.invoice
  if (
    !['issued', 'partially_paid'].includes(inv.status) ||
    inv.kind === 'credit_note' ||
    (inv.balance_cents ?? 0) <= 0
  ) {
    return { ok: false, status: 409, error: 'Only an open invoice with a balance can be chased.' }
  }
  const { data: company } = await db.from('company').select('*').eq('id', params.companyId).single()
  const message = (params.message ?? '').trim().slice(0, 5000) || null

  let outcome: 'sent' | 'failed' | 'not_configured' | 'logged' = 'logged'
  let providerId: string | null = null
  let errorText: string | null = null
  const recipients =
    params.channel === 'email' ? (detail.client?.emails ?? []).filter(Boolean).slice(0, 5) : []

  if (params.channel === 'email') {
    if (recipients.length === 0)
      return { ok: false, status: 409, error: 'The client has no email address on file.' }
    let attachment: Uint8Array | null = null
    if (detail.document) {
      const loaded = await loadVerifiedDocumentBytes(db, detail.document)
      if (loaded.ok) attachment = loaded.bytes
    }
    const name = (company?.legal_name ?? '').trim() || company?.name || 'Your contractor'
    const result = await sendEmail({
      to: recipients,
      subject: `Reminder: ${inv.number_text} — balance due ${formatDateStable(`${inv.due_date}T00:00:00Z`)}`,
      text:
        `${message ? `${message}\n\n` : ''}` +
        `This is a reminder that invoice ${inv.number_text} for ${detail.project.title} has a balance of ` +
        `$${((inv.balance_cents ?? 0) / 100).toFixed(2)}, due ${formatDateStable(`${inv.due_date}T00:00:00Z`)}.\n\n` +
        `Questions? Contact ${name}${company?.email ? ` at ${company.email}` : ''}${company?.phone ? ` or ${company.phone}` : ''}.`,
      replyTo: company?.email ?? null,
      attachments: attachment ? [{ filename: `${inv.number_text}.pdf`, content: attachment }] : [],
    })
    outcome = result.status
    if (result.status === 'sent') providerId = result.providerId
    if (result.status === 'failed') errorText = result.error.slice(0, 1000)
  }

  const { data: reminder, error } = await db
    .from('invoice_reminder')
    .insert({
      company_id: params.companyId,
      invoice_id: inv.id,
      sent_by: params.actorId,
      channel: params.channel,
      recipients,
      outcome,
      message,
      provider_id: providerId,
      error: errorText,
    })
    .select()
    .single()
  if (error || !reminder) return rpcError(error, 'Reminder was not recorded.')
  await db.from('invoice').update({ last_reminded_at: reminder.sent_at }).eq('id', inv.id)
  return { ok: true, reminder }
}

// ---------------------------------------------------------------------------
// Aging — "who owes me money"
// ---------------------------------------------------------------------------

export async function companyAging(db: Db, params: { companyId: string; today?: string }) {
  const { data } = await db
    .from('invoice')
    .select(
      'id, number_text, project_id, due_date, balance_cents, status, kind, project:project_id ( title, property:property_id ( client:client_id ( id, name ) ) )',
    )
    .eq('company_id', params.companyId)
    .in('status', ['issued', 'partially_paid'])
    .gt('balance_cents', 0)
  const rows: AgingInvoice[] = (data ?? []).map((r) => {
    const p = r.project as unknown as {
      title: string
      property: { client: { id: string; name: string } | null } | null
    } | null
    return {
      id: r.id,
      number_text: r.number_text,
      project_id: r.project_id,
      project_title: p?.title ?? null,
      client_id: p?.property?.client?.id ?? null,
      client_name: p?.property?.client?.name ?? null,
      due_date: r.due_date!,
      balance_cents: r.balance_cents ?? 0,
      status: r.status,
      kind: r.kind,
    }
  })
  // Any date is accepted here (tests age invoices by moving "today"); the API
  // route clamps a browser-supplied date with plausibleToday().
  return agingReport(rows, params.today ?? plausibleToday(undefined))
}
