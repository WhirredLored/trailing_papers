import { formatCentsStable, type Cents } from '@/lib/money'
import { formatDateStable, formatSigningInstant } from '@/lib/dates'
import type { Letterhead } from '@/lib/pdf'
import { certificateRows, type CertificateEntry } from '@/lib/signature-pdf'

/**
 * C19 — the project evidence packet, as content.
 *
 * buildPacketModel() is pure: it takes every row the packet could need and the
 * packet's own settings (scope, cut-off, client or internal mode) and returns
 * exactly what the PDF prints, section by section. The renderer in
 * lib/packet-pdf.ts draws this model and nothing else, so what the redaction
 * leaves out is decided here once, and the tests assert on this model and on
 * the text decoded back out of the rendered PDF.
 *
 * Determinism: no clock, no Intl. Every instant comes from a row or from the
 * packet's frozen `as_of`; every sort has a total order (time, then id).
 */

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export type PacketScope = 'project' | 'dates' | 'phase'

export interface PacketSettings {
  numberText: string
  scope: PacketScope
  /** Inclusive YYYY-MM-DD (UTC), for scope 'dates'. */
  fromDate: string | null
  toDate: string | null
  phaseId: string | null
  includeInternal: boolean
  /** The record as of this instant: nothing later is in the packet. */
  asOfISO: string
}

export interface PacketEstimateLine {
  description: string
  quantity: string
  unit: string
  unitPriceCents: number
  unitCostCents: number
  amountCents: number
  isOptional: boolean
  isSelected: boolean
}

export interface PacketEstimate {
  id: string
  version: number
  title: string
  status: string
  issuedAt: string
  expiresAt: string | null
  revisedFromId: string | null
  totalCents: number
  subtotalCents: number
  discountCents: number
  taxCents: number
  estimatedCostCents: number
  marginCents: number
  marginBp: number
  internalNotes: string | null
  documentNumberText: string | null
  documentSha256: string | null
  lines: PacketEstimateLine[]
}

export interface PacketChangeOrderLine {
  description: string
  quantity: string
  unit: string
  unitPriceCents: number
  unitCostCents: number
}

export interface PacketChangeOrder {
  id: string
  numberText: string
  title: string
  reason: string
  description: string | null
  issuedAt: string
  /** When the client signed it, from the signature row. */
  signedAt: string | null
  declinedAt: string | null
  voidedAt: string | null
  voidReason: string | null
  totalCents: number
  scheduleImpactDays: number | null
  documentNumberText: string | null
  documentSha256: string | null
  lines: PacketChangeOrderLine[]
}

export interface PacketSignature {
  entry: CertificateEntry
  sourceNumberText: string
  sourceSha256: string
}

export interface PacketInvoice {
  id: string
  numberText: string
  kind: string
  title: string
  status: string
  issuedAt: string
  issueDate: string
  dueDate: string
  totalCents: number
  amountPaidCents: number
  creditedCents: number
  balanceCents: number
  creditsNumberText: string | null
  voidedAt: string | null
  writtenOffAt: string | null
}

export interface PacketRefund {
  amountCents: number
  reason: string | null
  status: string
  createdAt: string
}

export interface PacketPayment {
  id: string
  invoiceId: string
  invoiceNumberText: string
  method: string
  status: string
  amountCents: number
  feeCents: number
  netCents: number | null
  /** Settled time for card/ACH, or the received date for a recorded payment. */
  paidAt: string
  reference: string | null
  refunds: PacketRefund[]
}

export interface PacketPhase {
  id: string
  name: string
  status: string
  sortOrder: number
  estimatedHours: number | null
  notes: string | null
  completedAt: string | null
}

export interface PacketTimeEntry {
  id: string
  phaseId: string
  userName: string
  startedAt: string
  endedAt: string | null
  note: string | null
}

export interface PacketPhoto {
  id: string
  phaseId: string
  sessionId: string
  sessionKind: string
  sessionNotes: string | null
  capturedAt: string
  caption: string | null
  checklistLabel: string | null
  internalOnly: boolean
  sha256: string
  lat: number | null
  lon: number | null
  /** JPEG bytes of the stored thumbnail, embedded in the PDF. */
  thumbnail: Uint8Array | null
}

export type AccessKind = 'link_created' | 'viewed' | 'signed' | 'link_revoked'

export interface PacketAccessEvent {
  documentNumberText: string
  kind: AccessKind
  at: string
  ip: string | null
  userAgent: string | null
  /** For 'signed': who signed. */
  who: string | null
}

export interface PacketInput {
  settings: PacketSettings
  letterhead: Letterhead
  project: { title: string; status: string; scopeSummary: string | null }
  client: {
    name: string
    companyName: string | null
    emails: string[]
    phones: string[]
    notes: string | null
  }
  property: { lines: string[]; notes: string | null; accessNotes: string | null }
  estimates: PacketEstimate[]
  changeOrders: PacketChangeOrder[]
  signatures: PacketSignature[]
  invoices: PacketInvoice[]
  payments: PacketPayment[]
  phases: PacketPhase[]
  timeEntries: PacketTimeEntry[]
  photos: PacketPhoto[]
  access: PacketAccessEvent[]
}

// ---------------------------------------------------------------------------
// Output: blocks the renderer draws
// ---------------------------------------------------------------------------

export interface KvRow {
  label: string
  value: string
  mono?: boolean
}

export interface TableColumn {
  label: string
  /** Share of the content width; columns are laid out left to right. */
  width: number
  align?: 'left' | 'right'
}

export type PacketBlock =
  | { t: 'heading'; text: string }
  | { t: 'para'; text: string; soft?: boolean }
  | { t: 'marker'; text: string }
  | { t: 'kv'; rows: KvRow[] }
  | { t: 'table'; columns: TableColumn[]; rows: string[][]; totalRow?: string[] }
  | { t: 'signature'; caption: string; image: Uint8Array | null; typedName: string | null }
  | { t: 'photo'; photoId: string; image: Uint8Array | null; lines: string[] }
  | { t: 'pageBreak' }

export interface PacketSection {
  key: 'contract' | 'signatures' | 'payments' | 'phases' | 'photos' | 'access'
  title: string
  /** One line for the cover-page manifest. */
  summary: string
  blocks: PacketBlock[]
}

export interface PacketModel {
  numberText: string
  asOfISO: string
  includeInternal: boolean
  letterhead: Letterhead
  title: string
  cover: { rows: KvRow[]; modeStatement: string; scopeStatement: string }
  sections: PacketSection[]
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const money = (c: number) => `$${formatCentsStable(c as Cents)}`
const signedMoney = (c: number) =>
  c < 0 ? `-$${formatCentsStable(-c as Cents)}` : `+$${formatCentsStable(c as Cents)}`

/** "2026-11-28 19:03 UTC" */
export function instant(iso: string): string {
  return formatSigningInstant(iso, null, null).utc.replace(/:\d\d UTC$/, ' UTC')
}

const day = (iso: string) => iso.slice(0, 10)

const words = (code: string) => {
  const w = code.replace(/_/g, ' ')
  return w.charAt(0).toUpperCase() + w.slice(1)
}

const METHOD: Record<string, string> = {
  card: 'Card (online)',
  ach: 'Bank transfer (ACH)',
  check: 'Check',
  cash: 'Cash',
  card_external: 'Card (in person)',
  other: 'Other',
}

function hoursText(minutes: number): string {
  return `${(minutes / 60).toFixed(2)} h`
}

function byTimeThenId<T>(at: (x: T) => string, id: (x: T) => string) {
  return (a: T, b: T) =>
    at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

function inDates(s: PacketSettings, iso: string): boolean {
  if (s.scope !== 'dates' || !s.fromDate || !s.toDate) return true
  const d = day(iso)
  return d >= s.fromDate && d <= s.toDate
}

/** Minutes of an entry up to the cut-off (a clock still running at as_of counts to as_of). */
export function entryMinutes(e: PacketTimeEntry, asOfISO: string): number {
  const start = Date.parse(e.startedAt)
  const end = Math.min(e.endedAt ? Date.parse(e.endedAt) : Infinity, Date.parse(asOfISO))
  return Math.max(0, Math.floor((end - start) / 60000))
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export function buildPacketModel(input: PacketInput): PacketModel {
  const s = input.settings
  const internal = s.includeInternal
  const asOf = s.asOfISO
  const before = (iso: string | null | undefined) => !!iso && iso <= asOf
  const phaseName = new Map(input.phases.map((p) => [p.id, p.name]))
  const scopedPhase =
    s.scope === 'phase' ? (input.phases.find((p) => p.id === s.phaseId) ?? null) : null

  // ── Contract history ──────────────────────────────────────────────────────
  const estimates = input.estimates
    .filter((e) => before(e.issuedAt))
    .sort((a, b) => a.version - b.version || (a.id < b.id ? -1 : 1))
  const included = new Set(estimates.map((e) => e.id))
  const supersededBy = new Map<string, PacketEstimate>()
  for (const e of estimates)
    if (e.revisedFromId && included.has(e.revisedFromId)) supersededBy.set(e.revisedFromId, e)
  const signedDoc = new Map<string, string>() // document number → client signing instant
  for (const sig of input.signatures)
    if (sig.entry.signerRole === 'client' && before(sig.entry.signedAtISO)) {
      const prev = signedDoc.get(sig.sourceNumberText)
      if (!prev || sig.entry.signedAtISO < prev)
        signedDoc.set(sig.sourceNumberText, sig.entry.signedAtISO)
    }

  const estimateState = (e: PacketEstimate) => {
    const next = supersededBy.get(e.id)
    if (next) return `Superseded by version ${next.version}`
    const signed = e.documentNumberText ? signedDoc.get(e.documentNumberText) : undefined
    if (signed) return `Signed by the client ${instant(signed)}`
    if (e.status === 'declined') return 'Declined'
    if (e.expiresAt && e.expiresAt <= asOf) return 'Expired'
    return 'Sent, not signed'
  }
  const approved =
    [...estimates]
      .reverse()
      .find(
        (e) =>
          !supersededBy.has(e.id) && e.documentNumberText && signedDoc.has(e.documentNumberText),
      ) ?? null

  const changeOrders = input.changeOrders
    .filter((c) => before(c.issuedAt))
    .sort(
      byTimeThenId(
        (c) => c.issuedAt,
        (c) => c.id,
      ),
    )
  const coState = (c: PacketChangeOrder): { label: string; counts: boolean } => {
    if (before(c.voidedAt))
      return { label: `Void${c.voidReason ? ` (${c.voidReason})` : ''}`, counts: false }
    if (before(c.signedAt))
      return { label: `Approved, signed ${instant(c.signedAt as string)}`, counts: true }
    if (before(c.declinedAt))
      return { label: `Declined ${instant(c.declinedAt as string)}`, counts: false }
    return { label: 'Sent, waiting for signature', counts: false }
  }

  const contract: PacketBlock[] = []
  if (internal) {
    const notes: KvRow[] = []
    if (input.client.notes)
      notes.push({ label: 'Client notes (internal)', value: input.client.notes })
    if (input.property.notes)
      notes.push({ label: 'Property notes (internal)', value: input.property.notes })
    if (input.property.accessNotes)
      notes.push({ label: 'Access notes (internal)', value: input.property.accessNotes })
    if (notes.length)
      contract.push(
        { t: 'heading', text: 'Client and property notes (internal)' },
        { t: 'kv', rows: notes },
      )
  }
  contract.push({ t: 'heading', text: 'Estimate versions' })
  if (estimates.length === 0)
    contract.push({ t: 'para', text: 'No estimate had been issued.', soft: true })
  for (const e of estimates) {
    if (supersededBy.has(e.id))
      contract.push({
        t: 'marker',
        text: `SUPERSEDED - version ${e.version} was replaced by version ${supersededBy.get(e.id)!.version}`,
      })
    const rows: KvRow[] = [
      { label: 'Estimate', value: `${e.title} - version ${e.version}` },
      { label: 'Document', value: e.documentNumberText ?? 'No PDF stored' },
      { label: 'Issued', value: instant(e.issuedAt) },
      { label: 'Status', value: estimateState(e) },
      { label: 'Total', value: money(e.totalCents) },
    ]
    if (e.documentSha256)
      rows.push({ label: 'Document SHA-256', value: e.documentSha256, mono: true })
    if (internal) {
      rows.push(
        { label: 'Estimated cost (internal)', value: money(e.estimatedCostCents) },
        {
          label: 'Margin (internal)',
          value: `${money(e.marginCents)} (${(e.marginBp / 100).toFixed(2)}%)`,
        },
      )
      if (e.internalNotes) rows.push({ label: 'Internal notes', value: e.internalNotes })
    }
    contract.push({ t: 'kv', rows })
  }

  if (approved) {
    contract.push({
      t: 'heading',
      text: `Signed estimate, version ${approved.version}: line items`,
    })
    const columns: TableColumn[] = internal
      ? [
          { label: 'Description', width: 0.38 },
          { label: 'Qty', width: 0.1, align: 'right' },
          { label: 'Unit', width: 0.08 },
          { label: 'Unit cost', width: 0.14, align: 'right' },
          { label: 'Unit price', width: 0.14, align: 'right' },
          { label: 'Amount', width: 0.16, align: 'right' },
        ]
      : [
          { label: 'Description', width: 0.5 },
          { label: 'Qty', width: 0.1, align: 'right' },
          { label: 'Unit', width: 0.08 },
          { label: 'Unit price', width: 0.16, align: 'right' },
          { label: 'Amount', width: 0.16, align: 'right' },
        ]
    const rows = approved.lines.map((l) => {
      const desc = l.isOptional
        ? `${l.description} (optional${l.isSelected ? ', selected' : ', not selected'})`
        : l.description
      return internal
        ? [
            desc,
            l.quantity,
            l.unit,
            money(l.unitCostCents),
            money(l.unitPriceCents),
            money(l.amountCents),
          ]
        : [desc, l.quantity, l.unit, money(l.unitPriceCents), money(l.amountCents)]
    })
    contract.push({ t: 'table', columns, rows })
  }

  contract.push({ t: 'heading', text: 'Change orders' })
  if (changeOrders.length === 0)
    contract.push({ t: 'para', text: 'No change order had been issued.', soft: true })
  for (const c of changeOrders) {
    const st = coState(c)
    const rows: KvRow[] = [
      { label: 'Change order', value: `${c.numberText} - ${c.title}` },
      { label: 'Reason', value: words(c.reason) },
      { label: 'Issued', value: instant(c.issuedAt) },
      { label: 'Status', value: st.label },
      { label: 'Amount', value: signedMoney(c.totalCents) },
    ]
    if (c.scheduleImpactDays)
      rows.push({
        label: 'Schedule impact',
        value: `${c.scheduleImpactDays} day${c.scheduleImpactDays === 1 ? '' : 's'}`,
      })
    if (c.description) rows.push({ label: 'Description', value: c.description })
    if (c.documentSha256)
      rows.push({ label: 'Document SHA-256', value: c.documentSha256, mono: true })
    if (internal && c.lines.length) {
      const cost = c.lines.reduce(
        (sum, l) => sum + Math.round(Number(l.quantity) * l.unitCostCents),
        0,
      )
      rows.push({ label: 'Cost of lines (internal)', value: money(cost) })
    }
    contract.push({ t: 'kv', rows })
  }

  contract.push({ t: 'heading', text: 'Current contract total' })
  const derivation: string[][] = []
  let running = approved ? approved.totalCents : 0
  derivation.push([
    approved
      ? `Signed estimate ${approved.documentNumberText ?? ''} (version ${approved.version})`.replace(
          '  ',
          ' ',
        )
      : 'No signed estimate',
    approved ? money(approved.totalCents) : money(0),
  ])
  for (const c of changeOrders) {
    const st = coState(c)
    if (st.counts) {
      running += c.totalCents
      derivation.push([`${c.numberText} ${c.title} (approved)`, signedMoney(c.totalCents)])
    } else {
      derivation.push([
        `${c.numberText} ${c.title} (${(st.label.split(' ')[0] ?? '').toLowerCase()}, not included)`,
        '$0.00',
      ])
    }
  }
  contract.push({
    t: 'table',
    columns: [
      { label: 'Item', width: 0.78 },
      { label: 'Amount', width: 0.22, align: 'right' },
    ],
    rows: derivation,
    totalRow: ['Current contract total', money(running)],
  })

  // ── Signatures ────────────────────────────────────────────────────────────
  const signatures = input.signatures
    .filter((x) => before(x.entry.signedAtISO))
    .sort(
      byTimeThenId(
        (x) => x.entry.signedAtISO,
        (x) => x.entry.signatureId,
      ),
    )
  const sigBlocks: PacketBlock[] = []
  if (signatures.length === 0)
    sigBlocks.push({ t: 'para', text: 'No document had been signed.', soft: true })
  signatures.forEach((x, i) => {
    if (i > 0) sigBlocks.push({ t: 'pageBreak' })
    sigBlocks.push({
      t: 'heading',
      text: `Certificate ${i + 1} of ${signatures.length}: ${x.sourceNumberText}`,
    })
    sigBlocks.push({
      t: 'kv',
      rows: certificateRows(
        { sourceNumberText: x.sourceNumberText, sourceSha256: x.sourceSha256 },
        x.entry,
      ),
    })
    sigBlocks.push({
      t: 'signature',
      caption: `${x.entry.signerName} - ${x.entry.signerRole === 'client' ? 'Client' : 'Contractor (countersignature)'}`,
      image: x.entry.method === 'drawn' ? x.entry.image : null,
      typedName: x.entry.method === 'typed' ? x.entry.typedName : null,
    })
  })

  // ── Payment ledger ────────────────────────────────────────────────────────
  const invoices = input.invoices
    .filter((v) => before(v.issuedAt))
    .sort(
      byTimeThenId(
        (v) => v.issuedAt,
        (v) => v.id,
      ),
    )
  const payments = input.payments
    .filter((p) => p.status === 'succeeded' && before(p.paidAt))
    .sort(
      byTimeThenId(
        (p) => p.paidAt,
        (p) => p.id,
      ),
    )
  const pay: PacketBlock[] = [{ t: 'heading', text: 'Invoices issued' }]
  // Balances are worked out as of the cut-off from the payments, refunds and
  // credit notes dated before it, not read from today's invoice row: a payment
  // received after the packet was made must not change the packet.
  const settled = payments.filter((p) => p.status === 'succeeded')
  const refundedOf = (p: PacketPayment) =>
    p.refunds
      .filter((r) => r.status === 'succeeded' && before(r.createdAt))
      .reduce((t, r) => t + r.amountCents, 0)
  const balanceOf = (v: PacketInvoice) => {
    const paid = settled
      .filter((p) => p.invoiceId === v.id)
      .reduce((t, p) => t + p.amountCents - refundedOf(p), 0)
    const credited = invoices
      .filter(
        (cn) =>
          cn.kind === 'credit_note' &&
          cn.creditsNumberText === v.numberText &&
          !before(cn.voidedAt),
      )
      .reduce((t, cn) => t - cn.totalCents, 0)
    return { paid, balance: v.totalCents - credited - paid }
  }
  const statusOf = (v: PacketInvoice) => {
    if (before(v.voidedAt)) return 'Void'
    if (v.kind === 'credit_note') return 'Issued'
    if (before(v.writtenOffAt)) return 'Written off'
    const b = balanceOf(v)
    return b.balance <= 0 ? 'Paid' : b.paid > 0 ? 'Partly paid' : 'Sent'
  }
  const live = invoices.filter(
    (v) => v.kind !== 'credit_note' && !before(v.voidedAt) && !before(v.writtenOffAt),
  )
  const outstanding = live.reduce((t, v) => t + Math.max(0, balanceOf(v).balance), 0)
  pay.push(
    invoices.length === 0
      ? { t: 'para', text: 'No invoice had been issued.', soft: true }
      : {
          t: 'table',
          columns: [
            { label: 'Number', width: 0.13 },
            { label: 'Invoice', width: 0.29 },
            { label: 'Issued', width: 0.13 },
            { label: 'Status', width: 0.13 },
            { label: 'Total', width: 0.16, align: 'right' },
            { label: 'Balance', width: 0.16, align: 'right' },
          ],
          rows: invoices.map((v) => [
            v.numberText,
            v.kind === 'credit_note'
              ? `Credit note${v.creditsNumberText ? ` against ${v.creditsNumberText}` : ''}`
              : `${words(v.kind)}: ${v.title}`,
            v.issueDate,
            statusOf(v),
            money(v.totalCents),
            v.kind === 'credit_note' || before(v.voidedAt) || before(v.writtenOffAt)
              ? '-'
              : money(Math.max(0, balanceOf(v).balance)),
          ]),
          totalRow: [
            '',
            'Balance outstanding',
            '',
            '',
            money(live.reduce((t, v) => t + v.totalCents, 0)),
            money(outstanding),
          ],
        },
  )
  pay.push({ t: 'heading', text: 'Payments received' })
  if (payments.length === 0)
    pay.push({ t: 'para', text: 'No payment had been recorded.', soft: true })
  else {
    const columns: TableColumn[] = [
      { label: 'Date', width: 0.2 },
      { label: 'Invoice', width: 0.12 },
      { label: 'Method', width: 0.2 },
      { label: 'Status', width: 0.13 },
      { label: 'Amount', width: internal ? 0.12 : 0.35, align: 'right' },
    ]
    if (internal)
      columns.push(
        { label: 'Fee (int.)', width: 0.11, align: 'right' },
        { label: 'Net (int.)', width: 0.12, align: 'right' },
      )
    const rows: string[][] = []
    for (const p of payments) {
      const row = [
        instant(p.paidAt),
        p.invoiceNumberText,
        `${METHOD[p.method] ?? words(p.method)}${p.reference ? ` (${p.reference})` : ''}`,
        'Received',
        money(p.amountCents),
      ]
      if (internal) row.push(money(p.feeCents), p.netCents === null ? '-' : money(p.netCents))
      rows.push(row)
      for (const r of p.refunds.filter((r) => before(r.createdAt))) {
        const rr = [
          instant(r.createdAt),
          p.invoiceNumberText,
          `Refund${r.reason ? `: ${r.reason}` : ''}`,
          words(r.status),
          `-${money(r.amountCents)}`,
        ]
        if (internal) rr.push('', '')
        rows.push(rr)
      }
    }
    const received = settled.reduce((t, p) => t + p.amountCents - refundedOf(p), 0)
    const total = ['', '', 'Received, less refunds', '', money(received)]
    if (internal) total.push('', '')
    pay.push({ t: 'table', columns, rows, totalRow: total })
  }

  // ── Phase record ──────────────────────────────────────────────────────────
  const phases = input.phases
    .filter((p) => !scopedPhase || p.id === scopedPhase.id)
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
  const entries = input.timeEntries
    .filter(
      (e) =>
        before(e.startedAt) &&
        inDates(s, e.startedAt) &&
        (!scopedPhase || e.phaseId === scopedPhase.id),
    )
    .sort(
      byTimeThenId(
        (e) => e.startedAt,
        (e) => e.id,
      ),
    )
  const ph: PacketBlock[] = []
  const phaseRows = phases.map((p) => {
    const mine = entries.filter((e) => e.phaseId === p.id)
    const minutes = mine.reduce((t, e) => t + entryMinutes(e, asOf), 0)
    const dates = [...new Set(mine.map((e) => day(e.startedAt)))]
    const est = p.estimatedHours === null ? null : Math.round(p.estimatedHours * 60)
    return {
      p,
      minutes,
      cells: [
        p.name,
        words(p.status),
        est === null ? '-' : hoursText(est),
        hoursText(minutes),
        est === null ? '-' : `${minutes - est >= 0 ? '+' : ''}${hoursText(minutes - est)}`,
        dates.length === 0
          ? 'None recorded'
          : dates.length <= 3
            ? dates.join(', ')
            : `${dates[0]} to ${dates.at(-1)} (${dates.length} days)`,
      ],
    }
  })
  ph.push({
    t: 'table',
    columns: [
      { label: 'Phase', width: 0.22 },
      { label: 'Status', width: 0.13 },
      { label: 'Estimated', width: 0.12, align: 'right' },
      { label: 'Actual', width: 0.12, align: 'right' },
      { label: 'Variance', width: 0.12, align: 'right' },
      { label: 'Dates worked (UTC)', width: 0.29 },
    ],
    rows: phaseRows.map((r) => r.cells),
    totalRow: [
      'All phases',
      '',
      hoursText(
        phases.reduce(
          (t, p) => t + (p.estimatedHours === null ? 0 : Math.round(p.estimatedHours * 60)),
          0,
        ),
      ),
      hoursText(phaseRows.reduce((t, r) => t + r.minutes, 0)),
      '',
      '',
    ],
  })
  if (entries.length) {
    ph.push({ t: 'heading', text: 'Time entries' })
    ph.push({
      t: 'table',
      columns: [
        { label: 'Started (UTC)', width: 0.22 },
        { label: 'Phase', width: 0.2 },
        { label: 'Who', width: 0.18 },
        { label: 'Hours', width: 0.1, align: 'right' },
        { label: internal ? 'Note (internal)' : 'Ended (UTC)', width: 0.3 },
      ],
      rows: entries.map((e) => [
        instant(e.startedAt),
        phaseName.get(e.phaseId) ?? '-',
        e.userName,
        hoursText(entryMinutes(e, asOf)),
        internal
          ? (e.note ?? '')
          : e.endedAt && e.endedAt <= asOf
            ? instant(e.endedAt)
            : 'Running at cut-off',
      ]),
    })
  }
  if (internal) {
    const noted = phases.filter((p) => p.notes)
    if (noted.length) {
      ph.push({ t: 'heading', text: 'Phase notes (internal)' })
      ph.push({ t: 'kv', rows: noted.map((p) => ({ label: p.name, value: p.notes as string })) })
    }
  }

  // ── Photo record ──────────────────────────────────────────────────────────
  const photos = input.photos
    .filter(
      (p) =>
        before(p.capturedAt) &&
        inDates(s, p.capturedAt) &&
        (!scopedPhase || p.phaseId === scopedPhase.id) &&
        (internal || !p.internalOnly),
    )
    .sort(
      byTimeThenId(
        (p) => p.capturedAt,
        (p) => p.id,
      ),
    )
  const pho: PacketBlock[] = []
  if (photos.length === 0) pho.push({ t: 'para', text: 'No photo in this scope.', soft: true })
  const noteSessions = new Set<string>()
  photos.forEach((p, i) => {
    const lines = [
      `${i + 1}. ${phaseName.get(p.phaseId) ?? 'Phase'} - ${words(p.sessionKind)}${p.internalOnly ? ' - INTERNAL' : ''}`,
      `Captured ${instant(p.capturedAt)}`,
    ]
    if (p.checklistLabel) lines.push(`Shot: ${p.checklistLabel}`)
    if (p.caption) lines.push(`"${p.caption}"`)
    if (internal && p.lat !== null && p.lon !== null)
      lines.push(`Location ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`)
    if (internal && p.sessionNotes && !noteSessions.has(p.sessionId)) {
      noteSessions.add(p.sessionId)
      lines.push(`Session note (internal): ${p.sessionNotes}`)
    }
    lines.push(`SHA-256 ${p.sha256}`)
    pho.push({ t: 'photo', photoId: p.id, image: p.thumbnail, lines })
  })

  // ── Access log ────────────────────────────────────────────────────────────
  const access = input.access
    .filter((a) => before(a.at) && inDates(s, a.at))
    .sort(
      byTimeThenId(
        (a) => a.at,
        (a) => `${a.documentNumberText}${a.kind}${a.ip ?? ''}`,
      ),
    )
  const acc: PacketBlock[] = []
  const docs = [...new Set(access.map((a) => a.documentNumberText))].sort()
  if (docs.length === 0)
    acc.push({ t: 'para', text: 'No client link had been opened.', soft: true })
  for (const d of docs) {
    const ev = access.filter((a) => a.documentNumberText === d)
    const views = ev.filter((a) => a.kind === 'viewed')
    const signed = ev.filter((a) => a.kind === 'signed')
    acc.push({ t: 'heading', text: d })
    acc.push({
      t: 'kv',
      rows: [
        { label: 'Times opened', value: String(views.length) },
        { label: 'First opened', value: views[0] ? instant(views[0].at) : 'Never' },
        { label: 'Last opened', value: views.at(-1) ? instant(views.at(-1)!.at) : 'Never' },
        {
          label: 'Signed',
          value: signed.length
            ? signed.map((x) => `${instant(x.at)}${x.who ? ` by ${x.who}` : ''}`).join('; ')
            : 'Not signed',
        },
      ],
    })
    acc.push({
      t: 'table',
      columns: [
        { label: 'When (UTC)', width: 0.22 },
        { label: 'Event', width: 0.18 },
        { label: 'IP address', width: 0.18 },
        { label: 'Device', width: 0.42 },
      ],
      rows: ev.map((a) => [
        instant(a.at),
        {
          link_created: 'Link created',
          viewed: 'Opened',
          signed: 'Signed',
          link_revoked: 'Link revoked',
        }[a.kind],
        a.ip ?? '-',
        a.userAgent ? a.userAgent.slice(0, 90) : '-',
      ]),
    })
  }

  // ── Cover ─────────────────────────────────────────────────────────────────
  const dated = [
    ...estimates.map((e) => e.issuedAt),
    ...changeOrders.map((c) => c.issuedAt),
    ...entries.map((e) => e.startedAt),
    ...photos.map((p) => p.capturedAt),
    ...payments.map((p) => p.paidAt),
  ].sort()
  const range =
    s.scope === 'dates' && s.fromDate && s.toDate
      ? `${formatDateStable(`${s.fromDate}T00:00:00Z`)} to ${formatDateStable(`${s.toDate}T00:00:00Z`)}`
      : dated.length
        ? `${formatDateStable(dated[0] as string)} to ${formatDateStable(dated.at(-1) as string)}`
        : 'No dated records'

  const coverRows: KvRow[] = [
    { label: 'Packet', value: s.numberText },
    { label: 'Project', value: input.project.title },
    {
      label: 'Client',
      value: [input.client.name, input.client.companyName].filter(Boolean).join(', '),
    },
    { label: 'Property', value: input.property.lines.join(', ') || '-' },
    { label: 'Records dated', value: range },
    { label: 'Record as of', value: instant(asOf) },
  ]
  if (input.client.emails.length)
    coverRows.push({ label: 'Client email', value: input.client.emails.join(', ') })
  if (input.client.phones.length)
    coverRows.push({ label: 'Client phone', value: input.client.phones.join(', ') })

  const scopeStatement =
    s.scope === 'phase'
      ? `Scope: one phase, "${scopedPhase?.name ?? 'unknown'}". Hours and photos are limited to this phase; the contract history, signatures, payment ledger and access log are complete.`
      : s.scope === 'dates'
        ? `Scope: ${range}. Hours, photos and the access log are limited to these dates (UTC); the contract history, signatures and payment ledger are complete.`
        : 'Scope: the whole project.'
  const modeStatement = internal
    ? "INTERNAL RECORD. This packet includes internal notes, costs, margins, payment fees, photo locations and internal-only photos. It is for the contractor's own records and is not intended for the client."
    : 'CLIENT COPY. Internal notes, costs, margins, payment fees, photo locations and internal-only photos are excluded from this packet.'

  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`
  const sections: PacketSection[] = [
    {
      key: 'contract',
      title: 'Contract history',
      summary: `${n(estimates.length, 'estimate version')}, ${n(changeOrders.length, 'change order')}, contract total ${money(running)}`,
      blocks: contract,
    },
    {
      key: 'signatures',
      title: 'Signature certificates',
      summary: n(signatures.length, 'signature'),
      blocks: sigBlocks,
    },
    {
      key: 'payments',
      title: 'Payment ledger',
      summary: `${n(invoices.length, 'invoice')}, ${n(payments.length, 'payment')}, balance ${money(outstanding)}`,
      blocks: pay,
    },
    {
      key: 'phases',
      title: 'Phase record',
      summary: `${n(phases.length, 'phase')}, ${hoursText(phaseRows.reduce((t, r) => t + r.minutes, 0))} logged`,
      blocks: ph,
    },
    { key: 'photos', title: 'Photo record', summary: n(photos.length, 'photo'), blocks: pho },
    {
      key: 'access',
      title: 'Access log',
      summary: `${n(access.filter((a) => a.kind === 'viewed').length, 'view')} of ${n(docs.length, 'document')}`,
      blocks: acc,
    },
  ]

  return {
    numberText: s.numberText,
    asOfISO: asOf,
    includeInternal: internal,
    letterhead: input.letterhead,
    title: `Project evidence packet - ${input.project.title}`,
    cover: { rows: coverRows, modeStatement, scopeStatement },
    sections,
  }
}

/** Every string the model prints, in order — what the redaction tests read. */
export function packetText(model: PacketModel): string {
  const out: string[] = [model.title, model.cover.modeStatement, model.cover.scopeStatement]
  for (const r of model.cover.rows) out.push(r.label, r.value)
  for (const sec of model.sections) {
    out.push(sec.title, sec.summary)
    for (const b of sec.blocks) {
      if (b.t === 'heading' || b.t === 'para' || b.t === 'marker') out.push(b.text)
      else if (b.t === 'kv') for (const r of b.rows) out.push(r.label, r.value)
      else if (b.t === 'table') {
        out.push(...b.columns.map((c) => c.label))
        for (const r of b.rows) out.push(...r)
        if (b.totalRow) out.push(...b.totalRow)
      } else if (b.t === 'signature') out.push(b.caption, b.typedName ?? '')
      else if (b.t === 'photo') out.push(...b.lines)
    }
  }
  return out.join('\n')
}
