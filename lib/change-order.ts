import { applyPercent, multiplyCents, percentOfCents, sumCents, type Cents } from '@/lib/money'
import type { EstimateLineKind, EstimateLineUnit } from '@/lib/estimate'

/**
 * Change-order money (C12) — pure, shared by the builder and the server.
 *
 * Why not computeTotals() from lib/totals.ts directly: that engine clamps the
 * taxable base at zero (`Math.max(0, …)`), which is right for an invoice and
 * wrong here. A change order that removes $500 of taxable material must credit
 * the tax on it too; with the clamp a pure credit would carry $0 of tax and the
 * contract total would drift from what the client actually owes. This uses the
 * same C05 primitives — multiplyCents per line, round once on the taxable base,
 * applyPercent's half-away-from-zero rounding, which is symmetric for negatives —
 * with no clamp, no discount and no deposit (a change order has neither).
 */

export type ChangeOrderReason =
  | 'client_request'
  | 'site_condition'
  | 'code_requirement'
  | 'hidden_damage'
  | 'material_substitution'
  | 'other'

export const CHANGE_ORDER_REASONS: Array<{ value: ChangeOrderReason; label: string }> = [
  { value: 'client_request', label: 'Client request' },
  { value: 'site_condition', label: 'Site condition' },
  { value: 'code_requirement', label: 'Code requirement' },
  { value: 'hidden_damage', label: 'Hidden damage' },
  { value: 'material_substitution', label: 'Material substitution' },
  { value: 'other', label: 'Other' },
]

export function reasonLabel(reason: string): string {
  return CHANGE_ORDER_REASONS.find((r) => r.value === reason)?.label ?? 'Other'
}

export interface ChangeOrderLineDraft {
  description: string
  quantity: number
  unit: EstimateLineUnit
  kind: EstimateLineKind
  /** Signed: a credit is a negative unit price on a positive quantity. */
  unitPriceCents: Cents
  unitCostCents: Cents
  taxable: boolean
  groupLabel: string | null
  catalogItemId?: string | null
}

export interface ChangeOrderTotals {
  lineExtendedCents: Cents[]
  subtotalCents: Cents
  taxableSubtotalCents: Cents
  taxCents: Cents
  totalCents: Cents
}

export function computeChangeOrderTotals(
  lines: ChangeOrderLineDraft[],
  taxRateBp: number,
): ChangeOrderTotals {
  const lineExtendedCents = lines.map((l) => multiplyCents(l.unitPriceCents, l.quantity))
  const subtotalCents = sumCents(lineExtendedCents)
  const taxableSubtotalCents = sumCents(lineExtendedCents.filter((_, i) => lines[i]!.taxable))
  const taxCents = applyPercent(taxableSubtotalCents, taxRateBp)
  return {
    lineExtendedCents,
    subtotalCents,
    taxableSubtotalCents,
    taxCents,
    totalCents: subtotalCents + taxCents,
  }
}

/** The keys the SQL functions read out of p_totals. */
export function totalsJson(t: ChangeOrderTotals): Record<string, number> {
  return {
    subtotalCents: t.subtotalCents,
    taxableSubtotalCents: t.taxableSubtotalCents,
    taxCents: t.taxCents,
    totalCents: t.totalCents,
  }
}

// ---------------------------------------------------------------------------
// Contract math
// ---------------------------------------------------------------------------

export interface ContractPicture {
  /** The approved estimate's total. */
  originalCents: Cents
  /** Sum of approved change orders (signed, so credits subtract). */
  approvedChangesCents: Cents
  /** original + approved changes — what the client is contractually on the hook for. */
  contractCents: Cents
  /** Approved changes as a share of the original, in basis points (2000 = 20%). */
  approvedDriftBp: number
  /** Issued but unsigned change orders — money that is NOT yet agreed. */
  pendingCents: Cents
  pendingCount: number
}

export function contractPicture(
  originalCents: Cents,
  changeOrders: Array<{ status: string; total_cents: number }>,
): ContractPicture {
  const approved = changeOrders.filter((c) => c.status === 'approved')
  const pending = changeOrders.filter((c) => c.status === 'issued')
  const approvedChangesCents = sumCents(approved.map((c) => c.total_cents))
  return {
    originalCents,
    approvedChangesCents,
    contractCents: originalCents + approvedChangesCents,
    approvedDriftBp: percentOfCents(approvedChangesCents, originalCents),
    pendingCents: sumCents(pending.map((c) => c.total_cents)),
    pendingCount: pending.length,
  }
}

/**
 * The three figures a change order must show unambiguously, plus cumulative
 * drift. For an issued change order pass its frozen context; for a draft, the
 * live picture.
 */
export interface ChangeOrderFigures {
  originalCents: Cents
  priorChangesCents: Cents
  thisChangeCents: Cents
  newContractCents: Cents
  /** (prior + this) / original, in basis points. */
  cumulativeDriftBp: number
}

export function changeOrderFigures(
  originalCents: Cents,
  priorChangesCents: Cents,
  thisChangeCents: Cents,
): ChangeOrderFigures {
  const cumulative = priorChangesCents + thisChangeCents
  return {
    originalCents,
    priorChangesCents,
    thisChangeCents,
    newContractCents: originalCents + cumulative,
    cumulativeDriftBp: percentOfCents(cumulative, originalCents),
  }
}

/** "+12.5%" / "-3%" / "0%" from basis points. */
export function formatDriftBp(bp: number): string {
  const sign = bp > 0 ? '+' : bp < 0 ? '-' : ''
  const abs = Math.abs(bp) / 100
  const text = abs.toFixed(2).replace(/\.?0+$/, '')
  return `${sign}${text}%`
}

/** The drift level at which the app starts shouting. */
export const DRIFT_WARNING_BP = 2000
