/**
 * C13 unit tests — billing math and aging. The live acceptance case (deposit +
 * progress + final across two change orders = contract, over-billing refused by
 * the database) is lib/invoice-db.test.ts.
 */

import { describe, expect, it } from 'vitest'
import {
  agingBucket,
  agingReport,
  plausibleToday,
  allocateExactly,
  daysPastDue,
  depositFromPolicy,
  finalLine,
  progressByPercent,
  progressBySelection,
  scaledLineValue,
  taxPortion,
  type BillableGroup,
  type ContractBasis,
} from './invoice'

function basis(over: Partial<ContractBasis> = {}): ContractBasis {
  return {
    contractTotalCents: 1_234_567,
    contractTaxCents: 98_765,
    billedCents: 0,
    billedTaxCents: 0,
    depositBilledCents: 0,
    depositAppliedCents: 0,
    ...over,
  }
}

describe('allocateExactly', () => {
  it('splits a total by weight and never loses or invents a cent', () => {
    const parts = allocateExactly(1_000_001, [3, 3, 3])
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1_000_001)
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1)
  })

  it('handles awkward weights', () => {
    const parts = allocateExactly(99_999, [133_056, 26_100, 80_000, 169_600])
    expect(parts.reduce((a, b) => a + b, 0)).toBe(99_999)
  })

  it('puts everything on the first part when all weights are zero', () => {
    expect(allocateExactly(500, [0, 0])).toEqual([500, 0])
  })
})

describe('deposit policy', () => {
  it('uses percent or fixed, fixed capped at the contract', () => {
    expect(depositFromPolicy(1_000_000, { depositPct: 25, depositFixedCents: null })).toBe(250_000)
    expect(depositFromPolicy(1_000_000, { depositPct: null, depositFixedCents: 2_000_000 })).toBe(
      1_000_000,
    )
    expect(depositFromPolicy(1_000_000, { depositPct: null, depositFixedCents: null })).toBe(0)
  })
})

describe('progress by percent', () => {
  const groups: BillableGroup[] = [
    { key: 'group:Demo', label: 'Demo', valueCents: 300_001, billedCents: 0 },
    { key: 'group:Siding', label: 'Siding', valueCents: 934_566, billedCents: 0 },
  ]

  it('bills each group up to its cumulative percent, minus what was already billed', () => {
    const lines = progressByPercent(
      [{ ...groups[0]!, billedCents: 100_000 }, groups[1]!],
      { 'group:Demo': 50, 'group:Siding': 33.33 },
      basis(),
    )
    expect(lines.find((l) => l.source_key === 'group:Demo')!.amount_cents).toBe(150_001 - 100_000)
    expect(lines.find((l) => l.source_key === 'group:Siding')!.amount_cents).toBe(311_491)
  })

  it('never bills a negative progress line when a group is already past its target', () => {
    const lines = progressByPercent(
      [{ ...groups[0]!, billedCents: 200_000 }],
      { 'group:Demo': 50 },
      basis(),
    )
    expect(lines).toHaveLength(0)
  })

  it('bills a CREDIT change order as a negative progress line instead of skipping it', () => {
    const lines = progressByPercent(
      [
        ...groups,
        { key: 'co:x', label: 'CO #2 credit', valueCents: -25_372, billedCents: -10_149 },
      ],
      { 'group:Demo': 100, 'co:x': 100 },
      basis(),
    )
    expect(lines.find((l) => l.source_key === 'co:x')!.amount_cents).toBe(-15_223)
    // a credit group already credited past its target takes nothing further
    const done = progressByPercent(
      [{ key: 'co:x', label: 'c', valueCents: -100, billedCents: -100 }],
      { 'co:x': 50 },
      basis(),
    )
    expect(done).toHaveLength(0)
  })

  it('applies the deposit in proportion to the gross billed', () => {
    const b = basis({ depositBilledCents: 246_913 })
    const lines = progressByPercent(groups, { 'group:Demo': 100 }, b)
    const applied = lines.find((l) => l.source_key === 'deposit_applied')!
    // 246,913 × 300,001 / 1,234,567 = 60,000.4… → 60,000
    expect(applied.amount_cents).toBe(-60_000)
    expect(applied.tax_portion_cents).toBe(-taxPortion(60_000, b))
  })

  it('billing every group to 100% with the deposit applied lands on the contract, not contract + deposit', () => {
    const deposit = 246_913
    let b = basis({ billedCents: deposit, depositBilledCents: deposit })
    const first = progressByPercent(groups, { 'group:Demo': 40, 'group:Siding': 40 }, b)
    const firstNet = first.reduce((s, l) => s + l.amount_cents, 0)
    const firstApplied = -first.find((l) => l.source_key === 'deposit_applied')!.amount_cents
    b = {
      ...b,
      billedCents: b.billedCents + firstNet,
      depositAppliedCents: firstApplied,
    }
    const billedGroups = groups.map((g) => ({
      ...g,
      billedCents: first.find((l) => l.source_key === g.key)!.amount_cents,
    }))
    const second = progressByPercent(billedGroups, { 'group:Demo': 100, 'group:Siding': 100 }, b)
    const secondNet = second.reduce((s, l) => s + l.amount_cents, 0)
    b = { ...b, billedCents: b.billedCents + secondNet }
    const last = finalLine(b)
    const total = deposit + firstNet + secondNet + (last?.amount_cents ?? 0)
    expect(total).toBe(b.contractTotalCents)
    // and the residue the final invoice absorbs is a rounding cent or two, not a deposit's worth
    expect(Math.abs(last?.amount_cents ?? 0)).toBeLessThan(5)
  })
})

describe('progress by selection and the final line', () => {
  it('bills selected units in full, skipping anything already billed', () => {
    const lines = progressBySelection(
      [
        { key: 'eline:a', label: 'A', valueCents: 10_000, billedCents: 0 },
        { key: 'eline:b', label: 'B', valueCents: 5_000, billedCents: 5_000 },
      ],
      basis(),
    )
    expect(lines.map((l) => l.source_key)).toEqual(['eline:a'])
  })

  it('final takes exactly what is left, and the remaining tax', () => {
    const line = finalLine(basis({ billedCents: 1_000_000, billedTaxCents: 80_000 }))!
    expect(line.amount_cents).toBe(234_567)
    expect(line.tax_portion_cents).toBe(18_765)
    expect(finalLine(basis({ billedCents: 1_234_567 }))).toBeNull()
  })

  it('scales a line to the tax- and discount-inclusive total', () => {
    expect(scaledLineValue(50_000, 100_000, 108_750)).toBe(54_375)
    expect(scaledLineValue(123, 0, 0)).toBe(123)
  })
})

describe('aging', () => {
  const today = '2026-11-28'

  it('buckets by whole days past due, boundaries included', () => {
    expect(daysPastDue('2026-11-28', today)).toBe(0)
    expect(agingBucket('2026-12-05', today)).toBe('current')
    expect(agingBucket('2026-11-28', today)).toBe('current')
    expect(agingBucket('2026-11-27', today)).toBe('1-30')
    expect(agingBucket('2026-10-29', today)).toBe('1-30') // 30 days
    expect(agingBucket('2026-10-28', today)).toBe('31-60') // 31 days
    expect(agingBucket('2026-09-29', today)).toBe('31-60') // 60 days
    expect(agingBucket('2026-09-28', today)).toBe('60+') // 61 days
  })

  it('rolls open balances up per client and company-wide, ignoring credits, drafts, paid and zero balances', () => {
    const base = { project_id: 'p', project_title: 'Job', kind: 'progress', status: 'issued' }
    const { byClient, company } = agingReport(
      [
        {
          ...base,
          id: '1',
          number_text: 'INV-1',
          client_id: 'a',
          client_name: 'Ann',
          due_date: '2026-12-10',
          balance_cents: 1000,
        },
        {
          ...base,
          id: '2',
          number_text: 'INV-2',
          client_id: 'a',
          client_name: 'Ann',
          due_date: '2026-11-01',
          balance_cents: 2000,
        },
        {
          ...base,
          id: '3',
          number_text: 'INV-3',
          client_id: 'b',
          client_name: 'Bo',
          due_date: '2026-09-01',
          balance_cents: 5000,
        },
        {
          ...base,
          id: '4',
          number_text: 'INV-4',
          client_id: 'b',
          client_name: 'Bo',
          due_date: '2026-10-15',
          balance_cents: 700,
          status: 'partially_paid',
        },
        {
          ...base,
          id: '5',
          number_text: 'CN-1',
          client_id: 'b',
          client_name: 'Bo',
          due_date: '2026-09-01',
          balance_cents: 9999,
          kind: 'credit_note',
        },
        {
          ...base,
          id: '6',
          number_text: 'INV-6',
          client_id: 'b',
          client_name: 'Bo',
          due_date: '2026-09-01',
          balance_cents: 9999,
          status: 'paid',
        },
        {
          ...base,
          id: '7',
          number_text: 'INV-7',
          client_id: 'b',
          client_name: 'Bo',
          due_date: '2026-09-01',
          balance_cents: 0,
        },
      ],
      today,
    )
    expect(company.buckets).toEqual({ current: 1000, '1-30': 2000, '31-60': 700, '60+': 5000 })
    expect(company.totalCents).toBe(8700)
    expect(byClient.map((r) => [r.label, r.totalCents])).toEqual([
      ['Bo', 5700],
      ['Ann', 3000],
    ])
    expect(company.invoices[0]!.number_text).toBe('INV-3')
  })
})

describe('plausibleToday', () => {
  const now = new Date('2026-11-29T01:30:00Z') // 8:30 pm the 28th in New York
  it("accepts the browser's local date within a day of the server's", () => {
    expect(plausibleToday('2026-11-28', now)).toBe('2026-11-28')
    expect(plausibleToday('2026-11-30', now)).toBe('2026-11-30')
  })
  it('falls back to the server date for anything else', () => {
    expect(plausibleToday('2026-11-01', now)).toBe('2026-11-29')
    expect(plausibleToday('not a date', now)).toBe('2026-11-29')
    expect(plausibleToday(undefined, now)).toBe('2026-11-29')
  })
})
