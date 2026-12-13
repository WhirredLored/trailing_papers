import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Wizard, { Choice } from '@/components/Wizard'
import { authHeaders } from '@/lib/supabase-browser'
import {
  applyMarkup,
  formatCents,
  multiplyCents,
  parseCents,
  sumCents,
  type Cents,
} from '@/lib/money'
import { computeTakeoff } from '@/lib/takeoff'

/**
 * New pricebook entry, either a single item (a material, an hour of labor, a sub's
 * price) or an assembly — a measured recipe such as "vinyl siding per sq ft" that
 * turns one measurement into every line it needs. Nothing is saved until the end.
 * Editing either stays on the Pricebook and Assemblies pages.
 */

type Kind = 'material' | 'labor' | 'subcontract' | 'equipment' | 'other'
type Item = {
  id: string
  code: string
  name: string
  kind: Kind
  unit: string
  unit_cost_cents: number
  default_markup_bp: number
}
type Part = { itemId: string; qty: string; wastePct: string; roundUp: boolean }

const KINDS: { key: Kind; label: string; detail: string; prefix: string; markup: string }[] = [
  {
    key: 'material',
    label: 'Material',
    detail: 'Something you buy and install',
    prefix: 'MAT',
    markup: '20',
  },
  {
    key: 'labor',
    label: 'Labor',
    detail: 'Your crew’s time — hourly or by the job',
    prefix: 'LAB',
    markup: '0',
  },
  {
    key: 'subcontract',
    label: 'Subcontractor',
    detail: 'A price someone else charges you',
    prefix: 'SUB',
    markup: '15',
  },
  {
    key: 'equipment',
    label: 'Equipment',
    detail: 'Rentals, lifts, dumpsters',
    prefix: 'EQP',
    markup: '15',
  },
  {
    key: 'other',
    label: 'Other',
    detail: 'Permits, fees, anything else',
    prefix: 'OTH',
    markup: '0',
  },
]

const UNITS: { key: string; label: string }[] = [
  { key: 'ea', label: 'Each' },
  { key: 'sq_ft', label: 'Square foot' },
  { key: 'lin_ft', label: 'Linear foot' },
  { key: 'sq', label: 'Square (100 sq ft)' },
  { key: 'hour', label: 'Hour' },
  { key: 'day', label: 'Day' },
  { key: 'load', label: 'Load' },
]

const DRIVERS: { key: string; label: string; detail: string }[] = [
  { key: 'sq_ft', label: 'Square feet', detail: 'Walls, floors, ceilings, siding' },
  { key: 'lin_ft', label: 'Linear feet', detail: 'Trim, gutters, fascia, framed walls' },
  { key: 'sq', label: 'Squares (100 sq ft)', detail: 'Siding and roofing by the square' },
  { key: 'opening', label: 'Openings', detail: 'Windows and doors, one per opening' },
  { key: 'ea', label: 'Each', detail: 'Fixtures, cabinets, anything you count' },
]

const UNIT_SHORT: Record<string, string> = {
  ea: 'ea',
  sq_ft: 'sq ft',
  lin_ft: 'lin ft',
  sq: 'sq',
  hour: 'hr',
  day: 'day',
  load: 'load',
  opening: 'opening',
}

function slug(s: string): string {
  return s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 20)
}

function cents(input: string): Cents | null {
  try {
    const c = parseCents(input)
    return c >= 0 ? c : null
  } catch {
    return null
  }
}

function pctToBp(input: string): number | null {
  const n = Number(input)
  return Number.isFinite(n) && n >= 0 && n <= 500 ? Math.round(n * 100) : null
}

export default function NewPricebookEntry() {
  const router = useRouter()
  const [what, setWhat] = useState<'item' | 'assembly' | ''>('')
  const [items, setItems] = useState<Item[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  // Item
  const [kind, setKind] = useState<Kind | ''>('')
  const [name, setName] = useState('')
  const [unit, setUnit] = useState('ea')
  const [code, setCode] = useState('')
  const [codeTouched, setCodeTouched] = useState(false)
  const [cost, setCost] = useState('')
  const [markup, setMarkup] = useState('20')
  const [taxable, setTaxable] = useState(true)

  // Assembly
  const [asmName, setAsmName] = useState('')
  const [driver, setDriver] = useState('sq_ft')
  const [parts, setParts] = useState<Part[]>([])
  const [search, setSearch] = useState('')
  const [sample, setSample] = useState('100')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ label: string; href: string } | null>(null)

  useEffect(() => {
    const q = router.query.type
    if (q === 'item' || q === 'assembly') setWhat(q)
  }, [router.query.type])

  useEffect(() => {
    void (async () => {
      const h = await authHeaders()
      if (!h) {
        void router.replace('/auth/login?next=/pricebook/new')
        return
      }
      const r = await fetch('/api/catalog', { headers: h })
      if (!r.ok) {
        setLoadError('Could not load your pricebook. Check your signal.')
        return
      }
      setItems(await r.json())
    })()
  }, [router])

  const kindInfo = KINDS.find((k) => k.key === kind)
  const suggestedCode = kindInfo && name.trim() ? `${kindInfo.prefix}-${slug(name)}` : ''
  const finalCode = (codeTouched ? code : suggestedCode).trim()
  const codeTaken = items.some((i) => i.code.toLowerCase() === finalCode.toLowerCase())
  const costCents = cents(cost)
  const markupBp = pctToBp(markup)
  const sellCents =
    costCents !== null && markupBp !== null ? applyMarkup(costCents, markupBp) : null

  function pickKind(k: Kind) {
    setKind(k)
    const info = KINDS.find((x) => x.key === k)!
    setMarkup(info.markup)
    setTaxable(k === 'material' || k === 'equipment')
    if (k === 'labor') {
      setUnit('hour')
      if (!cost) setCost('105.00')
    }
  }

  // ── Assembly helpers ──────────────────────────────────────────────────────
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return []
    const used = new Set(parts.map((p) => p.itemId))
    return items
      .filter((i) => !used.has(i.id) && `${i.code} ${i.name}`.toLowerCase().includes(q))
      .slice(0, 8)
  }, [items, search, parts])

  const partProblem = parts.find((p) => {
    const q = Number(p.qty)
    const w = Number(p.wastePct || '0')
    return !(Number.isFinite(q) && q > 0) || !(Number.isFinite(w) && w >= 0 && w <= 100)
  })

  const sampleQty = Number(sample)
  const preview = useMemo(() => {
    if (partProblem || parts.length === 0 || !(sampleQty >= 0)) return null
    const comps = parts.map((p) => {
      const it = byId.get(p.itemId)!
      return { it, p }
    })
    const result = computeTakeoff(
      {
        name: asmName || 'Assembly',
        driverUnit: driver,
        components: comps.map(({ it, p }) => ({
          name: it.name,
          unit: it.unit,
          quantityPerDriver: Number(p.qty),
          wastePercentBp: Math.round(Number(p.wastePct || '0') * 100),
          roundingRule: p.roundUp ? 'up_to_unit' : 'exact',
          packageSize: 1,
          unitCostCents: it.unit_cost_cents as Cents,
        })),
      },
      sampleQty,
    )
    const lines = result.components.map((c, n) => {
      const it = comps[n]!.it
      return {
        ...c,
        sellCents: multiplyCents(
          applyMarkup(it.unit_cost_cents as Cents, it.default_markup_bp),
          c.purchaseQuantity,
        ),
      }
    })
    return { lines, totalCents: sumCents(lines.map((l) => l.sellCents)) }
  }, [parts, partProblem, byId, asmName, driver, sampleQty])

  function updatePart(i: number, patch: Partial<Part>) {
    setParts((cur) => cur.map((p, n) => (n === i ? { ...p, ...patch } : p)))
  }

  async function finish() {
    setBusy(true)
    setError(null)
    try {
      const h = await authHeaders()
      if (!h) throw new Error('Your session expired. Sign in again.')
      if (what === 'item') {
        const r = await fetch('/api/catalog', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            code: finalCode,
            name: name.trim(),
            kind,
            unit,
            unit_cost_cents: costCents,
            default_markup_bp: markupBp,
            taxable,
          }),
        })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(b.error ?? `Could not save (${r.status}).`)
        setSaved({ label: name.trim(), href: '/catalog' })
      } else {
        const r = await fetch('/api/assembly', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            name: asmName.trim(),
            driver_unit: driver,
            components: parts.map((p, n) => ({
              catalog_item_id: p.itemId,
              quantity_per_driver: Number(p.qty),
              waste_percent_bp: Math.round(Number(p.wastePct || '0') * 100),
              rounding_rule: p.roundUp ? 'up_to_unit' : 'exact',
              package_size: 1,
              sort_order: n,
            })),
          }),
        })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(b.error ?? `Could not save (${r.status}).`)
        setSaved({ label: asmName.trim(), href: b.id ? `/assemblies/${b.id}` : '/assemblies' })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setSaved(null)
    setWhat('')
    setKind('')
    setName('')
    setCode('')
    setCodeTouched(false)
    setCost('')
    setAsmName('')
    setParts([])
    setSearch('')
    void router.replace('/pricebook/new', undefined, { shallow: true })
  }

  if (saved) {
    return (
      <main className="wiz-shell">
        <Head>
          <title>Saved — PaperTrail</title>
        </Head>
        <p className="wiz-kicker">Pricebook</p>
        <h1 className="wiz-title">Saved</h1>
        <p className="wiz-hint">“{saved.label}” is in your pricebook.</p>
        <div className="wiz-done" style={{ marginTop: '1.25rem' }}>
          <button type="button" className="wiz-btn wiz-btn--next" onClick={reset}>
            Add another
          </button>
          <Link href={saved.href} className="wiz-btn wiz-btn--back wiz-link">
            Open it
          </Link>
        </div>
      </main>
    )
  }

  const first = {
    title: 'What are you adding?',
    blocker: what ? null : 'Pick one.',
    content: (
      <>
        <Choice
          selected={what === 'item'}
          onSelect={() => setWhat('item')}
          title="A single item"
          detail="One price: a material, an hour of labor, a sub’s quote, a fee"
        />
        <Choice
          selected={what === 'assembly'}
          onSelect={() => setWhat('assembly')}
          title="A measured recipe (assembly)"
          detail="One measurement in, every line out — e.g. siding per sq ft pulls panels, wrap, trim and labor"
        />
      </>
    ),
  }

  const itemSteps = [
    {
      title: 'What kind?',
      blocker: kind ? null : 'Pick a kind.',
      content: (
        <>
          {KINDS.map((k) => (
            <Choice
              key={k.key}
              selected={kind === k.key}
              onSelect={() => pickKind(k.key)}
              title={k.label}
              detail={k.detail}
            />
          ))}
        </>
      ),
    },
    {
      title: 'Name and unit',
      hint: 'Name it the way you’d say it on site. The unit is how you buy or charge for it.',
      blocker:
        name.trim().length < 2
          ? 'Enter a name.'
          : !finalCode
            ? 'Enter a code.'
            : codeTaken
              ? `Code ${finalCode} is already used — change it.`
              : null,
      content: (
        <>
          <label className="field-label" htmlFor="pb-name">
            Name
          </label>
          <input
            id="pb-name"
            className="field-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === 'labor' ? 'e.g. Carpenter' : 'e.g. 2x6x8 stud'}
          />
          <p className="field-label">Sold by the</p>
          {UNITS.map((u) => (
            <Choice
              key={u.key}
              selected={unit === u.key}
              onSelect={() => setUnit(u.key)}
              title={u.label}
            />
          ))}
          <label className="field-label" htmlFor="pb-code">
            Code (short, unique)
          </label>
          <input
            id="pb-code"
            className="field-input"
            value={codeTouched ? code : suggestedCode}
            onChange={(e) => {
              setCodeTouched(true)
              setCode(e.target.value.toUpperCase())
            }}
          />
        </>
      ),
    },
    {
      title: 'Price',
      hint:
        kind === 'labor'
          ? 'What you charge for an hour of this labor. At $100+/hr, keep markup at 0 and put your rate here.'
          : 'What it costs you, and how much you add on top.',
      blocker:
        costCents === null
          ? 'Enter a cost, e.g. 12.50.'
          : markupBp === null
            ? 'Markup must be between 0 and 500%.'
            : null,
      content: (
        <>
          <label className="field-label" htmlFor="pb-cost">
            {kind === 'labor' ? 'Rate' : 'Your cost'} per {UNIT_SHORT[unit]} ($)
          </label>
          <input
            id="pb-cost"
            className="field-input"
            inputMode="decimal"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
            placeholder="0.00"
          />
          <label className="field-label" htmlFor="pb-markup">
            Markup (%)
          </label>
          <input
            id="pb-markup"
            className="field-input"
            inputMode="decimal"
            value={markup}
            onChange={(e) => setMarkup(e.target.value)}
          />
          <label
            className="field-label"
            style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}
          >
            <input
              type="checkbox"
              checked={taxable}
              onChange={(e) => setTaxable(e.target.checked)}
            />
            Taxable
          </label>
          {sellCents !== null ? (
            <p className="wiz-hint">
              Client price: <strong>{formatCents(sellCents)}</strong> per {UNIT_SHORT[unit]}
            </p>
          ) : null}
        </>
      ),
    },
    {
      title: 'Check and save',
      content: (
        <dl className="wiz-summary">
          <dt>Item</dt>
          <dd>
            {name.trim()} <span style={{ opacity: 0.6 }}>({finalCode})</span>
          </dd>
          <dt>Kind</dt>
          <dd>{kindInfo?.label}</dd>
          <dt>Price</dt>
          <dd>
            {costCents !== null ? formatCents(costCents) : '—'} per {UNIT_SHORT[unit]} + {markup}% ={' '}
            {sellCents !== null ? formatCents(sellCents) : '—'}
          </dd>
          <dt>Tax</dt>
          <dd>{taxable ? 'Taxable' : 'Not taxable'}</dd>
        </dl>
      ),
    },
  ]

  const asmSteps = [
    {
      title: 'Name it and pick how it’s measured',
      hint: 'You’ll type this one measurement on every estimate that uses it.',
      blocker: asmName.trim().length < 2 ? 'Enter a name.' : null,
      content: (
        <>
          <label className="field-label" htmlFor="pb-asm-name">
            Name
          </label>
          <input
            id="pb-asm-name"
            className="field-input"
            value={asmName}
            onChange={(e) => setAsmName(e.target.value)}
            placeholder="e.g. LP SmartSide lap, installed"
          />
          <p className="field-label">Measured in</p>
          {DRIVERS.map((d) => (
            <Choice
              key={d.key}
              selected={driver === d.key}
              onSelect={() => setDriver(d.key)}
              title={d.label}
              detail={d.detail}
            />
          ))}
        </>
      ),
    },
    {
      title: 'What goes into it?',
      hint: `For each pricebook item, how much per ${UNIT_SHORT[driver]}. Include labor hours too.`,
      blocker:
        parts.length === 0
          ? 'Add at least one item.'
          : partProblem
            ? 'Every item needs an amount above 0, and waste between 0 and 100%.'
            : null,
      content: (
        <>
          {parts.map((p, i) => {
            const it = byId.get(p.itemId)!
            return (
              <div key={p.itemId} className="wiz-part">
                <div className="wiz-part-head">
                  <strong>{it.name}</strong>
                  <button
                    type="button"
                    className="wiz-part-remove"
                    onClick={() => setParts((cur) => cur.filter((_, n) => n !== i))}
                    aria-label={`Remove ${it.name}`}
                  >
                    ✕
                  </button>
                </div>
                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  <div style={{ flex: 2 }}>
                    <label className="field-label" htmlFor={`pq-${i}`}>
                      {UNIT_SHORT[it.unit]} per {UNIT_SHORT[driver]}
                    </label>
                    <input
                      id={`pq-${i}`}
                      className="field-input"
                      inputMode="decimal"
                      value={p.qty}
                      onChange={(e) => updatePart(i, { qty: e.target.value })}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="field-label" htmlFor={`pw-${i}`}>
                      Waste %
                    </label>
                    <input
                      id={`pw-${i}`}
                      className="field-input"
                      inputMode="decimal"
                      value={p.wastePct}
                      onChange={(e) => updatePart(i, { wastePct: e.target.value })}
                    />
                  </div>
                </div>
                <label
                  className="field-label"
                  style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}
                >
                  <input
                    type="checkbox"
                    checked={p.roundUp}
                    onChange={(e) => updatePart(i, { roundUp: e.target.checked })}
                  />
                  Always round up (otherwise rounds to the nearest whole {UNIT_SHORT[it.unit]})
                </label>
              </div>
            )
          })}
          <label className="field-label" htmlFor="pb-search">
            Add an item from your pricebook
          </label>
          <input
            id="pb-search"
            className="field-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or code"
          />
          {matches.map((it) => (
            <Choice
              key={it.id}
              selected={false}
              onSelect={() => {
                setParts((cur) => [
                  ...cur,
                  {
                    itemId: it.id,
                    qty: '',
                    wastePct: it.kind === 'material' ? '10' : '0',
                    roundUp: it.kind === 'material',
                  },
                ])
                setSearch('')
              }}
              title={it.name}
              detail={`${it.code} · ${formatCents(it.unit_cost_cents as Cents)} / ${UNIT_SHORT[it.unit] ?? it.unit}`}
            />
          ))}
          {search.trim() && matches.length === 0 ? (
            <p className="wiz-hint">
              No match. <Link href="/pricebook/new?type=item">Add the item first</Link>, then come
              back.
            </p>
          ) : null}
        </>
      ),
    },
    {
      title: 'Try it',
      hint: 'Enter a sample measurement to check the numbers before you save.',
      blocker: preview ? null : 'Enter a sample measurement.',
      content: (
        <>
          <label className="field-label" htmlFor="pb-sample">
            Sample: how many {UNIT_SHORT[driver]}
          </label>
          <input
            id="pb-sample"
            className="field-input"
            inputMode="decimal"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
          />
          {preview ? (
            <>
              <dl className="wiz-summary">
                {preview.lines.map((l) => (
                  <div key={l.name} style={{ display: 'contents' }}>
                    <dt>
                      {l.name} — {l.purchaseQuantity} {UNIT_SHORT[l.unit] ?? l.unit}
                    </dt>
                    <dd>{formatCents(l.sellCents)}</dd>
                  </div>
                ))}
              </dl>
              <p className="wiz-hint">
                Client price for {sample} {UNIT_SHORT[driver]}:{' '}
                <strong>{formatCents(preview.totalCents)}</strong>
                {sampleQty > 0
                  ? ` (about ${formatCents(Math.round(preview.totalCents / sampleQty) as Cents)} per ${UNIT_SHORT[driver]})`
                  : ''}
              </p>
            </>
          ) : null}
        </>
      ),
    },
    {
      title: 'Check and save',
      content: (
        <dl className="wiz-summary">
          <dt>Assembly</dt>
          <dd>{asmName.trim()}</dd>
          <dt>Measured in</dt>
          <dd>{DRIVERS.find((d) => d.key === driver)?.label}</dd>
          <dt>Items</dt>
          <dd>
            {parts
              .map((p) => {
                const it = byId.get(p.itemId)!
                return `${it.name} × ${p.qty}`
              })
              .join(', ')}
          </dd>
        </dl>
      ),
    },
  ]

  return (
    <>
      <Head>
        <title>Add to pricebook — PaperTrail</title>
      </Head>
      {loadError ? (
        <main className="wiz-shell">
          <p className="wiz-error">{loadError}</p>
        </main>
      ) : (
        <Wizard
          key={what || 'none'}
          title={
            what === 'assembly'
              ? 'New assembly'
              : what === 'item'
                ? 'New pricebook item'
                : 'Add to pricebook'
          }
          finishLabel="Save"
          busy={busy}
          error={error}
          onFinish={() => void finish()}
          onCancel={() => router.back()}
          steps={[first, ...(what === 'assembly' ? asmSteps : what === 'item' ? itemSteps : [])]}
        />
      )}
    </>
  )
}
