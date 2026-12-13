import { useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Wizard, { Choice } from '@/components/Wizard'
import { authHeaders, currentAuth } from '@/lib/supabase-browser'
import { TRADES, starterFor, type TradeKey } from '@/lib/starter-pricebook'

/**
 * First-run setup: who you are → where you are → how you bill → which trades you do.
 * The last step writes the company profile and loads the starter pricebook, assemblies
 * and phase templates for the chosen trades. Safe to run again: the installer never
 * overwrites an item, assembly or template that already exists.
 */

type Profile = {
  name: string
  phone: string | null
  email: string | null
  address_line1: string | null
  city: string | null
  state: string | null
  zip: string | null
  default_tax_bp: number
  payment_terms_days: number
  deposit_pct: number | null
}

type Installed = { items: number; assemblies: number; phaseTemplates: number; shots: number }

export default function SetupWizard() {
  const router = useRouter()
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [addr, setAddr] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState('IA')
  const [zip, setZip] = useState('')
  const [taxPct, setTaxPct] = useState('0')
  const [terms, setTerms] = useState('14')
  const [deposit, setDeposit] = useState('')
  const [trades, setTrades] = useState<TradeKey[]>([])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedProfile, setSavedProfile] = useState(false)
  const [done, setDone] = useState<Installed | null>(null)

  useEffect(() => {
    void (async () => {
      const auth = await currentAuth()
      if (!auth) {
        void router.replace('/auth/login?next=/setup')
        return
      }
      if (auth.role === 'crew') {
        void router.replace('/')
        return
      }
      const h = await authHeaders()
      const r = h ? await fetch('/api/company/profile', { headers: h }) : null
      if (!r?.ok) {
        setLoadError('Could not load your company. Check your signal and try again.')
        return
      }
      const p: Profile = await r.json()
      setName(p.name ?? '')
      setPhone(p.phone ?? '')
      setEmail(p.email ?? '')
      setAddr(p.address_line1 ?? '')
      setCity(p.city ?? '')
      setState(p.state || 'IA')
      setZip(p.zip ?? '')
      setTaxPct(String((p.default_tax_bp ?? 0) / 100))
      setTerms(String(p.payment_terms_days ?? 14))
      setDeposit(p.deposit_pct == null ? '' : String(p.deposit_pct))
      setLoaded(true)
    })()
  }, [router])

  const tax = Number(taxPct)
  const termDays = Number(terms)
  const depositNum = deposit.trim() === '' ? null : Number(deposit)
  const preview = starterFor(trades)

  function toggle(t: TradeKey) {
    setTrades((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]))
  }

  async function finish() {
    setBusy(true)
    setError(null)
    try {
      const h = await authHeaders()
      if (!h) throw new Error('Your session expired. Sign in again.')
      if (!savedProfile) {
        const r = await fetch('/api/company/profile', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({
            name: name.trim(),
            phone: phone.trim() || null,
            email: email.trim() || null,
            address_line1: addr.trim() || null,
            city: city.trim() || null,
            state: state.trim() || null,
            zip: zip.trim() || null,
            default_tax_bp: Math.round(tax * 100),
            payment_terms_days: Math.round(termDays),
            deposit_pct: depositNum,
          }),
        })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(b.error ?? `Could not save your company (${r.status}).`)
        setSavedProfile(true)
      }
      let installed: Installed = { items: 0, assemblies: 0, phaseTemplates: 0, shots: 0 }
      if (trades.length > 0) {
        const r = await fetch('/api/starter', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ trades }),
        })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(b.error ?? `Could not load the pricebook (${r.status}).`)
        installed = b
      }
      setDone(installed)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    const nothingNew = trades.length > 0 && done.items + done.assemblies + done.phaseTemplates === 0
    return (
      <main className="wiz-shell">
        <Head>
          <title>Set up — PaperTrail</title>
        </Head>
        <p className="wiz-kicker">Set up</p>
        <h1 className="wiz-title">You’re set up</h1>
        <p className="wiz-hint">
          {trades.length === 0
            ? 'Company details saved.'
            : nothingNew
              ? 'Company details saved. Your pricebook already had everything for those trades — nothing was overwritten.'
              : `Company details saved. Added ${done.items} pricebook items, ${done.assemblies} assemblies and ${done.phaseTemplates} phase lists. Existing items were left as they were.`}
        </p>
        <div className="wiz-done" style={{ marginTop: '1.25rem' }}>
          <Link href="/jobs/new" className="wiz-btn wiz-btn--next wiz-link">
            Start a job
          </Link>
          <Link href="/catalog" className="wiz-btn wiz-btn--back wiz-link">
            Check the prices
          </Link>
        </div>
      </main>
    )
  }

  return (
    <>
      <Head>
        <title>Set up — PaperTrail</title>
      </Head>
      {loadError ? (
        <main className="wiz-shell">
          <p className="wiz-error">{loadError}</p>
        </main>
      ) : !loaded ? (
        <main className="wiz-shell">
          <p className="wiz-hint">Loading…</p>
        </main>
      ) : (
        <Wizard
          title="Set up"
          finishLabel={trades.length ? 'Save and load pricebook' : 'Save'}
          busy={busy}
          error={error}
          onFinish={() => void finish()}
          onCancel={() => void router.push('/')}
          steps={[
            {
              title: 'Your company',
              hint: 'This goes on the top of every estimate and invoice.',
              blocker: name.trim().length < 2 ? 'Enter your company name.' : null,
              content: (
                <>
                  <label className="field-label" htmlFor="su-name">
                    Company name
                  </label>
                  <input
                    id="su-name"
                    className="field-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="organization"
                  />
                  <label className="field-label" htmlFor="su-phone">
                    Phone
                  </label>
                  <input
                    id="su-phone"
                    className="field-input"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    autoComplete="tel"
                  />
                  <label className="field-label" htmlFor="su-email">
                    Email clients reply to
                  </label>
                  <input
                    id="su-email"
                    className="field-input"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                  />
                </>
              ),
            },
            {
              title: 'Where are you?',
              hint: 'Your business address, for the letterhead.',
              content: (
                <>
                  <label className="field-label" htmlFor="su-addr">
                    Street
                  </label>
                  <input
                    id="su-addr"
                    className="field-input"
                    value={addr}
                    onChange={(e) => setAddr(e.target.value)}
                    autoComplete="address-line1"
                  />
                  <label className="field-label" htmlFor="su-city">
                    City
                  </label>
                  <input
                    id="su-city"
                    className="field-input"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    autoComplete="address-level2"
                  />
                  <div style={{ display: 'flex', gap: '0.75rem' }}>
                    <div style={{ flex: 1 }}>
                      <label className="field-label" htmlFor="su-state">
                        State
                      </label>
                      <input
                        id="su-state"
                        className="field-input"
                        value={state}
                        onChange={(e) => setState(e.target.value.toUpperCase().slice(0, 2))}
                        autoComplete="address-level1"
                      />
                    </div>
                    <div style={{ flex: 2 }}>
                      <label className="field-label" htmlFor="su-zip">
                        ZIP
                      </label>
                      <input
                        id="su-zip"
                        className="field-input"
                        inputMode="numeric"
                        value={zip}
                        onChange={(e) => setZip(e.target.value)}
                        autoComplete="postal-code"
                      />
                    </div>
                  </div>
                </>
              ),
            },
            {
              title: 'How you bill',
              hint: 'Defaults for new estimates and invoices. You can change any of them per job.',
              blocker:
                !Number.isFinite(tax) || tax < 0 || tax > 20
                  ? 'Tax must be between 0 and 20%.'
                  : !Number.isInteger(termDays) || termDays < 0 || termDays > 120
                    ? 'Payment terms must be a whole number of days.'
                    : depositNum !== null &&
                        (!Number.isFinite(depositNum) || depositNum < 0 || depositNum > 100)
                      ? 'Deposit must be between 0 and 100%.'
                      : null,
              content: (
                <>
                  <label className="field-label" htmlFor="su-tax">
                    Sales tax charged to clients (%)
                  </label>
                  <input
                    id="su-tax"
                    className="field-input"
                    inputMode="decimal"
                    value={taxPct}
                    onChange={(e) => setTaxPct(e.target.value)}
                  />
                  <p className="wiz-hint">
                    In Iowa most contractors pay tax on materials when they buy them and charge
                    clients none — leave 0 unless your accountant says otherwise.
                  </p>
                  <label className="field-label" htmlFor="su-terms">
                    Invoices due after (days)
                  </label>
                  <input
                    id="su-terms"
                    className="field-input"
                    inputMode="numeric"
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                  />
                  <label className="field-label" htmlFor="su-deposit">
                    Deposit to start a job (%, optional)
                  </label>
                  <input
                    id="su-deposit"
                    className="field-input"
                    inputMode="decimal"
                    value={deposit}
                    onChange={(e) => setDeposit(e.target.value)}
                    placeholder="e.g. 30"
                  />
                </>
              ),
            },
            {
              title: 'What work do you do?',
              hint: 'Loads pricebook items, measured recipes and phase lists for each trade, priced for eastern Iowa at $105/hr labor. Skip any you don’t do; you can run this again later.',
              content: (
                <>
                  {TRADES.map((t) => (
                    <Choice
                      key={t.key}
                      selected={trades.includes(t.key)}
                      onSelect={() => toggle(t.key)}
                      title={t.label}
                      detail={t.hint}
                    />
                  ))}
                  {trades.length > 0 ? (
                    <p className="wiz-hint">
                      Up to {preview.items.length} items, {preview.assemblies.length} assemblies and{' '}
                      {preview.phaseTemplates.length} phase lists. Anything you already have is kept
                      as it is.
                    </p>
                  ) : null}
                </>
              ),
            },
            {
              title: 'Check and save',
              content: (
                <dl className="wiz-summary">
                  <dt>Company</dt>
                  <dd>{name.trim()}</dd>
                  <dt>Contact</dt>
                  <dd>{[phone.trim(), email.trim()].filter(Boolean).join(' · ') || '—'}</dd>
                  <dt>Address</dt>
                  <dd>
                    {[addr.trim(), city.trim(), [state, zip.trim()].filter(Boolean).join(' ')]
                      .filter(Boolean)
                      .join(', ') || '—'}
                  </dd>
                  <dt>Billing</dt>
                  <dd>
                    {tax}% tax · due in {termDays} days
                    {depositNum !== null ? ` · ${depositNum}% deposit` : ''}
                  </dd>
                  <dt>Trades</dt>
                  <dd>
                    {trades.length
                      ? TRADES.filter((t) => trades.includes(t.key))
                          .map((t) => t.label)
                          .join(', ')
                      : 'None — pricebook unchanged'}
                  </dd>
                </dl>
              ),
            },
          ]}
        />
      )}
    </>
  )
}
