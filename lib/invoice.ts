import {
  applyPercent,
  multiplyCents,
  roundHalfAwayFromZero,
  sumCents,
  type Cents,
} from '@/lib/money'

/**
 * Invoicing math (C13) — pure, shared by server and pages.
 *
 * THE MODEL. An invoice bills a slice of the CONTRACT TOTAL (approved estimate +
 * approved change orders), which already includes tax and discount. Billing in
 * contract dollars is what makes "deposit + progress + final = contract total"
 * an identity rather than a hope: the final invoice is defined as contract minus
 * everything billed, so it absorbs every rounding cent, and the database refuses
 * any invoice that would push billed past contract.
 *
 * Each line also carries its share of the contract's tax (tax portion), so an
 * invoice can say "includes $X sales tax"; the final invoice takes the remaining
 * tax, so tax portions across a project sum exactly to the contract tax as well.
 *
 * THE DEPOSIT is applied against progress billing, proportionally: a progress
 * invoice for 30% of the contract carries "less deposit applied" for 30% of the
 * deposit. Billing every group to 100% therefore lands on contract, not on
 * contract + deposit.
 */

export interface BillableGroup {
  /** 'group:<label>' for an estimate phase group, 'co:<id>' for an approved change order. */
  key: string
  label: string
  /** This group's share of the contract total, tax-inclusive. */
  valueCents: Cents
  /** Contract-invoice lines already billed against this group (gross, before deposit applied). */
  billedCents: Cents
}

export interface ContractBasis {
  contractTotalCents: Cents
  contractTaxCents: Cents
  /** Sum of contract invoices (issued/paid/written-off, not void), less credit notes. */
  billedCents: Cents
  billedTaxCents: Cents
  /** Deposit invoiced so far, and how much of it progress invoices have applied. */
  depositBilledCents: Cents
  depositAppliedCents: Cents
}

/** Tax share of a contract-dollar amount. */
export function taxPortion(
  amountCents: Cents,
  basis: Pick<ContractBasis, 'contractTaxCents' | 'contractTotalCents'>,
): Cents {
  if (basis.contractTotalCents === 0) return 0
  return roundHalfAwayFromZero((amountCents * basis.contractTaxCents) / basis.contractTotalCents)
}

/**
 * Split `total` across weights so the parts sum EXACTLY to `total`
 * (largest-remainder method). Used to turn group subtotals into shares of a
 * tax- and discount-inclusive contract total without losing a cent.
 */
export function allocateExactly(total: Cents, weights: number[]): Cents[] {
  const weightSum = weights.reduce((a, b) => a + b, 0)
  if (weights.length === 0) return []
  if (weightSum === 0) return weights.map((_, i) => (i === 0 ? total : 0))
  const raw = weights.map((w) => (total * w) / weightSum)
  const floored = raw.map((r) => Math.floor(r))
  let remainder = total - floored.reduce((a, b) => a + b, 0)
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i)
  const out = [...floored]
  for (let k = 0; remainder > 0 && k < order.length; k++, remainder--) out[order[k]!.i]! += 1
  return out
}

/** Deposit from the policy: percent (0–100) of the contract, or a fixed amount capped at it. */
export function depositFromPolicy(
  contractTotalCents: Cents,
  policy: { depositPct: number | null; depositFixedCents: number | null },
): Cents {
  if (policy.depositFixedCents !== null && policy.depositFixedCents > 0) {
    return Math.min(policy.depositFixedCents, contractTotalCents)
  }
  if (policy.depositPct !== null && policy.depositPct > 0) {
    return applyPercent(contractTotalCents, Math.round(policy.depositPct * 100))
  }
  return 0
}

export interface DraftLine {
  description: string
  source_key: string
  percent_complete: number | null
  amount_cents: Cents
  tax_portion_cents: Cents
}

/**
 * Progress lines from cumulative percent complete per group. A group already
 * billed past its target bills nothing (never a negative progress line — a
 * credit note is the tool for taking money back). The deposit is applied in
 * proportion to the gross billed, never beyond what is unapplied.
 */
export function progressByPercent(
  groups: BillableGroup[],
  percents: Record<string, number>,
  basis: ContractBasis,
): DraftLine[] {
  const lines: DraftLine[] = []
  for (const g of groups) {
    const pct = percents[g.key]
    if (pct === undefined || !Number.isFinite(pct)) continue
    const clamped = Math.min(100, Math.max(0, pct))
    const target = roundHalfAwayFromZero((g.valueCents * clamped) / 100)
    const bill = target - g.billedCents
    // A group bills toward its own sign. A normal group past its target bills
    // nothing (taking money back is a credit note's job); a CREDIT change order
    // is a negative group and bills its negative share as it progresses —
    // skipping it would leave the credit out of every progress invoice and
    // over-bill the contract by exactly its amount (caught by issue_invoice()).
    if (bill === 0 || Math.sign(bill) !== Math.sign(g.valueCents)) continue
    lines.push({
      description: `${g.label} — ${formatPercent(clamped)} complete`,
      source_key: g.key,
      percent_complete: clamped,
      amount_cents: bill,
      tax_portion_cents: taxPortion(bill, basis),
    })
  }
  return withDepositApplied(lines, basis)
}

/** Progress lines for whole selected units (lines or change orders), billed in full. */
export function progressBySelection(
  units: Array<{ key: string; label: string; valueCents: Cents; billedCents: Cents }>,
  basis: ContractBasis,
): DraftLine[] {
  const lines: DraftLine[] = units
    .map((u) => ({ u, bill: u.valueCents - u.billedCents }))
    .filter(({ bill }) => bill > 0)
    .map(({ u, bill }) => ({
      description: u.label,
      source_key: u.key,
      percent_complete: null,
      amount_cents: bill,
      tax_portion_cents: taxPortion(bill, basis),
    }))
  return withDepositApplied(lines, basis)
}

function withDepositApplied(lines: DraftLine[], basis: ContractBasis): DraftLine[] {
  const gross = sumCents(lines.map((l) => l.amount_cents))
  const unapplied = basis.depositBilledCents - basis.depositAppliedCents
  if (gross <= 0 || unapplied <= 0 || basis.contractTotalCents <= 0) return lines
  const share = roundHalfAwayFromZero((basis.depositBilledCents * gross) / basis.contractTotalCents)
  const applied = Math.min(unapplied, share, gross)
  if (applied <= 0) return lines
  return [
    ...lines,
    {
      description: 'Less deposit applied',
      source_key: 'deposit_applied',
      percent_complete: null,
      amount_cents: -applied,
      tax_portion_cents: -taxPortion(applied, basis),
    },
  ]
}

/** The final invoice: whatever the contract has left, tax included, to the cent. */
export function finalLine(basis: ContractBasis): DraftLine | null {
  const remaining = basis.contractTotalCents - basis.billedCents
  if (remaining <= 0) return null
  return {
    description:
      'Balance of contract (approved estimate + approved change orders, less amounts billed)',
    source_key: 'final',
    percent_complete: null,
    amount_cents: remaining,
    tax_portion_cents: basis.contractTaxCents - basis.billedTaxCents,
  }
}

/** Contract value of an estimate line: its extended price scaled to the tax/discount-inclusive total. */
export function scaledLineValue(
  extendedCents: Cents,
  subtotalCents: Cents,
  totalCents: Cents,
): Cents {
  if (subtotalCents === 0) return extendedCents
  return roundHalfAwayFromZero((extendedCents * totalCents) / subtotalCents)
}

export function extended(unitPriceCents: Cents, quantity: number): Cents {
  return multiplyCents(unitPriceCents, quantity)
}

function formatPercent(p: number): string {
  return `${Number(p.toFixed(2))}%`
}

// ---------------------------------------------------------------------------
// Aging
// ---------------------------------------------------------------------------

export type AgingBucket = 'current' | '1-30' | '31-60' | '60+'
export const AGING_BUCKETS: AgingBucket[] = ['current', '1-30', '31-60', '60+']

/** Whole days past due, in UTC calendar days ('2026-11-28' vs '2026-11-27' → 1). */
export function daysPastDue(dueDate: string, today: string): number {
  const d = Date.UTC(+dueDate.slice(0, 4), +dueDate.slice(5, 7) - 1, +dueDate.slice(8, 10))
  const t = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10))
  return Math.round((t - d) / 86_400_000)
}

export function agingBucket(dueDate: string, today: string): AgingBucket {
  const days = daysPastDue(dueDate, today)
  if (days <= 0) return 'current'
  if (days <= 30) return '1-30'
  if (days <= 60) return '31-60'
  return '60+'
}

export interface AgingInvoice {
  id: string
  number_text: string | null
  client_id: string | null
  client_name: string | null
  project_id: string
  project_title: string | null
  due_date: string
  balance_cents: number
  status: string
  kind: string
}

export interface AgingRow {
  key: string
  label: string
  buckets: Record<AgingBucket, Cents>
  totalCents: Cents
  invoices: Array<AgingInvoice & { bucket: AgingBucket; daysPastDue: number }>
}

/** Who owes me money: open balances by client, plus a company-wide total row. */
export function agingReport(
  invoices: AgingInvoice[],
  today: string,
): { byClient: AgingRow[]; company: AgingRow } {
  const empty = (): Record<AgingBucket, Cents> => ({ current: 0, '1-30': 0, '31-60': 0, '60+': 0 })
  const company: AgingRow = {
    key: 'company',
    label: 'All clients',
    buckets: empty(),
    totalCents: 0,
    invoices: [],
  }
  const rows = new Map<string, AgingRow>()

  for (const inv of invoices) {
    if (
      !['issued', 'partially_paid'].includes(inv.status) ||
      inv.kind === 'credit_note' ||
      inv.balance_cents <= 0
    ) {
      continue
    }
    const bucket = agingBucket(inv.due_date, today)
    const entry = { ...inv, bucket, daysPastDue: daysPastDue(inv.due_date, today) }
    const key = inv.client_id ?? 'none'
    const row =
      rows.get(key) ??
      ({
        key,
        label: inv.client_name ?? 'No client',
        buckets: empty(),
        totalCents: 0,
        invoices: [],
      } as AgingRow)
    row.buckets[bucket] += inv.balance_cents
    row.totalCents += inv.balance_cents
    row.invoices.push(entry)
    rows.set(key, row)
    company.buckets[bucket] += inv.balance_cents
    company.totalCents += inv.balance_cents
    company.invoices.push(entry)
  }

  const byClient = [...rows.values()].sort(
    (a, b) => b.totalCents - a.totalCents || a.label.localeCompare(b.label),
  )
  for (const r of [...byClient, company]) r.invoices.sort((a, b) => b.daysPastDue - a.daysPastDue)
  return { byClient, company }
}

/**
 * The caller's local calendar date, if it is plausibly today. The server's
 * clock is UTC, so an invoice issued at 8 pm in New York is already "tomorrow"
 * there; the browser's own date is the right "today", accepted only within a
 * day of the server's so it cannot be used to back- or forward-date documents.
 */
export function plausibleToday(candidate: unknown, now: Date = new Date()): string {
  const server = isoDate(now)
  if (typeof candidate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return server
  return Math.abs(daysPastDue(candidate, server)) <= 1 ? candidate : server
}

/** The browser's local date as YYYY-MM-DD. */
export function localIsoDate(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/** YYYY-MM-DD for a Date, in UTC. */
export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export function addDays(isoDay: string, days: number): string {
  const d = new Date(`${isoDay}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return isoDate(d)
}
