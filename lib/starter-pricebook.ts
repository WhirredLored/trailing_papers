import type { Database } from '../types/supabase'

/**
 * Starter pricebook — catalog items, assemblies and phase templates a new company can
 * load per trade, then edit to its own costs.
 *
 * WHERE THE NUMBERS COME FROM (researched December 2026, eastern Iowa — Cedar Rapids,
 * Iowa City, Waterloo and the counties between):
 *  - Labor is priced at LABOR_RATE_CENTS an hour with no markup, so every labor hour on an
 *    estimate earns at least the owner's $100/hour floor.
 *  - Materials are big-box (Menards-class) retail with MATERIAL_MARKUP_BP on top.
 *  - Assembly labor rates were tuned so the installed price per unit lands inside the
 *    published 2026 local/regional ranges for that work; the range each was checked
 *    against is in the assembly's notes and is asserted in starter-pricebook.test.ts.
 *
 * These are starting points, not quotes. Every item carries STARTER_NOTE so it is obvious
 * on the pricebook screen that it has not been checked against the owner's supplier.
 */

type Kind = Database['public']['Enums']['catalog_item_kind']
type Unit = Database['public']['Enums']['catalog_item_unit']
type DriverUnit = Database['public']['Enums']['assembly_driver_unit']
type RoundingRule = Database['public']['Enums']['rounding_rule']

export type TradeKey = 'exterior' | 'windows_doors' | 'framing' | 'interior'

export const TRADES: { key: TradeKey; label: string; hint: string }[] = [
  {
    key: 'exterior',
    label: 'Siding & exterior trim',
    hint: 'Vinyl, fiber-cement, soffit, fascia, wraps, gutters',
  },
  { key: 'windows_doors', label: 'Windows & doors', hint: 'Replacement and new-construction' },
  {
    key: 'framing',
    label: 'Framing to finished surface',
    hint: 'Framing, sheathing, insulation, drywall',
  },
  { key: 'interior', label: 'Interior remodel', hint: 'Paint, flooring, tile, trim, cabinets' },
]

export const LABOR_RATE_CENTS = 10500
export const MATERIAL_MARKUP_BP = 2000
export const SUBCONTRACT_MARKUP_BP = 1500
export const STARTER_NOTE =
  'Starter price (eastern Iowa, Dec 2026). Check against your supplier before quoting.'

export type StarterItem = {
  code: string
  name: string
  kind: Kind
  unit: Unit
  unit_cost_cents: number
  default_markup_bp: number
  taxable: boolean
  description: string
  trades: TradeKey[]
}

export type StarterComponent = {
  code: string
  qty: number
  wasteBp?: number
  rounding?: RoundingRule
  note?: string
}

export type StarterAssembly = {
  name: string
  trade: TradeKey
  driverUnit: DriverUnit
  description: string
  /** Installed price per driver unit this was checked against, in cents. */
  marketRangeCents: [number, number]
  notes: string
  components: StarterComponent[]
}

export type StarterPhaseTemplate = {
  name: string
  trades: TradeKey[]
  phases: { name: string; shots?: string[] }[]
}

const ALL: TradeKey[] = ['exterior', 'windows_doors', 'framing', 'interior']

function labor(code: string, name: string, trades: TradeKey[]): StarterItem {
  return {
    code,
    name,
    kind: 'labor',
    unit: 'hour',
    unit_cost_cents: LABOR_RATE_CENTS,
    default_markup_bp: 0,
    taxable: false,
    description: `Your labor at $${LABOR_RATE_CENTS / 100}/hr. ${STARTER_NOTE}`,
    trades,
  }
}

function mat(
  code: string,
  name: string,
  unit: Unit,
  cents: number,
  trades: TradeKey[],
  detail = '',
): StarterItem {
  return {
    code,
    name,
    kind: 'material',
    unit,
    unit_cost_cents: cents,
    default_markup_bp: MATERIAL_MARKUP_BP,
    taxable: true,
    description: `${detail ? detail + ' ' : ''}${STARTER_NOTE}`,
    trades,
  }
}

function sub(
  code: string,
  name: string,
  unit: Unit,
  cents: number,
  trades: TradeKey[],
  detail = '',
): StarterItem {
  return {
    code,
    name,
    kind: 'subcontract',
    unit,
    unit_cost_cents: cents,
    default_markup_bp: SUBCONTRACT_MARKUP_BP,
    taxable: false,
    description: `${detail ? detail + ' ' : ''}${STARTER_NOTE}`,
    trades,
  }
}

export const STARTER_ITEMS: StarterItem[] = [
  // ── Labor ────────────────────────────────────────────────────────────────
  labor('LAB-CARP', 'Carpentry labor', ['framing', 'interior', 'windows_doors', 'exterior']),
  labor('LAB-SIDING', 'Siding & exterior trim labor', ['exterior']),
  labor('LAB-WINDOW', 'Window & door install labor', ['windows_doors']),
  labor('LAB-DRYWALL', 'Drywall hang & finish labor', ['framing', 'interior']),
  labor('LAB-PAINT', 'Painting labor', ['interior', 'framing']),
  labor('LAB-FLOOR', 'Flooring labor', ['interior']),
  labor('LAB-TILE', 'Tile labor', ['interior']),
  labor('LAB-DEMO', 'Demolition labor', ALL),
  labor('LAB-CLEAN', 'Cleanup labor', ALL),
  {
    code: 'OTH-DUMP',
    name: 'Dumpster, 20 yd (delivered, hauled)',
    kind: 'other',
    unit: 'ea',
    unit_cost_cents: 47500,
    default_markup_bp: SUBCONTRACT_MARKUP_BP,
    taxable: false,
    description: `Roll-off rental incl. one haul and disposal. ${STARTER_NOTE}`,
    trades: ALL,
  },
  mat('GEN-CAULK', 'Exterior sealant, 10 oz tube', 'ea', 900, ALL),
  mat('GEN-FOAM', 'Low-expansion foam, can', 'ea', 900, ['windows_doors', 'exterior']),
  mat('GEN-SHIM', 'Composite shims, bundle', 'ea', 500, ['windows_doors', 'interior']),

  // ── Siding & exterior trim ───────────────────────────────────────────────
  mat('SID-VINYL', 'Vinyl siding, mid grade (per square)', 'sq', 14000, ['exterior'], '100 sq ft.'),
  mat(
    'SID-FC',
    'Fiber-cement lap siding, primed (per square)',
    'sq',
    32000,
    ['exterior'],
    '100 sq ft exposed.',
  ),
  mat('SID-JCH', 'J-channel, 12.5 ft', 'ea', 900, ['exterior']),
  mat('SID-START', 'Starter strip, 12 ft', 'ea', 800, ['exterior']),
  mat('SID-UTIL', 'Utility / finish trim, 12.5 ft', 'ea', 900, ['exterior']),
  mat('SID-CORNER', 'Outside corner post, 10 ft', 'ea', 3200, ['exterior']),
  mat(
    'SID-WRAP',
    'House wrap, 9 x 150 ft roll',
    'ea',
    17500,
    ['exterior', 'framing'],
    'Covers ~1,350 sq ft.',
  ),
  mat('SID-TAPE', 'House wrap seam tape, roll', 'ea', 1400, ['exterior', 'framing']),
  mat('SID-NAILS', 'Siding nails, 5 lb box', 'ea', 2200, ['exterior'], '~6 squares per box.'),
  mat(
    'SID-FCNAIL',
    'Fiber-cement siding nails, coil box',
    'ea',
    4500,
    ['exterior'],
    '~5 squares per box.',
  ),
  mat('TRM-SOFFIT', 'Vented soffit panel, 16 in x 12 ft', 'ea', 2600, ['exterior']),
  mat('TRM-FASCIA', 'Aluminum fascia cover, 6 in x 12 ft', 'ea', 2200, ['exterior']),
  mat('TRM-COIL', 'Aluminum trim coil, 24 in x 50 ft', 'ea', 15500, ['exterior', 'windows_doors']),
  mat('TRM-PVC', 'PVC trim board, 1x6 x 12 ft', 'ea', 3800, ['exterior']),
  sub('GUT-SEAMLESS', 'Seamless aluminum gutter, 5 in (installed by sub)', 'lin_ft', 1000, [
    'exterior',
  ]),
  sub('GUT-DOWN', 'Downspout, 2x3 (installed by sub)', 'lin_ft', 900, ['exterior']),

  // ── Windows & doors ──────────────────────────────────────────────────────
  mat(
    'WIN-REPL',
    'Vinyl replacement window, standard size',
    'ea',
    32000,
    ['windows_doors'],
    'Double-hung or slider up to ~36 x 60 in.',
  ),
  mat(
    'WIN-REPL-LG',
    'Vinyl replacement window, large / picture',
    'ea',
    60000,
    ['windows_doors'],
    'Over ~36 x 60 in.',
  ),
  mat('WIN-NC', 'Vinyl new-construction window (nail fin)', 'ea', 34000, [
    'windows_doors',
    'framing',
  ]),
  mat('WIN-FLASH', 'Flashing tape, 4 in x 75 ft', 'ea', 2400, [
    'windows_doors',
    'exterior',
    'framing',
  ]),
  mat(
    'WIN-CASING',
    'Interior casing kit, one window',
    'ea',
    4500,
    ['windows_doors', 'interior'],
    'Primed casing, stool and apron.',
  ),
  mat('DR-ENTRY', 'Prehung entry door, steel or fiberglass', 'ea', 55000, ['windows_doors']),
  mat('DR-PATIO', 'Sliding patio door, 6 ft vinyl', 'ea', 120000, ['windows_doors']),
  mat('DR-STORM', 'Storm door, full view', 'ea', 28000, ['windows_doors']),
  mat('DR-INT', 'Prehung interior door, 6-panel hollow core', 'ea', 9500, [
    'windows_doors',
    'interior',
  ]),
  mat('DR-LOCK', 'Entry lockset + deadbolt', 'ea', 7500, ['windows_doors']),
  mat('DR-PASS', 'Interior passage knob / lever', 'ea', 2000, ['windows_doors', 'interior']),

  // ── Framing, sheathing, insulation, drywall ─────────────────────────────
  mat('FRM-2X4-8', 'Stud, 2x4 x 8 ft', 'ea', 450, ['framing']),
  mat('FRM-2X4-16', 'Plate, 2x4 x 16 ft', 'ea', 950, ['framing']),
  mat('FRM-2X6-8', 'Stud, 2x6 x 8 ft', 'ea', 750, ['framing']),
  mat('FRM-2X6-16', 'Plate, 2x6 x 16 ft', 'ea', 1600, ['framing']),
  mat('FRM-2X10-12', 'Joist, 2x10 x 12 ft', 'ea', 2200, ['framing']),
  mat('FRM-LVL', 'LVL header, 1-3/4 x 9-1/4 (per ft)', 'lin_ft', 1200, ['framing']),
  mat('FRM-NAILS', 'Framing nails, coil box', 'ea', 5500, ['framing']),
  mat('FRM-ADH', 'Construction adhesive, tube', 'ea', 700, ['framing']),
  mat('SHT-OSB', 'OSB sheathing, 7/16 x 4 x 8', 'ea', 1450, ['framing', 'exterior']),
  mat('SHT-SUBFLR', 'Subfloor, 3/4 T&G x 4 x 8', 'ea', 4200, ['framing']),
  mat('INS-R13', 'Batt insulation R-13 (2x4), bag', 'ea', 2800, ['framing'], '~40 sq ft per bag.'),
  mat('INS-R19', 'Batt insulation R-19 (2x6), bag', 'ea', 4500, ['framing'], '~48 sq ft per bag.'),
  mat(
    'INS-BLOWN',
    'Blown fiberglass, bag (attic)',
    'ea',
    1500,
    ['framing'],
    '~40 sq ft per bag at R-38.',
  ),
  mat('INS-POLY', 'Poly vapor retarder, 6 mil 10 x 100', 'ea', 9000, ['framing']),
  mat('DW-12', 'Drywall, 1/2 in x 4 x 8', 'ea', 1550, ['framing', 'interior']),
  mat('DW-58', 'Drywall, 5/8 in type X x 4 x 8', 'ea', 1950, ['framing', 'interior']),
  mat('DW-MR', 'Drywall, moisture resistant 1/2 x 4 x 8', 'ea', 2100, ['framing', 'interior']),
  mat('DW-MUD', 'Joint compound, 4.5 gal', 'ea', 2200, ['framing', 'interior']),
  mat('DW-TAPE', 'Paper joint tape, 500 ft', 'ea', 600, ['framing', 'interior']),
  mat('DW-SCREW', 'Drywall screws, 5 lb', 'ea', 3000, ['framing', 'interior']),
  mat('DW-BEAD', 'Corner bead, 8 ft', 'ea', 500, ['framing', 'interior']),

  // ── Interior finish ──────────────────────────────────────────────────────
  mat('PNT-PRIMER', 'Primer, gallon', 'ea', 3000, ['interior', 'framing'], '~350 sq ft/gal.'),
  mat(
    'PNT-WALL',
    'Interior wall paint, gallon',
    'ea',
    4500,
    ['interior', 'framing'],
    '~350 sq ft/gal/coat.',
  ),
  mat('PNT-TRIM', 'Trim enamel, gallon', 'ea', 6000, ['interior']),
  mat(
    'PNT-SUND',
    'Paint sundries (tape, plastic, roller covers)',
    'ea',
    2500,
    ['interior', 'framing'],
    'Per ~400 sq ft.',
  ),
  mat('FLR-LVP', 'Luxury vinyl plank, mid grade', 'sq_ft', 300, ['interior']),
  mat('FLR-UNDER', 'Flooring underlayment, 100 sq ft roll', 'ea', 3500, ['interior']),
  mat('FLR-TILE', 'Porcelain floor tile, mid grade', 'sq_ft', 350, ['interior']),
  mat('FLR-THINSET', 'Modified thinset, 50 lb', 'ea', 2800, ['interior'], '~80 sq ft per bag.'),
  mat('FLR-GROUT', 'Grout, 25 lb', 'ea', 2500, ['interior'], '~100 sq ft per bag.'),
  mat('FLR-BACKER', 'Cement backer board, 3 x 5', 'ea', 1500, ['interior']),
  mat('TRM-BASE', 'Baseboard, primed MDF 3-1/4 in', 'lin_ft', 120, ['interior']),
  mat('TRM-CASE', 'Door casing, primed 2-1/4 in', 'lin_ft', 150, ['interior']),
  mat('CAB-BASE', 'Stock base cabinet (per ft)', 'lin_ft', 22000, ['interior']),
  mat('CAB-WALL', 'Stock wall cabinet (per ft)', 'lin_ft', 16000, ['interior']),
  mat('CTR-LAM', 'Laminate countertop (per ft)', 'lin_ft', 4500, ['interior']),
  sub('CTR-QUARTZ', 'Quartz countertop, fabricated & installed (sub)', 'sq_ft', 6500, ['interior']),
]

const SQ = 'sq_ft' as const

export const STARTER_ASSEMBLIES: StarterAssembly[] = [
  // ── Exterior ─────────────────────────────────────────────────────────────
  {
    name: 'Tear off existing siding',
    trade: 'exterior',
    driverUnit: SQ,
    description: 'Strip one layer, haul off, clean up. Per sq ft of wall.',
    marketRangeCents: [100, 250],
    notes:
      'Checked against $1–2.50/sq ft tear-off. Double layer or stucco: roughly double the labor.',
    components: [
      { code: 'LAB-DEMO', qty: 0.012, rounding: 'exact', note: '~83 sq ft per hour' },
      { code: 'OTH-DUMP', qty: 0.0004, note: 'One 20 yd per ~2,500 sq ft' },
      { code: 'LAB-CLEAN', qty: 0.003, rounding: 'exact' },
    ],
  },
  {
    name: 'Vinyl siding, installed',
    trade: 'exterior',
    driverUnit: SQ,
    description:
      'House wrap, starter, J-channel, trim, nails, sealant and labor. Per sq ft of wall.',
    marketRangeCents: [400, 900],
    notes:
      'Checked against $4–9/sq ft installed vinyl, Cedar Rapids 2026. Corners priced separately.',
    components: [
      { code: 'SID-VINYL', qty: 0.01, wasteBp: 1000 },
      { code: 'SID-WRAP', qty: 0.0008, note: 'Roll covers ~1,350 sq ft' },
      { code: 'SID-TAPE', qty: 0.0005 },
      { code: 'SID-START', qty: 0.008 },
      { code: 'SID-JCH', qty: 0.02 },
      { code: 'SID-UTIL', qty: 0.006 },
      { code: 'SID-NAILS', qty: 0.0017 },
      { code: 'GEN-CAULK', qty: 0.002 },
      { code: 'LAB-SIDING', qty: 0.028, rounding: 'exact', note: '~2.8 hr per square' },
    ],
  },
  {
    name: 'Fiber-cement lap siding, installed',
    trade: 'exterior',
    driverUnit: SQ,
    description:
      'Primed lap siding over house wrap, fasteners, sealant and labor. Per sq ft of wall.',
    marketRangeCents: [800, 1400],
    notes: 'Checked against $8–14/sq ft installed fiber cement (Iowa). Paint not included.',
    components: [
      { code: 'SID-FC', qty: 0.01, wasteBp: 1200 },
      { code: 'SID-WRAP', qty: 0.0008 },
      { code: 'SID-TAPE', qty: 0.0005 },
      { code: 'SID-FCNAIL', qty: 0.002 },
      { code: 'GEN-CAULK', qty: 0.004 },
      { code: 'LAB-SIDING', qty: 0.045, rounding: 'exact', note: '~4.5 hr per square' },
    ],
  },
  {
    name: 'Outside corner post',
    trade: 'exterior',
    driverUnit: 'ea',
    description: 'One 10 ft vinyl corner post, installed.',
    marketRangeCents: [6000, 15000],
    notes: 'Checked against $60–150 per corner.',
    components: [
      { code: 'SID-CORNER', qty: 1 },
      { code: 'LAB-SIDING', qty: 0.5, rounding: 'exact' },
    ],
  },
  {
    name: 'Soffit, vented (16 in eave)',
    trade: 'exterior',
    driverUnit: 'lin_ft',
    description: 'Vented panels and J-channel. Per lin ft of eave.',
    marketRangeCents: [800, 2500],
    notes: 'Checked against $8–25/lin ft.',
    components: [
      { code: 'TRM-SOFFIT', qty: 0.0833, wasteBp: 1000 },
      { code: 'SID-JCH', qty: 0.17 },
      { code: 'LAB-SIDING', qty: 0.12, rounding: 'exact' },
    ],
  },
  {
    name: 'Fascia wrap, aluminum',
    trade: 'exterior',
    driverUnit: 'lin_ft',
    description: 'Cover existing fascia. Per lin ft.',
    marketRangeCents: [600, 1500],
    notes: 'Checked against $6–15/lin ft.',
    components: [
      { code: 'TRM-FASCIA', qty: 0.0833, wasteBp: 1000 },
      { code: 'LAB-SIDING', qty: 0.08, rounding: 'exact' },
    ],
  },
  {
    name: 'Window or door exterior wrap (coil)',
    trade: 'exterior',
    driverUnit: 'opening',
    description: 'Bend and wrap brick-mould / casing with trim coil. Per opening.',
    marketRangeCents: [10000, 25000],
    notes: 'Checked against $100–250 per opening.',
    components: [
      { code: 'TRM-COIL', qty: 0.12, note: '~6 ft of coil per opening' },
      { code: 'GEN-CAULK', qty: 0.5 },
      { code: 'LAB-SIDING', qty: 1.25, rounding: 'exact' },
    ],
  },
  {
    name: 'PVC trim board',
    trade: 'exterior',
    driverUnit: 'lin_ft',
    description: '1x6 PVC corner / frieze / band board. Per lin ft.',
    marketRangeCents: [800, 2000],
    notes: 'Checked against $8–20/lin ft.',
    components: [
      { code: 'TRM-PVC', qty: 0.0833, wasteBp: 1000 },
      { code: 'LAB-SIDING', qty: 0.07, rounding: 'exact' },
    ],
  },
  {
    name: 'Seamless gutter (sub)',
    trade: 'exterior',
    driverUnit: 'lin_ft',
    description: '5 in seamless aluminum, installed by sub. Per lin ft.',
    marketRangeCents: [800, 2000],
    notes: 'Checked against $8–20/lin ft installed.',
    components: [{ code: 'GUT-SEAMLESS', qty: 1, rounding: 'exact' }],
  },

  // ── Windows & doors ──────────────────────────────────────────────────────
  {
    name: 'Replacement window, standard',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Remove sash, set insert, insulate, seal. Per window.',
    marketRangeCents: [55000, 120000],
    notes: 'Checked against $600–1,200 per standard vinyl window, Cedar Rapids 2026.',
    components: [
      { code: 'WIN-REPL', qty: 1 },
      { code: 'GEN-FOAM', qty: 0.5 },
      { code: 'GEN-SHIM', qty: 0.25 },
      { code: 'GEN-CAULK', qty: 1 },
      { code: 'LAB-WINDOW', qty: 2.5, rounding: 'exact' },
    ],
  },
  {
    name: 'Replacement window, large / picture',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Large insert or picture unit. Per window.',
    marketRangeCents: [90000, 180000],
    notes: 'Checked against $900–1,800 for large units.',
    components: [
      { code: 'WIN-REPL-LG', qty: 1 },
      { code: 'GEN-FOAM', qty: 1 },
      { code: 'GEN-SHIM', qty: 0.5 },
      { code: 'GEN-CAULK', qty: 1 },
      { code: 'LAB-WINDOW', qty: 3.5, rounding: 'exact' },
    ],
  },
  {
    name: 'New-construction window (full frame)',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Nail-fin window, flashed to the WRB, insulated. Per window.',
    marketRangeCents: [70000, 150000],
    notes: 'Checked against $700–1,500 full-frame install.',
    components: [
      { code: 'WIN-NC', qty: 1 },
      { code: 'WIN-FLASH', qty: 0.33 },
      { code: 'GEN-FOAM', qty: 1 },
      { code: 'GEN-CAULK', qty: 1 },
      { code: 'LAB-WINDOW', qty: 4, rounding: 'exact' },
    ],
  },
  {
    name: 'Interior window trim-out',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Casing, stool and apron, caulk-ready. Per window.',
    marketRangeCents: [12000, 30000],
    notes: 'Checked against $120–300 per window.',
    components: [
      { code: 'WIN-CASING', qty: 1 },
      { code: 'LAB-CARP', qty: 1.25, rounding: 'exact' },
    ],
  },
  {
    name: 'Entry door, prehung',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Remove old, set, flash, insulate, hardware. Per door.',
    marketRangeCents: [100000, 250000],
    notes: 'Checked against $1,000–2,500 installed entry door.',
    components: [
      { code: 'DR-ENTRY', qty: 1 },
      { code: 'DR-LOCK', qty: 1 },
      { code: 'WIN-FLASH', qty: 0.25 },
      { code: 'GEN-FOAM', qty: 1 },
      { code: 'GEN-SHIM', qty: 0.5 },
      { code: 'GEN-CAULK', qty: 2 },
      { code: 'LAB-WINDOW', qty: 5, rounding: 'exact' },
    ],
  },
  {
    name: 'Sliding patio door',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: '6 ft vinyl slider, flashed and insulated. Per door.',
    marketRangeCents: [180000, 350000],
    notes: 'Checked against $1,800–3,500 installed.',
    components: [
      { code: 'DR-PATIO', qty: 1 },
      { code: 'WIN-FLASH', qty: 0.5 },
      { code: 'GEN-FOAM', qty: 1 },
      { code: 'GEN-CAULK', qty: 2 },
      { code: 'LAB-WINDOW', qty: 6, rounding: 'exact' },
    ],
  },
  {
    name: 'Storm door',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Full-view storm door, installed. Per door.',
    marketRangeCents: [40000, 80000],
    notes: 'Checked against $400–800 installed.',
    components: [
      { code: 'DR-STORM', qty: 1 },
      { code: 'LAB-WINDOW', qty: 2, rounding: 'exact' },
    ],
  },
  {
    name: 'Interior door, prehung',
    trade: 'windows_doors',
    driverUnit: 'opening',
    description: 'Set, shim, hardware, ready for casing. Per door.',
    marketRangeCents: [25000, 60000],
    notes: 'Checked against $250–600 installed.',
    components: [
      { code: 'DR-INT', qty: 1 },
      { code: 'DR-PASS', qty: 1 },
      { code: 'GEN-SHIM', qty: 0.5 },
      { code: 'LAB-CARP', qty: 1.75, rounding: 'exact' },
    ],
  },

  // ── Framing to finished surface ──────────────────────────────────────────
  {
    name: 'Interior wall framing, 2x4 @ 16 in',
    trade: 'framing',
    driverUnit: 'lin_ft',
    description: '8 ft wall: studs, double top plate, bottom plate. Per lin ft of wall.',
    marketRangeCents: [3200, 6400],
    notes: 'Checked against $4–8/sq ft of wall (8 ft tall = $32–64/lin ft).',
    components: [
      { code: 'FRM-2X4-8', qty: 0.85, wasteBp: 1000, note: '16 in OC + corners and blocking' },
      { code: 'FRM-2X4-16', qty: 0.1875, wasteBp: 1000, note: 'Three plates' },
      { code: 'FRM-NAILS', qty: 0.01 },
      { code: 'LAB-CARP', qty: 0.3, rounding: 'exact' },
    ],
  },
  {
    name: 'Exterior wall framing, 2x6 @ 16 in, sheathed',
    trade: 'framing',
    driverUnit: 'lin_ft',
    description: '8 ft wall: studs, plates, 7/16 OSB. Per lin ft of wall.',
    marketRangeCents: [5600, 9600],
    notes: 'Checked against $7–12/sq ft of wall incl. sheathing.',
    components: [
      { code: 'FRM-2X6-8', qty: 0.85, wasteBp: 1000 },
      { code: 'FRM-2X6-16', qty: 0.1875, wasteBp: 1000 },
      { code: 'SHT-OSB', qty: 0.25, wasteBp: 800 },
      { code: 'FRM-NAILS', qty: 0.015 },
      { code: 'LAB-CARP', qty: 0.45, rounding: 'exact' },
    ],
  },
  {
    name: 'LVL header',
    trade: 'framing',
    driverUnit: 'lin_ft',
    description: 'Double 1-3/4 x 9-1/4 LVL set in an opening. Per lin ft of header.',
    marketRangeCents: [3000, 8000],
    notes: 'Checked against $30–80/lin ft installed.',
    components: [
      { code: 'FRM-LVL', qty: 2, note: 'Two plies' },
      { code: 'LAB-CARP', qty: 0.25, rounding: 'exact' },
    ],
  },
  {
    name: 'Floor framing, 2x10 @ 16 in with subfloor',
    trade: 'framing',
    driverUnit: SQ,
    description: 'Joists, glued and nailed 3/4 T&G subfloor. Per sq ft of floor.',
    marketRangeCents: [800, 1600],
    notes: 'Checked against $8–16/sq ft.',
    components: [
      { code: 'FRM-2X10-12', qty: 0.0625, wasteBp: 500 },
      { code: 'SHT-SUBFLR', qty: 0.0313, wasteBp: 800 },
      { code: 'FRM-ADH', qty: 0.01 },
      { code: 'FRM-NAILS', qty: 0.002 },
      { code: 'LAB-CARP', qty: 0.055, rounding: 'exact' },
    ],
  },
  {
    name: 'Wall sheathing, OSB',
    trade: 'framing',
    driverUnit: SQ,
    description: '7/16 OSB on existing framing. Per sq ft of wall.',
    marketRangeCents: [200, 400],
    notes: 'Checked against $2–4/sq ft.',
    components: [
      { code: 'SHT-OSB', qty: 0.0313, wasteBp: 800 },
      { code: 'FRM-NAILS', qty: 0.001 },
      { code: 'LAB-CARP', qty: 0.018, rounding: 'exact' },
    ],
  },
  {
    name: 'House wrap, taped',
    trade: 'framing',
    driverUnit: SQ,
    description: 'WRB on sheathing, seams taped. Per sq ft of wall.',
    marketRangeCents: [50, 150],
    notes: 'Checked against $0.50–1.50/sq ft.',
    components: [
      { code: 'SID-WRAP', qty: 0.0008 },
      { code: 'SID-TAPE', qty: 0.0005 },
      { code: 'LAB-SIDING', qty: 0.005, rounding: 'exact' },
    ],
  },
  {
    name: 'Batt insulation, R-13 walls',
    trade: 'framing',
    driverUnit: SQ,
    description: '2x4 wall cavities. Per sq ft of wall.',
    marketRangeCents: [85, 200],
    notes: 'Checked against $0.85–2.00/sq ft installed batts.',
    components: [
      { code: 'INS-R13', qty: 0.025, wasteBp: 500, note: '~40 sq ft per bag' },
      { code: 'LAB-CARP', qty: 0.008, rounding: 'exact' },
    ],
  },
  {
    name: 'Batt insulation, R-19 walls',
    trade: 'framing',
    driverUnit: SQ,
    description: '2x6 wall cavities. Per sq ft of wall.',
    marketRangeCents: [100, 250],
    notes: 'Checked against $1–2.50/sq ft.',
    components: [
      { code: 'INS-R19', qty: 0.0208, wasteBp: 500, note: '~48 sq ft per bag' },
      { code: 'LAB-CARP', qty: 0.009, rounding: 'exact' },
    ],
  },
  {
    name: 'Blown attic insulation, R-38',
    trade: 'framing',
    driverUnit: SQ,
    description: 'Blown fiberglass over ceiling. Per sq ft of attic floor.',
    marketRangeCents: [100, 250],
    notes: 'Checked against $1–2.50/sq ft.',
    components: [
      { code: 'INS-BLOWN', qty: 0.025, note: '~40 sq ft per bag' },
      { code: 'LAB-CARP', qty: 0.006, rounding: 'exact' },
    ],
  },
  {
    name: 'Vapor retarder, 6 mil poly',
    trade: 'framing',
    driverUnit: SQ,
    description: 'Stapled and taped over insulation. Per sq ft.',
    marketRangeCents: [30, 100],
    notes: 'Checked against $0.30–1.00/sq ft.',
    components: [
      { code: 'INS-POLY', qty: 0.001, wasteBp: 1000, note: 'Roll covers 1,000 sq ft' },
      { code: 'LAB-CARP', qty: 0.004, rounding: 'exact' },
    ],
  },
  {
    name: 'Drywall, walls — hang & finish (level 4)',
    trade: 'framing',
    driverUnit: SQ,
    description: '1/2 in board, tape, three coats, sanded ready for paint. Per sq ft of board.',
    marketRangeCents: [150, 350],
    notes:
      'Checked against $1.50–3.50/sq ft installed (Iowa skews low, ~$1.50–2.35). At $105/hr this lands near the top.',
    components: [
      { code: 'DW-12', qty: 0.0313, wasteBp: 1200, note: '32 sq ft per sheet' },
      { code: 'DW-MUD', qty: 0.0025, note: '~400 sq ft per bucket' },
      { code: 'DW-TAPE', qty: 0.0025 },
      { code: 'DW-SCREW', qty: 0.0007 },
      { code: 'DW-BEAD', qty: 0.004 },
      { code: 'LAB-DRYWALL', qty: 0.019, rounding: 'exact' },
    ],
  },
  {
    name: 'Drywall, ceilings — hang & finish (5/8)',
    trade: 'framing',
    driverUnit: SQ,
    description: '5/8 type X board on ceilings, level 4 finish. Per sq ft of board.',
    marketRangeCents: [180, 400],
    notes: 'Checked against $1.80–4.00/sq ft (ceilings run higher).',
    components: [
      { code: 'DW-58', qty: 0.0313, wasteBp: 1200 },
      { code: 'DW-MUD', qty: 0.0025 },
      { code: 'DW-TAPE', qty: 0.0025 },
      { code: 'DW-SCREW', qty: 0.0008 },
      { code: 'LAB-DRYWALL', qty: 0.023, rounding: 'exact' },
    ],
  },
  {
    name: 'Drywall, moisture resistant (baths)',
    trade: 'framing',
    driverUnit: SQ,
    description: 'MR board, level 4 finish. Per sq ft of board.',
    marketRangeCents: [180, 400],
    notes: 'Checked against $1.80–4.00/sq ft.',
    components: [
      { code: 'DW-MR', qty: 0.0313, wasteBp: 1200 },
      { code: 'DW-MUD', qty: 0.0025 },
      { code: 'DW-TAPE', qty: 0.0025 },
      { code: 'DW-SCREW', qty: 0.0007 },
      { code: 'LAB-DRYWALL', qty: 0.021, rounding: 'exact' },
    ],
  },

  // ── Interior remodel ─────────────────────────────────────────────────────
  {
    name: 'Interior demo',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Remove finishes to studs/subfloor, haul off. Per sq ft of floor.',
    marketRangeCents: [200, 600],
    notes: 'Checked against $2–6/sq ft.',
    components: [
      { code: 'LAB-DEMO', qty: 0.02, rounding: 'exact' },
      { code: 'OTH-DUMP', qty: 0.0004 },
      { code: 'LAB-CLEAN', qty: 0.004, rounding: 'exact' },
    ],
  },
  {
    name: 'Paint walls — prime + 2 coats',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Mask, prime, two finish coats. Per sq ft of wall.',
    marketRangeCents: [100, 350],
    notes: 'Checked against $1–3.50/sq ft of wall area.',
    components: [
      { code: 'PNT-PRIMER', qty: 0.0029 },
      { code: 'PNT-WALL', qty: 0.0057 },
      { code: 'PNT-SUND', qty: 0.0025 },
      { code: 'LAB-PAINT', qty: 0.012, rounding: 'exact' },
    ],
  },
  {
    name: 'Paint ceiling — 2 coats',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Two coats flat on drywall ceiling. Per sq ft.',
    marketRangeCents: [100, 300],
    notes: 'Checked against $1–3/sq ft.',
    components: [
      { code: 'PNT-WALL', qty: 0.0057 },
      { code: 'PNT-SUND', qty: 0.0015 },
      { code: 'LAB-PAINT', qty: 0.011, rounding: 'exact' },
    ],
  },
  {
    name: 'Paint trim',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Caulk, fill and two coats enamel. Per lin ft.',
    marketRangeCents: [150, 500],
    notes: 'Checked against $1.50–5/lin ft.',
    components: [
      { code: 'PNT-TRIM', qty: 0.004 },
      { code: 'GEN-CAULK', qty: 0.01 },
      { code: 'LAB-PAINT', qty: 0.025, rounding: 'exact' },
    ],
  },
  {
    name: 'LVP flooring, installed',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Floating LVP over underlayment. Per sq ft of floor.',
    marketRangeCents: [475, 1250],
    notes: 'Checked against $4.75–12.50/sq ft (Iowa mid grade ~$7–12.50).',
    components: [
      { code: 'FLR-LVP', qty: 1, wasteBp: 1000 },
      { code: 'FLR-UNDER', qty: 0.01, wasteBp: 500 },
      { code: 'LAB-FLOOR', qty: 0.025, rounding: 'exact' },
    ],
  },
  {
    name: 'Tile floor, installed',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Porcelain on prepared substrate, thinset, grout. Per sq ft.',
    marketRangeCents: [1200, 2500],
    notes: 'Checked against $12–25/sq ft installed tile.',
    components: [
      { code: 'FLR-TILE', qty: 1, wasteBp: 1200 },
      { code: 'FLR-THINSET', qty: 0.0125 },
      { code: 'FLR-GROUT', qty: 0.01 },
      { code: 'LAB-TILE', qty: 0.09, rounding: 'exact' },
    ],
  },
  {
    name: 'Cement backer board',
    trade: 'interior',
    driverUnit: SQ,
    description: 'Tile backer, screwed and taped. Per sq ft.',
    marketRangeCents: [250, 600],
    notes: 'Checked against $2.50–6/sq ft.',
    components: [
      { code: 'FLR-BACKER', qty: 0.0667, wasteBp: 1000, note: '15 sq ft per board' },
      { code: 'DW-SCREW', qty: 0.002 },
      { code: 'LAB-TILE', qty: 0.025, rounding: 'exact' },
    ],
  },
  {
    name: 'Baseboard, installed',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Primed MDF base, coped and nailed. Per lin ft.',
    marketRangeCents: [400, 1000],
    notes: 'Checked against $4–10/lin ft.',
    components: [
      { code: 'TRM-BASE', qty: 1, wasteBp: 1000 },
      { code: 'LAB-CARP', qty: 0.045, rounding: 'exact' },
    ],
  },
  {
    name: 'Door casing, installed',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Primed casing. Per lin ft (~17 ft per door side).',
    marketRangeCents: [400, 1000],
    notes: 'Checked against $4–10/lin ft.',
    components: [
      { code: 'TRM-CASE', qty: 1, wasteBp: 1000 },
      { code: 'LAB-CARP', qty: 0.05, rounding: 'exact' },
    ],
  },
  {
    name: 'Base cabinets, stock, installed',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Set, level, fasten. Per lin ft of run.',
    marketRangeCents: [25000, 50000],
    notes: 'Checked against $250–500/lin ft stock base cabinets installed.',
    components: [
      { code: 'CAB-BASE', qty: 1 },
      { code: 'LAB-CARP', qty: 0.75, rounding: 'exact' },
    ],
  },
  {
    name: 'Wall cabinets, stock, installed',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Hang, level, fasten. Per lin ft of run.',
    marketRangeCents: [18000, 40000],
    notes: 'Checked against $180–400/lin ft.',
    components: [
      { code: 'CAB-WALL', qty: 1 },
      { code: 'LAB-CARP', qty: 0.6, rounding: 'exact' },
    ],
  },
  {
    name: 'Laminate countertop, installed',
    trade: 'interior',
    driverUnit: 'lin_ft',
    description: 'Post-form laminate, cut and set. Per lin ft.',
    marketRangeCents: [4000, 12000],
    notes: 'Checked against $40–120/lin ft.',
    components: [
      { code: 'CTR-LAM', qty: 1, wasteBp: 500 },
      { code: 'LAB-CARP', qty: 0.35, rounding: 'exact' },
    ],
  },
]

export const STARTER_PHASE_TEMPLATES: StarterPhaseTemplate[] = [
  {
    name: 'Siding & exterior trim',
    trades: ['exterior'],
    phases: [
      {
        name: 'Protect & prep',
        shots: ['Each elevation before work', 'Existing damage close-ups'],
      },
      { name: 'Tear-off', shots: ['Bare sheathing, each elevation', 'Rot or damage found'] },
      { name: 'Sheathing repair' },
      {
        name: 'House wrap & flashing',
        shots: ['Wrap laps and taped seams', 'Window head flashing'],
      },
      { name: 'Siding install', shots: ['Each elevation in progress'] },
      { name: 'Soffit, fascia & trim' },
      { name: 'Gutters' },
      {
        name: 'Cleanup & walkthrough',
        shots: ['Each elevation finished', 'Yard after magnet sweep'],
      },
    ],
  },
  {
    name: 'Window replacement',
    trades: ['windows_doors'],
    phases: [
      { name: 'Protect & prep', shots: ['Each window before, inside and out'] },
      { name: 'Remove old units', shots: ['Rough opening condition'] },
      { name: 'Set, flash & insulate', shots: ['Sill and head flashing', 'Foam at jambs'] },
      { name: 'Exterior trim & seal' },
      { name: 'Interior trim-out' },
      { name: 'Cleanup & walkthrough', shots: ['Each window finished, inside and out'] },
    ],
  },
  {
    name: 'Door replacement',
    trades: ['windows_doors'],
    phases: [
      { name: 'Protect & prep', shots: ['Door before, inside and out'] },
      { name: 'Remove old door', shots: ['Sill and rough opening'] },
      { name: 'Set, flash & insulate', shots: ['Sill pan / flashing'] },
      { name: 'Hardware & adjust' },
      { name: 'Trim & seal' },
      { name: 'Cleanup & walkthrough', shots: ['Door finished, inside and out'] },
    ],
  },
  {
    name: 'Framing to finish (addition / room / basement)',
    trades: ['framing'],
    phases: [
      { name: 'Demo & prep', shots: ['Space before work'] },
      { name: 'Framing', shots: ['Framing complete, each wall', 'Headers and blocking'] },
      { name: 'Rough-ins (by others)', shots: ['Rough plumbing/electrical/HVAC before cover'] },
      { name: 'Rough inspection', shots: ['Inspection card / sign-off'] },
      { name: 'Sheathing, windows & WRB' },
      { name: 'Insulation & vapor retarder', shots: ['Every bay insulated before drywall'] },
      { name: 'Insulation inspection' },
      { name: 'Drywall hang' },
      { name: 'Drywall finish' },
      { name: 'Prime & paint' },
      { name: 'Doors & trim' },
      { name: 'Flooring' },
      { name: 'Punch list & cleanup', shots: ['Each room finished'] },
    ],
  },
  {
    name: 'Kitchen remodel',
    trades: ['interior'],
    phases: [
      { name: 'Protect & demo', shots: ['Kitchen before', 'Walls and floor after demo'] },
      { name: 'Framing & repairs' },
      { name: 'Rough-ins (by others)', shots: ['Rough-ins before cover'] },
      { name: 'Insulation & drywall' },
      { name: 'Prime & paint' },
      { name: 'Cabinets', shots: ['Cabinets set and level'] },
      { name: 'Countertops' },
      { name: 'Backsplash & tile' },
      { name: 'Flooring' },
      { name: 'Trim & fixtures' },
      { name: 'Punch list & cleanup', shots: ['Kitchen finished'] },
    ],
  },
  {
    name: 'Bathroom remodel',
    trades: ['interior'],
    phases: [
      { name: 'Protect & demo', shots: ['Bath before', 'Subfloor and studs after demo'] },
      { name: 'Framing & blocking', shots: ['Blocking for grab bars / vanity'] },
      { name: 'Rough-ins (by others)', shots: ['Rough plumbing before cover'] },
      { name: 'Backer & waterproofing', shots: ['Waterproofing complete, flood test'] },
      { name: 'Tile' },
      { name: 'Drywall & paint' },
      { name: 'Vanity, fixtures & accessories' },
      { name: 'Trim & caulk' },
      { name: 'Punch list & cleanup', shots: ['Bath finished'] },
    ],
  },
]

/** Everything the chosen trades need, deduplicated. Items any chosen assembly uses are included. */
export function starterFor(trades: TradeKey[]): {
  items: StarterItem[]
  assemblies: StarterAssembly[]
  phaseTemplates: StarterPhaseTemplate[]
} {
  const chosen = new Set(trades)
  const assemblies = STARTER_ASSEMBLIES.filter((a) => chosen.has(a.trade))
  const needed = new Set(assemblies.flatMap((a) => a.components.map((c) => c.code)))
  const items = STARTER_ITEMS.filter(
    (i) => needed.has(i.code) || i.trades.some((t) => chosen.has(t)),
  )
  const phaseTemplates = STARTER_PHASE_TEMPLATES.filter((p) => p.trades.some((t) => chosen.has(t)))
  return { items, assemblies, phaseTemplates }
}
