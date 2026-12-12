/**
 * Starter pricebook installer against the live project.
 *
 * HOW TO RUN
 *   npm run test:starter
 *
 * Seeds BOTH tenants (CLAUDE.md). Tenant A installs two trades; tenant B installs
 * nothing first, so "B is untouched" is checked against a company that exists. A second
 * install into A must add nothing and must not overwrite a price the owner changed.
 * Then B installs one trade, proving the two copies are independent.
 *
 * Teardown in foreign-key order, THROWS on anything left behind:
 *   shots → templates (items cascade) → assemblies (components cascade) → catalog → company
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import { installStarter } from './starter-server'
import { starterFor } from './starter-pricebook'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[starter-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `starter-${Date.now()}`
  const ids: Record<'A' | 'B', string> = { A: '', B: '' }

  async function count(table: 'catalog_item' | 'assembly' | 'phase_template', companyId: string) {
    const { count: n } = await admin
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
    return n ?? 0
  }

  beforeAll(async () => {
    for (const label of ['A', 'B'] as const) {
      const { data, error } = await admin
        .from('company')
        .insert({ name: `${TAG}-${label}` })
        .select('id')
        .single()
      expect(error, error?.message).toBeNull()
      ids[label] = data!.id
    }
  })

  describe('installStarter', () => {
    const trades = ['exterior', 'windows_doors'] as const
    const expected = starterFor([...trades])

    it('loads every item, assembly, template and shot for the chosen trades', async () => {
      const r = await installStarter(admin, { companyId: ids.A, userId: null, trades: [...trades] })
      expect(r.items).toBe(expected.items.length)
      expect(r.assemblies).toBe(expected.assemblies.length)
      expect(r.phaseTemplates).toBe(expected.phaseTemplates.length)
      expect(r.shots).toBeGreaterThan(0)

      const { data: comps } = await admin
        .from('assembly_component')
        .select('id')
        .eq('company_id', ids.A)
      expect(comps?.length).toBe(expected.assemblies.reduce((n, a) => n + a.components.length, 0))

      const { data: vinyl } = await admin
        .from('assembly')
        .select('name, assembly_component(quantity_per_driver, catalog_item(code))')
        .eq('company_id', ids.A)
        .eq('name', 'Vinyl siding, installed')
        .single()
      const codes = (vinyl!.assembly_component as unknown as { catalog_item: { code: string } }[])
        .map((c) => c.catalog_item.code)
        .sort()
      expect(codes).toContain('SID-VINYL')
      expect(codes).toContain('LAB-SIDING')
    })

    it('leaves tenant B untouched', async () => {
      expect(await count('catalog_item', ids.B)).toBe(0)
      expect(await count('assembly', ids.B)).toBe(0)
    })

    it('is idempotent and never overwrites an edited price', async () => {
      await admin
        .from('catalog_item')
        .update({ unit_cost_cents: 12345 })
        .eq('company_id', ids.A)
        .eq('code', 'SID-VINYL')
      const r = await installStarter(admin, { companyId: ids.A, userId: null, trades: [...trades] })
      expect(r).toEqual({ items: 0, assemblies: 0, phaseTemplates: 0, shots: 0 })
      const { data } = await admin
        .from('catalog_item')
        .select('unit_cost_cents')
        .eq('company_id', ids.A)
        .eq('code', 'SID-VINYL')
        .single()
      expect(data!.unit_cost_cents).toBe(12345)
    })

    it('installs independently into another company', async () => {
      const r = await installStarter(admin, { companyId: ids.B, userId: null, trades: ['framing'] })
      expect(r.items).toBe(starterFor(['framing']).items.length)
      const { data: aVinyl } = await admin
        .from('catalog_item')
        .select('unit_cost_cents')
        .eq('company_id', ids.A)
        .eq('code', 'SID-VINYL')
        .single()
      expect(aVinyl!.unit_cost_cents).toBe(12345)
    })
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (what: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${what}: ${r.error.message}`)
    }
    for (const companyId of Object.values(ids).filter(Boolean)) {
      fail('shots', await admin.from('photo_checklist_item').delete().eq('company_id', companyId))
      fail('templates', await admin.from('phase_template').delete().eq('company_id', companyId))
      fail('assemblies', await admin.from('assembly').delete().eq('company_id', companyId))
      fail('catalog', await admin.from('catalog_item').delete().eq('company_id', companyId))
      fail('company', await admin.from('company').delete().eq('id', companyId))
      const { count: left } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', companyId)
      if (left) failures.push(`company ${companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[starter-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })
}
