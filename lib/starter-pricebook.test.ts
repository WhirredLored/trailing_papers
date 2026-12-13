import { describe, expect, it } from 'vitest'
import {
  LABOR_RATE_CENTS,
  STARTER_ASSEMBLIES,
  STARTER_ITEMS,
  STARTER_PHASE_TEMPLATES,
  TRADES,
  starterFor,
} from './starter-pricebook'

const byCode = new Map(STARTER_ITEMS.map((i) => [i.code, i]))

/** Selling price per one driver unit, before job-quantity rounding. */
function pricePerUnit(name: string): number {
  const a = STARTER_ASSEMBLIES.find((x) => x.name === name)!
  let total = 0
  for (const c of a.components) {
    const item = byCode.get(c.code)!
    const qty = c.qty * (1 + (c.wasteBp ?? 0) / 10000)
    total += qty * item.unit_cost_cents * (1 + item.default_markup_bp / 10000)
  }
  return total
}

describe('starter pricebook', () => {
  it('has unique item codes and assembly / template names', () => {
    expect(byCode.size).toBe(STARTER_ITEMS.length)
    expect(new Set(STARTER_ASSEMBLIES.map((a) => a.name)).size).toBe(STARTER_ASSEMBLIES.length)
    expect(new Set(STARTER_PHASE_TEMPLATES.map((t) => t.name)).size).toBe(
      STARTER_PHASE_TEMPLATES.length,
    )
  })

  it('references only items that exist', () => {
    for (const a of STARTER_ASSEMBLIES) {
      for (const c of a.components) expect(byCode.has(c.code), `${a.name} → ${c.code}`).toBe(true)
    }
  })

  it('prices every labor hour at or above the $100/hr floor, with no markup games', () => {
    const labor = STARTER_ITEMS.filter((i) => i.kind === 'labor')
    expect(labor.length).toBeGreaterThan(0)
    for (const l of labor) {
      expect(l.unit).toBe('hour')
      expect(l.unit_cost_cents).toBe(LABOR_RATE_CENTS)
      expect(l.unit_cost_cents * (1 + l.default_markup_bp / 10000)).toBeGreaterThanOrEqual(10000)
    }
  })

  it('stays within the integer / precision limits of the schema', () => {
    for (const i of STARTER_ITEMS) {
      expect(Number.isInteger(i.unit_cost_cents) && i.unit_cost_cents >= 0).toBe(true)
      expect(i.code.length).toBeLessThanOrEqual(50)
    }
    for (const a of STARTER_ASSEMBLIES) {
      for (const c of a.components) {
        expect(c.qty).toBeGreaterThan(0)
        expect(Math.round(c.qty * 10000) / 10000).toBe(c.qty)
      }
    }
  })

  it.each(STARTER_ASSEMBLIES.map((a) => [a.name, a.marketRangeCents] as const))(
    '%s lands inside its researched market range',
    (name, [lo, hi]) => {
      const p = pricePerUnit(name)
      expect(p, `${name}: ${(p / 100).toFixed(2)}`).toBeGreaterThanOrEqual(lo)
      expect(p, `${name}: ${(p / 100).toFixed(2)}`).toBeLessThanOrEqual(hi)
    },
  )

  it('gives every trade at least one assembly and one phase template', () => {
    for (const t of TRADES) {
      const s = starterFor([t.key])
      expect(s.assemblies.length, t.key).toBeGreaterThan(0)
      expect(s.phaseTemplates.length, t.key).toBeGreaterThan(0)
      const codes = new Set(s.items.map((i) => i.code))
      for (const a of s.assemblies)
        for (const c of a.components) expect(codes.has(c.code)).toBe(true)
    }
  })
})
