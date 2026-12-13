/**
 * Load the starter pricebook into one company from the command line — the same code
 * path the first-run setup uses (lib/starter-server.ts). Idempotent; never overwrites.
 *
 *   npx tsx scripts/install-starter.ts <company-uuid> exterior,windows_doors,framing,interior
 */
import { createClient } from '@supabase/supabase-js'
import type { Database } from '../types/supabase'
import { installStarter } from '../lib/starter-server'
import { TRADES, type TradeKey } from '../lib/starter-pricebook'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const [companyId, list] = process.argv.slice(2)
const valid = new Set(TRADES.map((t) => t.key))
const trades = (list ?? '').split(',').filter((t): t is TradeKey => valid.has(t as TradeKey))

if (!url || !key || !companyId || trades.length === 0) {
  console.error('Usage: npx tsx scripts/install-starter.ts <company-uuid> <trade,trade,...>')
  console.error(`Trades: ${[...valid].join(', ')}`)
  process.exit(1)
}

const db = createClient<Database>(url, key, { auth: { persistSession: false } })
;(async () => {
  const { data: owner } = await db
    .from('app_user')
    .select('id')
    .eq('company_id', companyId)
    .eq('role', 'owner')
    .limit(1)
    .maybeSingle()
  const result = await installStarter(db, { companyId, userId: owner?.id ?? null, trades })
  console.log(result)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
