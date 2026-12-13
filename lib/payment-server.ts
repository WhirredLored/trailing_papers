import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '@/types/supabase'
import type { Tables } from '@/types/db'
import {
  DOCUMENTS_BUCKET,
  buildLetterhead,
  buildPartyBlocks,
  documentStoragePath,
  loadVerifiedDocumentBytes,
  sha256Hex,
} from '@/lib/document-server'
import { renderDocumentPdf, type DocumentModel } from '@/lib/pdf'
import { sendEmail } from '@/lib/email'
import { lookupShareLink } from '@/lib/signature-server'
import { StripeError, stripeConfigured, stripeRequest, surchargeCents } from '@/lib/stripe'

/**
 * Payments (C14) — server side.
 *
 * Money only ever reaches an invoice through two SQL functions:
 * apply_stripe_payment_event() (webhooks) and record_offline_payment(). Both
 * recompute the invoice from its payment rows under a row lock, so applying the
 * same thing twice — or an old event late — changes nothing (Law 5).
 */

type Db = SupabaseClient<Database>
export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

function rpcError(
  error: { message: string; code?: string } | null,
  fallback: string,
): { ok: false; status: number; error: string } {
  const code = error?.code
  const status =
    code === 'P0002' ? 404 : code === '23514' || code === '22000' || code === '42501' ? 409 : 500
  return { ok: false, status, error: error?.message ?? fallback }
}

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')
}

// ---------------------------------------------------------------------------
// Connect (Standard) — onboarding and status
// ---------------------------------------------------------------------------

interface StripeAccount {
  id: string
  charges_enabled: boolean
  payouts_enabled: boolean
  details_submitted: boolean
  requirements?: {
    disabled_reason?: string | null
    currently_due?: string[]
    past_due?: string[]
  } | null
}

export type AccountStatus = 'not_started' | 'pending' | 'active' | 'restricted'

/** not started / pending (onboarding) / active / restricted — from Stripe's own flags. */
export function accountStatusFrom(
  acct: Pick<
    StripeAccount,
    'charges_enabled' | 'payouts_enabled' | 'details_submitted' | 'requirements'
  >,
): AccountStatus {
  if (acct.charges_enabled && acct.payouts_enabled) return 'active'
  // Stripe still checking what was submitted is not a restriction — it is a
  // wait (seen in the sandbox right after onboarding).
  if (acct.requirements?.disabled_reason === 'requirements.pending_verification') return 'pending'
  if (acct.requirements?.disabled_reason && acct.details_submitted) return 'restricted'
  if (acct.details_submitted && (acct.requirements?.past_due?.length ?? 0) > 0) return 'restricted'
  return 'pending'
}

export async function getPaymentAccount(
  db: Db,
  companyId: string,
): Promise<Tables<'company_payment_account'>> {
  const { data } = await db
    .from('company_payment_account')
    .select('*')
    .eq('company_id', companyId)
    .maybeSingle()
  if (data) return data
  const { data: created, error } = await db
    .from('company_payment_account')
    .upsert({ company_id: companyId }, { onConflict: 'company_id' })
    .select()
    .single()
  if (error || !created)
    throw new Error(`Payment account row could not be created: ${error?.message}`)
  return created
}

async function saveAccountState(db: Db, companyId: string, acct: StripeAccount) {
  const { data } = await db
    .from('company_payment_account')
    .update({
      stripe_account_id: acct.id,
      status: accountStatusFrom(acct),
      charges_enabled: acct.charges_enabled,
      payouts_enabled: acct.payouts_enabled,
      details_submitted: acct.details_submitted,
      disabled_reason: acct.requirements?.disabled_reason ?? null,
      status_checked_at: new Date().toISOString(),
    })
    .eq('company_id', companyId)
    .select()
    .single()
  return data
}

/** Create (once) the contractor's Standard account and return a Stripe-hosted onboarding link. */
export async function startOnboarding(
  db: Db,
  params: { companyId: string; email: string | null },
): Promise<Outcome<{ url: string }>> {
  if (!stripeConfigured())
    return { ok: false, status: 503, error: 'Stripe is not configured on this server yet.' }
  try {
    const row = await getPaymentAccount(db, params.companyId)
    let accountId = row.stripe_account_id
    if (!accountId) {
      const acct = await stripeRequest<StripeAccount>(
        'POST',
        '/accounts',
        {
          type: 'standard',
          email: params.email ?? undefined,
          metadata: { company_id: params.companyId },
        },
        { idempotencyKey: `acct-create-${params.companyId}` },
      )
      accountId = acct.id
      await saveAccountState(db, params.companyId, acct)
    }
    const link = await stripeRequest<{ url: string }>('POST', '/account_links', {
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${appUrl()}/settings/company?stripe=refresh`,
      return_url: `${appUrl()}/settings/company?stripe=return`,
    })
    return { ok: true, url: link.url }
  } catch (err) {
    return {
      ok: false,
      status: err instanceof StripeError ? 502 : 500,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function refreshAccountStatus(
  db: Db,
  companyId: string,
): Promise<Outcome<{ account: Tables<'company_payment_account'> }>> {
  const row = await getPaymentAccount(db, companyId)
  if (!row.stripe_account_id || !stripeConfigured()) return { ok: true, account: row }
  try {
    const acct = await stripeRequest<StripeAccount>('GET', `/accounts/${row.stripe_account_id}`)
    const saved = await saveAccountState(db, companyId, acct)
    return { ok: true, account: saved ?? row }
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function updateSurcharge(
  db: Db,
  params: {
    companyId: string
    actorId: string
    enabled: boolean
    bp: number
    acknowledged: boolean
  },
): Promise<Outcome<{ account: Tables<'company_payment_account'> }>> {
  if (!Number.isInteger(params.bp) || params.bp < 0 || params.bp > 300) {
    return { ok: false, status: 400, error: 'Surcharge must be between 0% and 3%.' }
  }
  if (params.enabled && !params.acknowledged) {
    return {
      ok: false,
      status: 400,
      error: 'Confirm you have checked that surcharging is allowed where you and your clients are.',
    }
  }
  await getPaymentAccount(db, params.companyId)
  const { data, error } = await db
    .from('company_payment_account')
    .update({
      card_surcharge_enabled: params.enabled && params.bp > 0,
      card_surcharge_bp: params.enabled ? params.bp : 0,
      surcharge_acknowledged_at: params.enabled ? new Date().toISOString() : null,
      surcharge_acknowledged_by: params.enabled ? params.actorId : null,
    })
    .eq('company_id', params.companyId)
    .select()
    .single()
  if (error || !data) return rpcError(error, 'Setting not saved.')
  await db.from('audit_event').insert({
    company_id: params.companyId,
    entity_type: 'company',
    entity_id: params.companyId,
    action: 'payments.surcharge_changed',
    actor_user_id: params.actorId,
    detail: { enabled: data.card_surcharge_enabled, bp: data.card_surcharge_bp } as NonNullable<Json>,
  })
  return { ok: true, account: data }
}

// ---------------------------------------------------------------------------
// Pay now — Stripe Checkout on the contractor's account
// ---------------------------------------------------------------------------

export interface PayOptions {
  payable: boolean
  reason: string | null
  balanceCents: number
  surchargeBp: number
  invoiceNumber: string | null
}

/** What the public invoice page may offer. */
async function hasPendingPayment(db: Db, invoiceId: string): Promise<boolean> {
  const { count } = await db
    .from('payment')
    .select('id', { count: 'exact', head: true })
    .eq('invoice_id', invoiceId)
    .eq('status', 'pending')
  return (count ?? 0) > 0
}

export async function payOptionsForDocument(
  db: Db,
  params: { companyId: string; documentId: string },
): Promise<PayOptions | null> {
  const { data: doc } = await db
    .from('document')
    .select('kind, related_id')
    .eq('id', params.documentId)
    .maybeSingle()
  if (!doc || doc.kind !== 'invoice') return null
  const { data: inv } = await db
    .from('invoice')
    .select('status, kind, balance_cents, number_text')
    .eq('id', doc.related_id)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!inv) return null
  const acct = await getPaymentAccount(db, params.companyId)
  const balance = inv.balance_cents ?? 0
  let reason: string | null = null
  if (inv.kind === 'credit_note') reason = 'This is a credit note — nothing to pay.'
  else if (inv.status === 'paid' || balance <= 0)
    reason = 'This invoice is paid in full. Thank you.'
  else if (!['issued', 'partially_paid'].includes(inv.status))
    reason = `This invoice is ${inv.status.replace('_', ' ')}.`
  else if (await hasPendingPayment(db, doc.related_id)) {
    // Found in the Stripe test run: an ACH payment clears over days, and until
    // it does the invoice still shows a balance — so the page offered "Pay"
    // again and a client could easily pay twice. Pay-now is withheld (here and,
    // through this function, in createCheckoutForToken) while one is clearing.
    reason =
      'A bank payment on this invoice is processing. Bank (ACH) payments take 3–5 business days to clear; you don’t need to pay again.'
  } else if (!stripeConfigured() || acct.status !== 'active' || !acct.charges_enabled) {
    reason =
      'Online payment is not set up for this contractor yet. Please pay by check or contact them.'
  }
  return {
    payable: reason === null,
    reason,
    balanceCents: balance,
    surchargeBp: acct.card_surcharge_enabled ? acct.card_surcharge_bp : 0,
    invoiceNumber: inv.number_text,
  }
}

export async function createCheckoutForToken(
  db: Db,
  params: { rawToken: string; method: 'card' | 'ach' },
): Promise<Outcome<{ url: string }>> {
  const lookup = await lookupShareLink(db, params.rawToken)
  if (lookup.status !== 'active')
    return { ok: false, status: 410, error: 'This link is no longer active.' }
  const link = lookup.link
  const options = await payOptionsForDocument(db, {
    companyId: link.company_id,
    documentId: link.document_id,
  })
  if (!options) return { ok: false, status: 404, error: 'This document is not an invoice.' }
  if (!options.payable)
    return {
      ok: false,
      status: 409,
      error: options.reason ?? 'This invoice cannot be paid online.',
    }

  const { data: doc } = await db
    .from('document')
    .select('related_id')
    .eq('id', link.document_id)
    .single()
  const { data: inv } = await db
    .from('invoice')
    .select(
      'id, number_text, project_id, balance_cents, project:project_id ( title, property:property_id ( client:client_id ( emails ) ) )',
    )
    .eq('id', doc!.related_id)
    .single()
  const acct = await getPaymentAccount(db, link.company_id)
  const balance = inv!.balance_cents ?? 0
  const surcharge = params.method === 'card' ? surchargeCents(balance, options.surchargeBp) : 0
  const joined = inv!.project as unknown as {
    title: string
    property: { client: { emails: string[] | null } | null } | null
  }
  const email = joined?.property?.client?.emails?.[0]

  const metadata = {
    invoice_id: inv!.id,
    company_id: link.company_id,
    share_link_id: link.id,
    surcharge_cents: String(surcharge),
  }
  const lineItems: Array<Record<string, unknown>> = [
    {
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: balance,
        product_data: { name: `Invoice ${inv!.number_text} — ${joined?.title ?? 'Project'}` },
      },
    },
  ]
  if (surcharge > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: surcharge,
        product_data: { name: `Card surcharge (${options.surchargeBp / 100}%)` },
      },
    })
  }

  try {
    const session = await stripeRequest<{ url: string }>(
      'POST',
      '/checkout/sessions',
      {
        mode: 'payment',
        payment_method_types: [params.method === 'card' ? 'card' : 'us_bank_account'],
        line_items: lineItems,
        customer_email: email,
        metadata,
        payment_intent_data: { metadata, description: `Invoice ${inv!.number_text}` },
        success_url: `${appUrl()}/v/${params.rawToken}?paid=1`,
        cancel_url: `${appUrl()}/v/${params.rawToken}`,
      },
      {
        account: acct.stripe_account_id,
        // Same invoice, balance and method within a minute → the same session,
        // so a double-tap does not open two checkouts.
        idempotencyKey: `checkout-${inv!.id}-${balance}-${params.method}-${Math.floor(Date.now() / 60_000)}`,
      },
    )
    return { ok: true, url: session.url }
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) }
  }
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export interface StripeEvent {
  id: string
  type: string
  account?: string | null
  data: { object: Record<string, unknown> }
}

/** What the handler needs from Stripe beyond the event itself. Injected so tests can drive it. */
export interface StripeDeps {
  /** Fee and net from the charge's balance transaction, on the connected account. */
  balanceTransactionForCharge(
    chargeId: string,
    account: string | null,
  ): Promise<{ id: string; fee: number; net: number } | null>
}

export const liveStripeDeps: StripeDeps = {
  async balanceTransactionForCharge(chargeId, account) {
    const charge = await stripeRequest<{
      balance_transaction: { id: string; fee: number; net: number } | null
    }>('GET', `/charges/${chargeId}`, { expand: ['balance_transaction'] }, { account })
    return charge.balance_transaction ?? null
  },
}

type PiObject = {
  id: string
  amount: number
  status: string
  metadata?: Record<string, string>
  latest_charge?: string | null
  payment_method_types?: string[]
  last_payment_error?: { message?: string } | null
}

type ChargeObject = {
  id: string
  payment_intent?: string | null
  status?: string
  failure_message?: string | null
  refunds?: {
    data?: Array<{ id: string; amount: number; status: string; metadata?: Record<string, string> }>
  }
}

export type EventOutcome =
  'applied' | 'duplicate' | 'ignored' | 'invoice_not_found' | 'account_mismatch'

async function markIgnored(db: Db, event: StripeEvent, outcome: string) {
  await db
    .from('processed_stripe_event')
    .upsert(
      { event_id: event.id, type: event.type, outcome },
      { onConflict: 'event_id', ignoreDuplicates: true },
    )
}

/**
 * Apply one verified Stripe event. Safe to call any number of times with the
 * same event: the database claims the event id in the same transaction as the
 * effect, and the invoice is recomputed from payments rather than incremented.
 */
export async function handleStripeEvent(
  db: Db,
  event: StripeEvent,
  deps: StripeDeps,
): Promise<EventOutcome> {
  if (event.type === 'account.updated') {
    const acct = event.data.object as unknown as StripeAccount
    const { data: row } = await db
      .from('company_payment_account')
      .select('company_id')
      .eq('stripe_account_id', acct.id)
      .maybeSingle()
    if (row) await saveAccountState(db, row.company_id, acct)
    await markIgnored(db, event, row ? 'account_updated' : 'unknown_account')
    return 'ignored'
  }

  let pi: PiObject | null = null
  let charge: ChargeObject | null = null
  if (event.type.startsWith('payment_intent.')) pi = event.data.object as unknown as PiObject
  else if (event.type === 'charge.refunded' || event.type === 'charge.failed')
    charge = event.data.object as unknown as ChargeObject
  else {
    await markIgnored(db, event, 'ignored_type')
    return 'ignored'
  }

  // Resolve the invoice. Payment-intent events carry our metadata; charge events
  // are matched to the payment we already recorded for their payment intent.
  const piId = pi?.id ?? charge?.payment_intent ?? null
  if (!piId) {
    await markIgnored(db, event, 'no_payment_intent')
    return 'ignored'
  }
  const { data: existing } = await db
    .from('payment')
    .select('*')
    .eq('stripe_payment_intent_id', piId)
    .maybeSingle()
  const companyId = pi?.metadata?.company_id ?? existing?.company_id ?? null
  const invoiceId = pi?.metadata?.invoice_id ?? existing?.invoice_id ?? null
  if (!companyId || !invoiceId) {
    await markIgnored(db, event, 'not_ours')
    return 'ignored'
  }

  // The event must come from THIS company's connected account. Metadata is set
  // by us, but an event from some other account claiming our ids is refused.
  const { data: acct } = await db
    .from('company_payment_account')
    .select('stripe_account_id')
    .eq('company_id', companyId)
    .maybeSingle()
  if (!acct?.stripe_account_id || (event.account ?? null) !== acct.stripe_account_id) {
    await markIgnored(db, event, 'account_mismatch')
    return 'account_mismatch'
  }

  let status: Database['public']['Enums']['payment_status']
  let failure: string | null = null
  let fee: number | null = null
  let net: number | null = null
  let balanceTxn: string | null = null
  let chargeId: string | null = pi?.latest_charge ?? charge?.id ?? null
  let refunds: Array<{ id: string; amount: number; status: string; reason: string }> = []

  switch (event.type) {
    case 'payment_intent.processing':
      status = 'pending'
      break
    case 'payment_intent.succeeded': {
      status = 'succeeded'
      if (chargeId) {
        const bt = await deps.balanceTransactionForCharge(chargeId, event.account ?? null)
        if (bt) {
          fee = bt.fee
          net = bt.net
          balanceTxn = bt.id
        }
      }
      break
    }
    case 'payment_intent.payment_failed':
      status = 'failed'
      failure = pi?.last_payment_error?.message ?? 'Payment failed'
      break
    case 'payment_intent.canceled':
      status = 'canceled'
      break
    case 'charge.failed':
      // An ACH debit can be returned days after it "succeeded": revert it.
      status = 'failed'
      failure = charge?.failure_message ?? 'Bank payment returned'
      chargeId = charge?.id ?? chargeId
      break
    case 'charge.refunded':
      status = existing?.status ?? 'succeeded'
      refunds = (charge?.refunds?.data ?? []).map((r) => ({
        id: r.id,
        amount: r.amount,
        status: r.status,
        reason: r.metadata?.reason ?? '',
      }))
      break
    default:
      await markIgnored(db, event, 'ignored_type')
      return 'ignored'
  }

  const method: 'card' | 'ach' =
    existing?.method === 'ach' || (pi?.payment_method_types ?? []).includes('us_bank_account')
      ? 'ach'
      : 'card'
  const amount = existing?.amount_cents ?? pi?.amount ?? 0
  if (amount <= 0) {
    await markIgnored(db, event, 'no_amount')
    return 'ignored'
  }
  const surcharge = existing?.surcharge_cents ?? Number(pi?.metadata?.surcharge_cents ?? 0)

  const { data, error } = await db.rpc('apply_stripe_payment_event', {
    p_event_id: event.id,
    p_event_type: event.type,
    p_company_id: companyId,
    p_invoice_id: invoiceId,
    p_payment_intent_id: piId,
    p_method: method,
    p_status: status,
    p_amount_cents: amount,
    p_surcharge_cents: Number.isFinite(surcharge) ? surcharge : 0,
    p_fee_cents: fee as unknown as number,
    p_net_cents: net as unknown as number,
    p_charge_id: chargeId as unknown as string,
    p_balance_txn_id: balanceTxn as unknown as string,
    p_session_id: null as unknown as string,
    p_failure_reason: failure as unknown as string,
    p_refunds: refunds as unknown as Json,
  })
  if (error) throw new Error(`apply_stripe_payment_event failed: ${error.message}`)
  const outcome = data as EventOutcome

  if (
    outcome === 'applied' &&
    status === 'succeeded' &&
    event.type === 'payment_intent.succeeded'
  ) {
    const { data: pay } = await db
      .from('payment')
      .select('id')
      .eq('stripe_payment_intent_id', piId)
      .single()
    if (pay)
      await issueReceipt(db, { companyId, paymentId: pay.id }).catch((e) =>
        console.error('[receipt]', e),
      )
  }
  return outcome
}

// ---------------------------------------------------------------------------
// Offline payments and refunds
// ---------------------------------------------------------------------------

export async function recordOfflinePayment(
  db: Db,
  params: {
    companyId: string
    invoiceId: string
    actorId: string
    method: 'check' | 'cash' | 'card_external' | 'other'
    amountCents: number
    reference: string | null
    receivedOn: string | null
  },
): Promise<Outcome<{ payment: Tables<'payment'> }>> {
  if (!['check', 'cash', 'card_external', 'other'].includes(params.method)) {
    return { ok: false, status: 400, error: 'Unknown payment method.' }
  }
  if (!Number.isInteger(params.amountCents) || params.amountCents <= 0) {
    return { ok: false, status: 400, error: 'Amount must be positive integer cents.' }
  }
  const received =
    params.receivedOn && /^\d{4}-\d{2}-\d{2}$/.test(params.receivedOn) ? params.receivedOn : null
  const { data, error } = await db.rpc('record_offline_payment', {
    p_company_id: params.companyId,
    p_invoice_id: params.invoiceId,
    p_actor: params.actorId,
    p_method: params.method,
    p_amount: params.amountCents,
    p_reference: (params.reference ?? null) as unknown as string,
    p_received_on: received as unknown as string,
  })
  if (error || !data) return rpcError(error, 'Payment was not recorded.')
  const payment = data as unknown as Tables<'payment'>
  await issueReceipt(db, { companyId: params.companyId, paymentId: payment.id }).catch((e) =>
    console.error('[receipt]', e),
  )
  return { ok: true, payment }
}

export async function refundPayment(
  db: Db,
  params: {
    companyId: string
    paymentId: string
    actorId: string
    amountCents: number
    reason: string
  },
): Promise<Outcome<{ status: 'recorded' | 'requested' }>> {
  const reason = params.reason.trim()
  if (!reason) return { ok: false, status: 400, error: 'A refund needs a reason.' }
  if (!Number.isInteger(params.amountCents) || params.amountCents <= 0) {
    return { ok: false, status: 400, error: 'Amount must be positive integer cents.' }
  }
  const { data: pay } = await db
    .from('payment')
    .select('*')
    .eq('id', params.paymentId)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!pay) return { ok: false, status: 404, error: 'Payment not found.' }

  if (pay.source === 'offline') {
    const { error } = await db.rpc('record_offline_refund', {
      p_company_id: params.companyId,
      p_payment_id: params.paymentId,
      p_actor: params.actorId,
      p_amount: params.amountCents,
      p_reason: reason,
    })
    if (error) return rpcError(error, 'Refund was not recorded.')
    return { ok: true, status: 'recorded' }
  }

  // Stripe: request the refund on the contractor's account; the ledger changes
  // when charge.refunded arrives, exactly like any other money movement.
  if (pay.status !== 'succeeded')
    return { ok: false, status: 409, error: 'Only a succeeded payment can be refunded.' }
  if (params.amountCents > pay.amount_cents - pay.refunded_cents) {
    return { ok: false, status: 409, error: 'Refund exceeds what is left on this payment.' }
  }
  const acct = await getPaymentAccount(db, params.companyId)
  try {
    await stripeRequest(
      'POST',
      '/refunds',
      {
        payment_intent: pay.stripe_payment_intent_id,
        amount: params.amountCents,
        reason: 'requested_by_customer',
        metadata: { reason: reason.slice(0, 450), requested_by: params.actorId },
      },
      {
        account: acct.stripe_account_id,
        idempotencyKey: `refund-${pay.id}-${params.amountCents}-${pay.refunded_cents}`,
      },
    )
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) }
  }
  await db.from('audit_event').insert({
    company_id: params.companyId,
    entity_type: 'payment',
    entity_id: pay.id,
    action: 'payment.refund_requested',
    actor_user_id: params.actorId,
    detail: { amount_cents: params.amountCents, reason } as NonNullable<Json>,
  })
  return { ok: true, status: 'requested' }
}

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

const METHOD_LABEL: Record<string, string> = {
  card: 'Card (online)',
  ach: 'Bank transfer (ACH, online)',
  check: 'Check',
  cash: 'Cash',
  card_external: 'Card',
  other: 'Other',
}

/** Generate (once) the receipt PDF for a succeeded payment and email it to the client. */
export async function issueReceipt(
  db: Db,
  params: { companyId: string; paymentId: string },
): Promise<Tables<'document'> | null> {
  const { data: pay } = await db
    .from('payment')
    .select('*')
    .eq('id', params.paymentId)
    .eq('company_id', params.companyId)
    .single()
  if (!pay || pay.status !== 'succeeded' || pay.receipt_document_id) return null
  const { data: inv } = await db
    .from('invoice')
    .select('*, project:project_id ( title, property:property_id ( *, client:client_id ( * ) ) )')
    .eq('id', pay.invoice_id)
    .single()
  const { data: company } = await db.from('company').select('*').eq('id', params.companyId).single()
  if (!inv || !company) return null
  const joined = inv.project as unknown as {
    title: string
    property: (Tables<'property'> & { client: Tables<'client'> | null }) | null
  }

  const { data: number } = await db.rpc('allocate_document_number', {
    p_company_id: params.companyId,
    p_kind: 'receipt',
  })
  const { data: numberText } = await db.rpc('document_number_text', {
    p_kind: 'receipt',
    p_number: number as number,
  })
  if (typeof number !== 'number' || typeof numberText !== 'string') return null

  const parties = buildPartyBlocks(joined?.property?.client ?? null, joined?.property ?? null)
  const applied = pay.amount_cents - pay.surcharge_cents
  const model: DocumentModel = {
    kind: 'receipt',
    numberText,
    documentTitle: 'Payment Receipt',
    projectTitle: `${joined?.title ?? ''} — ${inv.number_text}`,
    issuedAtISO: pay.paid_at ?? pay.created_at,
    expiresAtISO: null,
    letterhead: buildLetterhead(company, null),
    client: parties.client,
    property: parties.property,
    detailLevel: 'itemized',
    lines: [
      {
        description: `Payment on ${inv.number_text} — ${METHOD_LABEL[pay.method] ?? pay.method}${pay.reference ? ` (ref ${pay.reference})` : ''}`,
        quantity: '1',
        unit: 'ea',
        unitPriceCents: applied,
        amountCents: applied,
        derivation: null,
        isOptional: false,
        groupLabel: null,
      },
      ...(pay.surcharge_cents > 0
        ? [
            {
              description: 'Card surcharge',
              quantity: '1',
              unit: 'ea',
              unitPriceCents: pay.surcharge_cents,
              amountCents: pay.surcharge_cents,
              derivation: null,
              isOptional: false,
              groupLabel: null,
            },
          ]
        : []),
    ],
    groups: [],
    totals: [
      { label: 'Amount received', amountCents: pay.amount_cents, emphasis: true },
      { label: `Invoice ${inv.number_text} total`, amountCents: inv.total_cents },
      { label: 'Balance remaining on invoice', amountCents: inv.balance_cents ?? 0 },
    ],
    terms: null,
    notesToClient: 'Thank you for your payment.',
    showSignatureBlock: false,
  }
  const bytes = await renderDocumentPdf(model)
  const path = documentStoragePath(params.companyId, 'receipt', numberText, 1)
  const { error: upErr } = await db.storage
    .from(DOCUMENTS_BUCKET)
    .upload(path, bytes, { contentType: 'application/pdf', upsert: false })
  if (upErr) throw new Error(`Receipt upload failed: ${upErr.message}`)
  const { data: doc, error } = await db.rpc('record_document', {
    p_company_id: params.companyId,
    p_kind: 'receipt',
    p_related_id: pay.id,
    p_version: 1,
    p_number: number,
    p_storage_path: path,
    p_sha256: sha256Hex(bytes),
    p_byte_size: bytes.length,
  })
  if (error || !doc) throw new Error(`Receipt not recorded: ${error?.message}`)
  const document = doc as unknown as Tables<'document'>

  const to = (joined?.property?.client?.emails ?? []).filter(Boolean).slice(0, 3)
  if (to.length) {
    const verified = await loadVerifiedDocumentBytes(db, document)
    const result = await sendEmail({
      to,
      subject: `Receipt ${numberText} — payment on ${inv.number_text}`,
      text: `Thank you. We received $${(pay.amount_cents / 100).toFixed(2)} on invoice ${inv.number_text}. Your receipt is attached.`,
      replyTo: company.email,
      attachments: verified.ok ? [{ filename: `${numberText}.pdf`, content: verified.bytes }] : [],
    })
    await db.from('audit_event').insert({
      company_id: params.companyId,
      entity_type: 'document',
      entity_id: document.id,
      action: `email.${result.status}`,
      actor_label: 'system',
      detail: { recipients: to, kind: 'receipt', payment_id: pay.id } as NonNullable<Json>,
    })
  }
  return document
}
