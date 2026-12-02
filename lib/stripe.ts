import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Minimal Stripe client (C14) — REST over fetch, no SDK.
 *
 * Why no SDK: this app needs about six endpoints (accounts, account links,
 * checkout sessions, charges, refunds) plus webhook signature verification,
 * which is a documented HMAC. A dependency that size, on the money path, is
 * more surface than it buys. Server-only: it reads STRIPE_SECRET_KEY (Law 9).
 *
 * Connect model: STANDARD accounts with DIRECT charges. Every money call carries
 * a `Stripe-Account` header, so the charge, its fees, refunds and disputes live
 * on the contractor's own Stripe account and funds settle there — never in a
 * platform balance (see DECISIONS.md).
 */

const API = 'https://api.stripe.com/v1'

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message)
  }
}

export function stripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY)
}

/** application/x-www-form-urlencoded with Stripe's bracket notation for nesting. */
export function formEncode(params: Record<string, unknown>, prefix = ''): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    const name = prefix ? `${prefix}[${key}]` : key
    if (Array.isArray(value)) {
      value.forEach((v, i) => {
        if (v !== null && typeof v === 'object')
          parts.push(formEncode(v as Record<string, unknown>, `${name}[${i}]`))
        else parts.push(`${encodeURIComponent(`${name}[${i}]`)}=${encodeURIComponent(String(v))}`)
      })
    } else if (typeof value === 'object') {
      parts.push(formEncode(value as Record<string, unknown>, name))
    } else {
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)
    }
  }
  return parts.filter(Boolean).join('&')
}

export async function stripeRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  params: Record<string, unknown> = {},
  options: { account?: string | null; idempotencyKey?: string } = {},
): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key)
    throw new StripeError(
      'Stripe is not configured (STRIPE_SECRET_KEY is not set).',
      503,
      'not_configured',
    )

  const body = formEncode(params)
  const url = method === 'GET' && body ? `${API}${path}?${body}` : `${API}${path}`
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` }
  if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded'
  if (options.account) headers['Stripe-Account'] = options.account
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey

  const res = await fetch(url, {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  const json = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; code?: string }
  }
  if (!res.ok) {
    throw new StripeError(
      json.error?.message ?? `Stripe HTTP ${res.status}`,
      res.status,
      json.error?.code ?? null,
    )
  }
  return json as T
}

// ---------------------------------------------------------------------------
// Webhook signatures — verified against the RAW body (Law 9)
// ---------------------------------------------------------------------------

export const WEBHOOK_TOLERANCE_SECONDS = 300

/**
 * Verify a `Stripe-Signature` header: `t=<unix>,v1=<hex>[,v1=<hex>…]`, where
 * v1 = HMAC-SHA256(secret, `${t}.${rawBody}`). The body must be the exact bytes
 * Stripe sent — re-serialized JSON will not verify, which is the point.
 */
export function verifyStripeSignature(
  rawBody: string | Buffer,
  header: string | undefined | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds: number = WEBHOOK_TOLERANCE_SECONDS,
): { ok: true } | { ok: false; reason: string } {
  if (!header) return { ok: false, reason: 'missing signature header' }
  if (!secret) return { ok: false, reason: 'webhook secret not configured' }
  const fields = header.split(',').map((p) => p.trim().split('='))
  const t = Number(fields.find(([k]) => k === 't')?.[1])
  const sigs = fields.filter(([k]) => k === 'v1').map(([, v]) => v ?? '')
  if (!Number.isFinite(t) || sigs.length === 0)
    return { ok: false, reason: 'malformed signature header' }
  if (Math.abs(nowSeconds - t) > toleranceSeconds)
    return { ok: false, reason: 'timestamp outside tolerance' }

  const payload = `${t}.${typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')}`
  const expected = Buffer.from(createHmac('sha256', secret).update(payload).digest('hex'), 'utf8')
  const match = sigs.some((s) => {
    const got = Buffer.from(s, 'utf8')
    return got.length === expected.length && timingSafeEqual(got, expected)
  })
  return match ? { ok: true } : { ok: false, reason: 'signature mismatch' }
}

/** Build a valid header for a payload — for tests and local replay only. */
export function signStripePayload(
  rawBody: string,
  secret: string,
  t: number = Math.floor(Date.now() / 1000),
): string {
  const sig = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  return `t=${t},v1=${sig}`
}

// ---------------------------------------------------------------------------
// Fees shown to the payer (display only — stored fees come from Stripe)
// ---------------------------------------------------------------------------

/** Stripe's standard US pricing, used only to tell a client what each option costs. */
export const STANDARD_FEES = {
  card: { percentBp: 290, fixedCents: 30, label: '2.9% + 30¢' },
  ach: { percentBp: 80, capCents: 500, label: '0.8%, capped at $5' },
} as const

export function estimatedCardFeeCents(amountCents: number): number {
  return (
    Math.round((amountCents * STANDARD_FEES.card.percentBp) / 10_000) +
    STANDARD_FEES.card.fixedCents
  )
}

export function estimatedAchFeeCents(amountCents: number): number {
  return Math.min(
    Math.round((amountCents * STANDARD_FEES.ach.percentBp) / 10_000),
    STANDARD_FEES.ach.capCents,
  )
}

/** A card surcharge, when the contractor has enabled one (capped at 3% by the database). */
export function surchargeCents(amountCents: number, surchargeBp: number): number {
  if (surchargeBp <= 0) return 0
  return Math.round((amountCents * surchargeBp) / 10_000)
}
