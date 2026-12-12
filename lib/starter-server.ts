import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../types/supabase'
import { STARTER_NOTE, starterFor, type TradeKey } from './starter-pricebook'

type Db = SupabaseClient<Database>

export type InstallResult = {
  items: number
  assemblies: number
  phaseTemplates: number
  shots: number
}

/**
 * Copy the starter pricebook for the chosen trades into one company. Idempotent:
 * anything already there (item by code, assembly or template by name, shot by phase +
 * label) is left alone, so running it twice — or after the owner has edited prices —
 * never overwrites their numbers.
 */
export async function installStarter(
  db: Db,
  args: { companyId: string; userId: string | null; trades: TradeKey[] },
): Promise<InstallResult> {
  const { companyId, userId, trades } = args
  const starter = starterFor(trades)
  const result: InstallResult = { items: 0, assemblies: 0, phaseTemplates: 0, shots: 0 }

  // ── catalog items (by code, archived or not — codes are unique per company) ──
  const { data: existingItems, error: e1 } = await db
    .from('catalog_item')
    .select('id, code')
    .eq('company_id', companyId)
  if (e1) throw new Error(e1.message)
  const idByCode = new Map((existingItems ?? []).map((r) => [r.code, r.id]))
  const newItems = starter.items.filter((i) => !idByCode.has(i.code))
  if (newItems.length) {
    const { data, error } = await db
      .from('catalog_item')
      .insert(
        newItems.map((i) => ({
          company_id: companyId,
          code: i.code,
          name: i.name,
          description: i.description,
          kind: i.kind,
          unit: i.unit,
          unit_cost_cents: i.unit_cost_cents,
          default_markup_bp: i.default_markup_bp,
          taxable: i.taxable,
          notes: STARTER_NOTE,
          created_by: userId,
        })),
      )
      .select('id, code')
    if (error) throw new Error(error.message)
    for (const r of data ?? []) idByCode.set(r.code, r.id)
    result.items = data?.length ?? 0
  }

  // ── assemblies (by name among live ones) ──
  const { data: existingAsm, error: e2 } = await db
    .from('assembly')
    .select('name')
    .eq('company_id', companyId)
    .is('deleted_at', null)
  if (e2) throw new Error(e2.message)
  const asmNames = new Set((existingAsm ?? []).map((r) => r.name))
  for (const a of starter.assemblies) {
    if (asmNames.has(a.name)) continue
    const { data: row, error } = await db
      .from('assembly')
      .insert({
        company_id: companyId,
        name: a.name,
        description: a.description,
        driver_unit: a.driverUnit,
        notes: `${a.notes} ${STARTER_NOTE}`,
        created_by: userId,
      })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    const { error: ce } = await db.from('assembly_component').insert(
      a.components.map((c, n) => ({
        assembly_id: row.id,
        company_id: companyId,
        catalog_item_id: idByCode.get(c.code)!,
        quantity_per_driver: c.qty,
        waste_percent_bp: c.wasteBp ?? 0,
        rounding_rule: c.rounding ?? 'up_to_unit',
        sort_order: n,
        notes: c.note ?? null,
        created_by: userId,
      })),
    )
    if (ce) throw new Error(ce.message)
    result.assemblies += 1
  }

  // ── phase templates (by name among live ones) ──
  const { data: existingTpl, error: e3 } = await db
    .from('phase_template')
    .select('name')
    .eq('company_id', companyId)
    .is('deleted_at', null)
  if (e3) throw new Error(e3.message)
  const tplNames = new Set((existingTpl ?? []).map((r) => r.name))
  for (const t of starter.phaseTemplates) {
    if (tplNames.has(t.name)) continue
    const { data: row, error } = await db
      .from('phase_template')
      .insert({ company_id: companyId, name: t.name, created_by: userId })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    const { error: ie } = await db.from('phase_template_item').insert(
      t.phases.map((p, n) => ({
        template_id: row.id,
        company_id: companyId,
        name: p.name,
        sort_order: n,
        created_by: userId,
      })),
    )
    if (ie) throw new Error(ie.message)
    result.phaseTemplates += 1
  }

  // ── photo shot lists (by phase name + label) ──
  const { data: existingShots, error: e4 } = await db
    .from('photo_checklist_item')
    .select('phase_name, label')
    .eq('company_id', companyId)
    .is('deleted_at', null)
  if (e4) throw new Error(e4.message)
  const shotKeys = new Set((existingShots ?? []).map((r) => `${r.phase_name}\u0000${r.label}`))
  const shots: Database['public']['Tables']['photo_checklist_item']['Insert'][] = []
  for (const t of starter.phaseTemplates) {
    for (const p of t.phases) {
      ;(p.shots ?? []).forEach((label, n) => {
        const key = `${p.name}\u0000${label}`
        if (shotKeys.has(key)) return
        shotKeys.add(key)
        shots.push({
          company_id: companyId,
          phase_name: p.name,
          label,
          sort_order: n,
          created_by: userId,
        })
      })
    }
  }
  if (shots.length) {
    const { error } = await db.from('photo_checklist_item').insert(shots)
    if (error) throw new Error(error.message)
    result.shots = shots.length
  }

  return result
}
