import { useCallback, useEffect, useState } from 'react'
import type { Tables } from '@/types/db'
import { authHeaders } from '@/lib/supabase-browser'

/**
 * Online payments setup (C14): Stripe Connect onboarding status, and the card
 * surcharge setting — off by default, enabled only deliberately, with the legal
 * caveat stated where the switch is.
 */

const STATUS_TEXT: Record<string, { label: string; text: string }> = {
  not_started: {
    label: 'Not started',
    text: 'Connect a Stripe account so clients can pay invoices online.',
  },
  pending: {
    label: 'Pending',
    text: 'Stripe needs more information before you can take payments. Continue setup.',
  },
  active: {
    label: 'Active',
    text: 'Clients can pay invoices by card or bank transfer. Money goes to your own Stripe account.',
  },
  restricted: {
    label: 'Restricted',
    text: 'Stripe has restricted this account. Open setup to see what it needs.',
  },
}

export default function PaymentSettings({ isOwner }: { isOwner: boolean }) {
  const [account, setAccount] = useState<Tables<'company_payment_account'> | null>(null)
  const [configured, setConfigured] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [pct, setPct] = useState('0')
  const [ack, setAck] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch('/api/company/payments', { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(body.error ?? 'Could not load payment settings.')
      return
    }
    setAccount(body.account)
    setConfigured(body.stripeConfigured)
    setEnabled(body.account.card_surcharge_enabled)
    setPct(String(body.account.card_surcharge_bp / 100))
    if (body.refreshError) setError(`Could not refresh status from Stripe: ${body.refreshError}`)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function connect() {
    setBusy(true)
    setError(null)
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch('/api/company/payments', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'connect' }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(body.error ?? 'Could not start Stripe setup.')
      setBusy(false)
      return
    }
    window.location.href = body.url
  }

  async function saveSurcharge() {
    setBusy(true)
    setError(null)
    setSaved(null)
    const bp = Math.round(Number(pct) * 100)
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch('/api/company/payments', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        card_surcharge_enabled: enabled,
        card_surcharge_bp: Number.isFinite(bp) ? bp : 0,
        acknowledged: ack,
      }),
    })
    const body = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) setError(body.error ?? 'Not saved.')
    else {
      setAccount(body.account)
      setSaved('Saved.')
    }
  }

  if (!account) return <p className="settings-loading">{error ?? 'Loading payments…'}</p>
  const s = STATUS_TEXT[account.status] ?? STATUS_TEXT.not_started!

  return (
    <div className="settings-section" id="payments">
      <h2 className="settings-section-title">Online payments</h2>
      <p>
        Status:{' '}
        <span
          className={`est-status est-status--${account.status === 'active' ? 'paid' : account.status === 'restricted' ? 'declined' : 'issued'}`}
        >
          {s.label}
        </span>
      </p>
      <p className="field-hint">{s.text}</p>
      {account.disabled_reason && (
        <p className="field-hint">Stripe says: {account.disabled_reason}</p>
      )}
      {!configured && (
        <p className="auth-error">
          Stripe is not configured on this server yet (no secret key), so setup cannot start.
        </p>
      )}
      {isOwner ? (
        account.status !== 'active' && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !configured}
            onClick={connect}
          >
            {account.stripe_account_id ? 'Continue Stripe setup' : 'Connect Stripe'}
          </button>
        )
      ) : (
        <p className="field-hint">Only the owner can connect the company’s payout account.</p>
      )}

      <div className="inv-form" style={{ marginTop: '1rem' }}>
        <strong>Card surcharge</strong>
        <p className="field-hint">
          Bank (ACH) payments cost 0.8% capped at $5; cards cost about 2.9% + 30¢ — over $500 on an
          $18,000 job. You can pass the card cost to clients who choose a card.{' '}
          <strong>
            Surcharging is restricted or prohibited in some states and is governed by card-network
            rules (registration, disclosure, a 3% cap, no surcharge on debit cards).
          </strong>{' '}
          Check what applies to you and your clients before turning it on; this app does not decide
          that for you.
        </p>
        <label className="sign-check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{' '}
          Offer a card surcharge
        </label>
        {enabled && (
          <>
            <label className="field-label" htmlFor="surcharge-pct">
              Surcharge percent (max 3)
            </label>
            <input
              id="surcharge-pct"
              className="field-input inv-pct"
              inputMode="decimal"
              value={pct}
              onChange={(e) => setPct(e.target.value)}
            />
            <label className="sign-check">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I
              have checked that card surcharging is allowed for my business and my clients’
              locations.
            </label>
          </>
        )}
        <button type="button" className="btn-secondary" disabled={busy} onClick={saveSurcharge}>
          Save surcharge setting
        </button>
        {account.card_surcharge_enabled && (
          <p className="field-hint">
            Currently on: {account.card_surcharge_bp / 100}% (enabled{' '}
            {account.surcharge_acknowledged_at
              ? new Date(account.surcharge_acknowledged_at).toLocaleDateString()
              : ''}
            ).
          </p>
        )}
        {saved && <p className="co-message">{saved}</p>}
      </div>
      {error && <p className="auth-error">{error}</p>}
    </div>
  )
}
