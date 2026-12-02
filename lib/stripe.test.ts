/**
 * C14 unit tests — webhook signature verification against the raw body, Stripe
 * form encoding, payer-facing fee display, and Connect status mapping. The
 * ledger itself is exercised live in lib/payment-db.test.ts.
 */

import { describe, expect, it } from 'vitest'
import {
  estimatedAchFeeCents,
  estimatedCardFeeCents,
  formEncode,
  signStripePayload,
  surchargeCents,
  verifyStripeSignature,
} from './stripe'
import { accountStatusFrom } from './payment-server'

const SECRET = 'whsec_test_secret_for_unit_tests'
const BODY = '{"id":"evt_1","type":"payment_intent.succeeded","data":{"object":{"id":"pi_1"}}}'

describe('webhook signature verification', () => {
  const now = 1_800_000_000

  it('accepts a correctly signed raw body', () => {
    const header = signStripePayload(BODY, SECRET, now)
    expect(verifyStripeSignature(BODY, header, SECRET, now)).toEqual({ ok: true })
    expect(verifyStripeSignature(Buffer.from(BODY), header, SECRET, now)).toEqual({ ok: true })
  })

  it('accepts when any one of several v1 signatures matches (secret rotation)', () => {
    const good = signStripePayload(BODY, SECRET, now).split(',')[1]
    expect(
      verifyStripeSignature(BODY, `t=${now},v1=${'0'.repeat(64)},${good}`, SECRET, now).ok,
    ).toBe(true)
  })

  it('rejects a body that was re-serialized — the RAW bytes are what is signed', () => {
    const header = signStripePayload(BODY, SECRET, now)
    const reserialized = JSON.stringify(JSON.parse(BODY), null, 2)
    expect(verifyStripeSignature(reserialized, header, SECRET, now)).toMatchObject({
      ok: false,
      reason: 'signature mismatch',
    })
  })

  it('rejects a tampered amount', () => {
    const header = signStripePayload(BODY, SECRET, now)
    expect(verifyStripeSignature(BODY.replace('pi_1', 'pi_2'), header, SECRET, now).ok).toBe(false)
  })

  it('rejects the wrong secret, a stale timestamp, and missing or malformed headers', () => {
    const header = signStripePayload(BODY, SECRET, now)
    expect(verifyStripeSignature(BODY, header, 'whsec_other', now).ok).toBe(false)
    expect(verifyStripeSignature(BODY, header, SECRET, now + 301)).toMatchObject({
      ok: false,
      reason: 'timestamp outside tolerance',
    })
    expect(verifyStripeSignature(BODY, null, SECRET, now).ok).toBe(false)
    expect(verifyStripeSignature(BODY, 'garbage', SECRET, now).ok).toBe(false)
    expect(verifyStripeSignature(BODY, header, '', now).ok).toBe(false)
  })
})

describe('form encoding', () => {
  it('encodes nested objects and arrays in Stripe bracket notation', () => {
    const encoded = formEncode({
      mode: 'payment',
      payment_method_types: ['us_bank_account'],
      line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 1999 } }],
      metadata: { invoice_id: 'a b&c' },
      skipped: undefined,
    })
    expect(encoded.split('&').map(decodeURIComponent)).toEqual([
      'mode=payment',
      'payment_method_types[0]=us_bank_account',
      'line_items[0][quantity]=1',
      'line_items[0][price_data][currency]=usd',
      'line_items[0][price_data][unit_amount]=1999',
      'metadata[invoice_id]=a b&c',
    ])
    expect(encoded).toContain('a%20b%26c')
  })
})

describe('fees shown to the payer', () => {
  it('shows why ACH matters on a large job', () => {
    expect(estimatedCardFeeCents(1_800_000)).toBe(52_230) // $522.30 on $18,000
    expect(estimatedAchFeeCents(1_800_000)).toBe(500) // capped at $5
    expect(estimatedAchFeeCents(20_000)).toBe(160)
  })

  it('computes a surcharge only when one is set', () => {
    expect(surchargeCents(100_000, 0)).toBe(0)
    expect(surchargeCents(100_000, 300)).toBe(3_000)
  })
})

describe('Connect account status', () => {
  const base = {
    charges_enabled: false,
    payouts_enabled: false,
    details_submitted: false,
    requirements: null,
  }
  it('maps Stripe flags to not-started / pending / active / restricted', () => {
    expect(accountStatusFrom(base)).toBe('pending')
    expect(
      accountStatusFrom({
        ...base,
        details_submitted: true,
        requirements: { disabled_reason: 'requirements.pending_verification' },
      }),
    ).toBe('pending')
    expect(
      accountStatusFrom({
        ...base,
        charges_enabled: true,
        payouts_enabled: true,
        details_submitted: true,
      }),
    ).toBe('active')
    expect(
      accountStatusFrom({
        ...base,
        details_submitted: true,
        requirements: { disabled_reason: 'rejected.fraud' },
      }),
    ).toBe('restricted')
    expect(
      accountStatusFrom({
        ...base,
        details_submitted: true,
        requirements: { past_due: ['external_account'] },
      }),
    ).toBe('restricted')
  })
})
