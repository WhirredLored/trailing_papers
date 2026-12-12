import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import Wizard, { Choice } from '@/components/Wizard'
import { authHeaders } from '@/lib/supabase-browser'
import { computeTakeoff, type RoundingRule } from '@/lib/takeoff'
import {
  linesFromTakeoff,
  type EstimateLineDraft,
  type EstimateLineKind,
  type EstimateLineUnit,
  type PricingMode,
} from '@/lib/estimate'
import { formatCents } from '@/lib/money'
import { STARTER_ASSEMBLIES, TRADES, type TradeKey } from '@/lib/starter-pricebook'

/**
 * New estimate: kind of work → which work → measurements → review. The takeoff and
 * pricing are the estimate builder's own (computeTakeoff + linesFromTakeoff), so a
 * line made here is identical to one made in the builder. Nothing is saved until the
 * last step; then the lines are appended to the job's open draft (or a new one) and
 * the builder opens for tax, terms and issuing.
 */

type DriverUnit = 'sq_ft' | 'lin_ft' | 'ea' | 'sq' | 'opening'
type CatalogItem = {
  id: string
  name: string
  kind: EstimateLineKind
  unit: EstimateLineUnit
  unit_cost_cents: number
  default_markup_bp: number
  taxable: boolean
}
type Assembly = {
  id: string
  name: string
  description: string | null
  driver_unit: DriverUnit
  assembly_component: {
    quantity_per_driver: number
    waste_percent_bp: number
    rounding_rule: RoundingRule
    package_size: number
    sort_order: number
    catalog_item: CatalogItem | null
  }[]
}

const DRIVER: Record<DriverUnit, string> = {
  sq_ft: 'sq ft',
  lin_ft: 'lin ft',
  ea: 'each',
  sq: 'squares',
  opening: 'openings',
}
const HOW: Record<DriverUnit, string> = {
  sq_ft: 'Square feet',
  lin_ft: 'Linear feet',
  ea: 'How many',
  sq: 'Squares (100 sq ft)',
  opening: 'How many openings',
}
const TRADE_OF = new Map(STARTER_ASSEMBLIES.map((a) => [a.name, a.trade]))
type Bucket = TradeKey | 'other'

function tradeOf(a: Assembly): Bucket {
  return TRADE_OF.get(a.name) ?? 'other'
}

function newGroupId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return '00000000-0000-4000-8000-' + Date.now().toString(16).padStart(12, '0').slice(-12)
}

function priceable(a: Assembly) {
  return [...a.assembly_component]
    .filter((c) => c.catalog_item !== null)
    .sort((x, y) => x.sort_order - y.sort_order)
}

function buildLines(
  a: Assembly,
  qty: number,
  mode: PricingMode,
  bp: number,
  optional: boolean,
  groupId: string,
): EstimateLineDraft[] {
  const comps = priceable(a)
  const takeoff = computeTakeoff(
    {
      name: a.name,
      driverUnit: DRIVER[a.driver_unit],
      components: comps.map((c) => ({
        name: c.catalog_item!.name,
        unit: c.catalog_item!.unit,
        quantityPerDriver: Number(c.quantity_per_driver),
        wastePercentBp: c.waste_percent_bp,
        roundingRule: c.rounding_rule,
        packageSize: Number(c.package_size),
        unitCostCents: c.catalog_item!.unit_cost_cents,
      })),
    },
    qty,
  )
  return linesFromTakeoff(
    takeoff,
    comps.map((c) => ({
      catalogItemId: c.catalog_item!.id,
      kind: c.catalog_item!.kind,
      unit: c.catalog_item!.unit,
      unitCostCents: c.catalog_item!.unit_cost_cents,
      taxable: c.catalog_item!.taxable,
      defaultMarkupBp: c.catalog_item!.default_markup_bp,
    })),
    {
      assemblyId: a.id,
      assemblyGroupId: groupId,
      pricingMode: mode,
      pricingBp: bp,
      isOptional: optional,
    },
  )
}

const sum = (lines: EstimateLineDraft[]) =>
  lines.reduce((n, l) => n + Math.round(l.quantity * l.unitPriceCents), 0)

/** Price of one driver unit before job-size rounding — a guide on the pick screen. */
function perUnit(a: Assembly): number {
  return priceable(a).reduce((n, c) => {
    const item = c.catalog_item!
    const bp = item.default_markup_bp > 0 ? item.default_markup_bp : 0
    return (
      n +
      Number(c.quantity_per_driver) *
        (1 + c.waste_percent_bp / 10000) *
        item.unit_cost_cents *
        (1 + bp / 10000)
    )
  }, 0)
}

export default function NewEstimateWizard() {
  const router = useRouter()
  const projectId = typeof router.query.project_id === 'string' ? router.query.project_id : ''
  const [project, setProject] = useState<{ title: string } | null>(null)
  const [assemblies, setAssemblies] = useState<Assembly[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  const [trades, setTrades] = useState<Set<Bucket>>(new Set())
  const [picked, setPicked] = useState<string[]>([])
  const [qtyText, setQtyText] = useState<Record<string, string>>({})
  const [optional, setOptional] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!router.isReady) return
    if (!projectId) {
      setLoadError('Open a job first, then start its estimate from there.')
      return
    }
    void (async () => {
      const h = await authHeaders()
      if (!h) {
        void router.replace(`/auth/login?next=${encodeURIComponent(router.asPath)}`)
        return
      }
      const [p, a] = await Promise.all([
        fetch(`/api/project/${projectId}`, { headers: h }),
        fetch('/api/assembly', { headers: h }),
      ])
      if (!p.ok || !a.ok) {
        setLoadError('Could not load the job or your pricebook. Check your signal.')
        return
      }
      const pj = await p.json()
      setProject({ title: pj.title ?? pj.project?.title ?? 'this job' })
      setAssemblies(await a.json())
    })()
  }, [router, projectId])

  const buckets = useMemo(() => {
    const present = new Set(assemblies.map(tradeOf))
    const list: { key: Bucket; label: string; hint: string }[] = TRADES.filter((t) =>
      present.has(t.key),
    )
    if (present.has('other'))
      list.push({ key: 'other', label: 'Your own assemblies', hint: 'Ones you built yourself' })
    return list
  }, [assemblies])

  const shown = assemblies.filter((a) => trades.has(tradeOf(a)))
  const chosen = picked
    .map((id) => assemblies.find((a) => a.id === id))
    .filter((a): a is Assembly => Boolean(a))
  const qty = (id: string) => {
    const n = Number((qtyText[id] ?? '').replace(/,/g, ''))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  // Preview prices use markup mode at 0% so each item's own markup applies — the
  // default for a new estimate. The real estimate's mode is used on save.
  const preview = chosen.map((a) => ({
    a,
    lines: qty(a.id) > 0 ? buildLines(a, qty(a.id), 'markup', 0, false, 'preview') : [],
  }))
  const base = preview.filter((p) => !optional[p.a.id]).reduce((n, p) => n + sum(p.lines), 0)
  const extras = preview.filter((p) => optional[p.a.id]).reduce((n, p) => n + sum(p.lines), 0)
  const missing = chosen.filter((a) => qty(a.id) <= 0)

  function toggle(id: string) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  }

  async function finish() {
    setBusy(true)
    setError(null)
    try {
      const h = await authHeaders()
      if (!h) throw new Error('Your session expired. Sign in again.')
      const json = { ...h, 'Content-Type': 'application/json' }
      const r = await fetch('/api/estimate', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ project_id: projectId }),
      })
      const b = await r.json().catch(() => ({}))
      const estimateId: string | undefined = r.ok
        ? b.id
        : r.status === 409
          ? b.estimate_id
          : undefined
      if (!estimateId) throw new Error(b.error ?? 'Could not start the estimate.')

      const g = await fetch(`/api/estimate/${estimateId}`, { headers: h })
      if (!g.ok) throw new Error('Could not open the estimate draft.')
      const { estimate, lines: existing } = (await g.json()) as {
        estimate: { pricing_mode: PricingMode; pricing_bp: number }
        lines: Record<string, unknown>[]
      }
      const keep = existing.map((l) => ({
        kind: l.kind,
        catalog_item_id: l.catalog_item_id ?? null,
        assembly_id: l.assembly_id ?? null,
        driver_quantity: l.driver_quantity ?? null,
        assembly_group_id: l.assembly_group_id ?? null,
        description: l.description,
        quantity: Number(l.quantity),
        unit: l.unit,
        unit_price_cents: l.unit_price_cents,
        unit_cost_cents: l.unit_cost_cents,
        taxable: l.taxable,
        is_optional: l.is_optional,
        is_selected: l.is_selected,
        group_label: l.group_label,
        derivation: l.derivation ?? null,
      }))
      const added = chosen.flatMap((a) =>
        buildLines(
          a,
          qty(a.id),
          estimate.pricing_mode,
          estimate.pricing_bp,
          Boolean(optional[a.id]),
          newGroupId(),
        ).map((l) => ({
          kind: l.kind,
          catalog_item_id: l.catalogItemId ?? null,
          assembly_id: l.assemblyId ?? null,
          driver_quantity: l.driverQuantity ?? null,
          assembly_group_id: l.assemblyGroupId ?? null,
          description: l.description,
          quantity: l.quantity,
          unit: l.unit,
          unit_price_cents: l.unitPriceCents,
          unit_cost_cents: l.unitCostCents,
          taxable: l.taxable,
          is_optional: l.isOptional,
          is_selected: l.isSelected,
          group_label: l.groupLabel,
          derivation: l.derivation ?? null,
        })),
      )
      const s = await fetch(`/api/estimate/${estimateId}`, {
        method: 'PATCH',
        headers: json,
        body: JSON.stringify({ lines: [...keep, ...added] }),
      })
      if (!s.ok) {
        const sb = await s.json().catch(() => ({}))
        throw new Error(sb.error ?? 'Could not save the estimate.')
      }
      void router.push(`/estimates/${estimateId}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  if (loadError) {
    return (
      <main className="wiz-shell">
        <p className="wiz-error">{loadError}</p>
      </main>
    )
  }

  return (
    <>
      <Head>
        <title>New estimate — PaperTrail</title>
      </Head>
      <Wizard
        title={project ? `Estimate · ${project.title}` : 'New estimate'}
        finishLabel="Create estimate"
        busy={busy}
        error={error}
        onFinish={() => void finish()}
        onCancel={() => router.back()}
        steps={[
          {
            title: 'What kind of work?',
            hint: assemblies.length
              ? 'Pick every trade on this job.'
              : 'Your pricebook has no assemblies yet. Load the starter pricebook in Settings, or build one under Pricebook → Assemblies.',
            blocker: trades.size === 0 ? 'Pick at least one.' : null,
            content: buckets.map((b) => (
              <Choice
                key={b.key}
                selected={trades.has(b.key)}
                onSelect={() =>
                  setTrades((s) => {
                    const n = new Set(s)
                    if (n.has(b.key)) n.delete(b.key)
                    else n.add(b.key)
                    return n
                  })
                }
                title={b.label}
                detail={b.hint}
              />
            )),
          },
          {
            title: 'Which work?',
            hint: 'Tap everything on this job. Prices shown are per unit, before measuring.',
            blocker: picked.length === 0 ? 'Pick at least one item.' : null,
            content: shown.map((a) => (
              <Choice
                key={a.id}
                selected={picked.includes(a.id)}
                onSelect={() => toggle(a.id)}
                title={a.name}
                detail={`${formatCents(Math.round(perUnit(a)))} / ${DRIVER[a.driver_unit].replace(/s$/, '')}${a.description ? ` · ${a.description}` : ''}`}
              />
            )),
          },
          {
            title: 'Measurements',
            hint: 'Enter the size of each. Materials round up to whole pieces automatically.',
            blocker: missing.length
              ? `Enter a measurement for ${missing[0]!.name}${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}.`
              : null,
            content: chosen.map((a) => {
              const lines = preview.find((p) => p.a.id === a.id)?.lines ?? []
              return (
                <div key={a.id} className="wiz-summary">
                  <label className="field-label" htmlFor={`q-${a.id}`} style={{ margin: 0 }}>
                    <strong>{a.name}</strong>
                    <br />
                    {HOW[a.driver_unit]}
                  </label>
                  <input
                    id={`q-${a.id}`}
                    className="field-input"
                    inputMode="decimal"
                    placeholder={DRIVER[a.driver_unit]}
                    value={qtyText[a.id] ?? ''}
                    onChange={(e) => setQtyText((q) => ({ ...q, [a.id]: e.target.value }))}
                  />
                  <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(optional[a.id])}
                      onChange={(e) => setOptional((o) => ({ ...o, [a.id]: e.target.checked }))}
                    />
                    Offer as an option (client can add it)
                  </label>
                  <p className="wiz-hint" style={{ margin: 0 }}>
                    {lines.length ? formatCents(sum(lines)) : '—'}
                  </p>
                </div>
              )
            }),
          },
          {
            title: 'Look right?',
            hint: 'Tax, discount, deposit and notes are set in the next screen before you send it.',
            content: (
              <dl className="wiz-summary">
                {preview.map((p) => (
                  <div key={p.a.id}>
                    <dt>
                      {p.a.name} · {qtyText[p.a.id]} {DRIVER[p.a.driver_unit]}
                      {optional[p.a.id] ? ' · option' : ''}
                    </dt>
                    <dd>{formatCents(sum(p.lines))}</dd>
                  </div>
                ))}
                <div>
                  <dt>Total before tax</dt>
                  <dd style={{ fontSize: '1.25rem' }}>{formatCents(base)}</dd>
                </div>
                {extras ? (
                  <div>
                    <dt>Options offered</dt>
                    <dd>{formatCents(extras)}</dd>
                  </div>
                ) : null}
              </dl>
            ),
          },
        ]}
      />
    </>
  )
}
