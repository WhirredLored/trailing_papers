/**
 * C12 unit tests — change-order money, contract math, the document's figures.
 * The live half (issue, sign, freeze, work gate) is lib/change-order-db.test.ts.
 */

import { describe, expect, it } from 'vitest'
import {
  changeOrderFigures,
  computeChangeOrderTotals,
  contractPicture,
  formatDriftBp,
  type ChangeOrderLineDraft,
} from './change-order'
import {
  buildChangeOrderDocumentModel,
  parseChangeOrderLines,
  parsePhotoDataUrl,
} from './change-order-server'
import type { Tables } from '@/types/db'

function line(price: number, qty = 1, taxable = true): ChangeOrderLineDraft {
  return {
    description: 'x',
    quantity: qty,
    unit: 'ea',
    kind: 'material',
    unitPriceCents: price,
    unitCostCents: 0,
    taxable,
    groupLabel: null,
  }
}

describe('change-order totals', () => {
  it('adds a priced change with tax on the taxable lines only', () => {
    const t = computeChangeOrderTotals([line(10_000, 2), line(5_000, 1, false)], 875)
    expect(t.subtotalCents).toBe(25_000)
    expect(t.taxableSubtotalCents).toBe(20_000)
    expect(t.taxCents).toBe(1_750)
    expect(t.totalCents).toBe(26_750)
  })

  it('credits tax on a pure credit instead of clamping it to zero', () => {
    // The C05 invoice engine clamps the taxable base at 0; a credit must not.
    const t = computeChangeOrderTotals([line(-14_500, 40)], 875)
    expect(t.subtotalCents).toBe(-580_000)
    expect(t.taxCents).toBe(-50_750)
    expect(t.totalCents).toBe(-630_750)
  })

  it('nets additions and credits, rounding the tax once, symmetrically', () => {
    const t = computeChangeOrderTotals([line(333, 3), line(-100, 1)], 625)
    // 999 - 100 = 899 taxable; 899 × 6.25% = 56.1875 → 56
    expect(t.subtotalCents).toBe(899)
    expect(t.taxCents).toBe(56)
    const neg = computeChangeOrderTotals([line(-333, 3), line(100, 1)], 625)
    expect(neg.taxCents).toBe(-56)
  })

  it('rounds fractional quantities per line, like estimates', () => {
    const t = computeChangeOrderTotals([line(18_900, 7.04)], 0)
    expect(t.lineExtendedCents[0]).toBe(133_056)
  })
})

describe('contract picture and cumulative drift', () => {
  const original = 1_000_000 // $10,000

  it('rolls only APPROVED change orders into the contract total, credits included', () => {
    const p = contractPicture(original, [
      { status: 'approved', total_cents: 150_000 },
      { status: 'approved', total_cents: -40_000 },
      { status: 'approved', total_cents: 90_000 },
      { status: 'issued', total_cents: 500_000 },
      { status: 'draft', total_cents: 77_700 },
      { status: 'void', total_cents: 999_999 },
      { status: 'declined', total_cents: 123_400 },
    ])
    expect(p.approvedChangesCents).toBe(200_000)
    expect(p.contractCents).toBe(1_200_000)
    expect(p.approvedDriftBp).toBe(2000)
    expect(p.pendingCents).toBe(500_000)
    expect(p.pendingCount).toBe(1)
  })

  it('computes cumulative percent across several change orders, including this one', () => {
    // prior: +15% then a 4% credit → +11%; this change: +9.5% → +20.5%
    const f = changeOrderFigures(original, 110_000, 95_000)
    expect(f.newContractCents).toBe(1_205_000)
    expect(f.cumulativeDriftBp).toBe(2050)
    expect(formatDriftBp(f.cumulativeDriftBp)).toBe('+20.5%')
  })

  it('goes negative when credits outweigh additions', () => {
    const f = changeOrderFigures(original, 20_000, -70_000)
    expect(f.newContractCents).toBe(950_000)
    expect(f.cumulativeDriftBp).toBe(-500)
    expect(formatDriftBp(f.cumulativeDriftBp)).toBe('-5%')
  })

  it('reports 0% (not NaN) against a zero original', () => {
    expect(contractPicture(0, [{ status: 'approved', total_cents: 500 }]).approvedDriftBp).toBe(0)
  })
})

describe('line validation', () => {
  it('accepts negative prices (credits) but not negative quantities', () => {
    const ok = parseChangeOrderLines([
      { description: 'Remove J-channel', quantity: 40, unit: 'lin_ft', unit_price_cents: -145 },
    ])
    expect(ok.ok).toBe(true)
    const bad = parseChangeOrderLines([{ description: 'x', quantity: -1, unit_price_cents: 100 }])
    expect(bad.ok).toBe(false)
  })

  it('rejects float cents and unknown units', () => {
    expect(
      parseChangeOrderLines([{ description: 'x', quantity: 1, unit_price_cents: 1.5 }]).ok,
    ).toBe(false)
    expect(
      parseChangeOrderLines([
        { description: 'x', quantity: 1, unit: 'furlong', unit_price_cents: 1 },
      ]).ok,
    ).toBe(false)
  })

  it('accepts only jpeg/png/webp photos', () => {
    const png = 'data:image/png;base64,' + Buffer.alloc(200, 1).toString('base64')
    expect(parsePhotoDataUrl(png).ok).toBe(true)
    expect(parsePhotoDataUrl('data:image/gif;base64,R0lGOD').ok).toBe(false)
    expect(parsePhotoDataUrl('https://example.com/a.jpg').ok).toBe(false)
  })
})

describe('change-order document model', () => {
  const company = {
    name: 'Alpha',
    legal_name: 'Alpha Contracting LLC',
  } as unknown as Tables<'company'>

  const co = {
    id: 'co',
    number: 2,
    status: 'issued',
    reason: 'hidden_damage',
    title: 'Rotted sheathing',
    description: 'Replace 3 sheets behind kitchen window.',
    schedule_impact_days: 2,
    tax_rate_bp: 0,
    subtotal_cents: -40_000,
    taxable_subtotal_cents: -40_000,
    tax_cents: 0,
    total_cents: -40_000,
    original_contract_cents: 1_000_000,
    prior_changes_cents: 150_000,
    new_contract_cents: 1_110_000,
    issued_at: '2026-11-28T15:00:00Z',
  } as unknown as Tables<'change_order'>

  it('prints original, this change, new contract total and cumulative drift from the frozen figures', () => {
    const model = buildChangeOrderDocumentModel({
      detail: {
        changeOrder: co,
        lines: [
          {
            description: 'Credit: skip trim upgrade',
            quantity: 1,
            unit: 'ea',
            unit_price_cents: -40_000,
            group_label: null,
          } as unknown as Tables<'change_order_line'>,
        ],
        project: { title: 'Rear re-side' } as Tables<'project'>,
        property: null,
        client: null,
        baseEstimate: { version: 3 } as Tables<'estimate'>,
      },
      company,
      numberText: 'CO-0004',
      logo: null,
    })
    const rows = Object.fromEntries(model.totals.map((t) => [t.label, t.amountCents]))
    expect(model.documentTitle).toBe('Change Order #2')
    expect(rows['Original contract (estimate v3)']).toBe(1_000_000)
    expect(rows['Previously approved changes']).toBe(150_000)
    expect(rows['New contract total']).toBe(1_110_000)
    expect(rows['Cumulative change (+11% of original)']).toBe(110_000)
    expect(model.lines[0]!.amountCents).toBe(-40_000)
    expect(model.notesToClient).toContain('Hidden damage')
    expect(model.notesToClient).toContain('+2 working days')
  })

  it('refuses to model a draft — its contract figures are not frozen yet', () => {
    expect(() =>
      buildChangeOrderDocumentModel({
        detail: {
          changeOrder: {
            ...co,
            status: 'draft',
            original_contract_cents: null,
            issued_at: null,
          } as Tables<'change_order'>,
          lines: [],
          project: { title: 'p' } as Tables<'project'>,
          property: null,
          client: null,
          baseEstimate: { version: 1 } as Tables<'estimate'>,
        },
        company,
        numberText: 'CO-0001',
        logo: null,
      }),
    ).toThrow()
  })
})
