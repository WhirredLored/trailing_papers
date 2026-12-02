/**
 * C14 acceptance against the live project — the payment ledger.
 *
 * HOW TO RUN
 *   npm run test:payments
 *
 * Drives handleStripeEvent() with Stripe-shaped events against the real
 * database. What is NOT real here is Stripe itself: the balance-transaction
 * lookup is a stub returning a known fee/net (a real test-mode run needs
 * STRIPE_SECRET_KEY and a connected test account — see BUILDLOG). Everything the
 * acceptance criteria are about — exactly-once under duplicate and concurrent
 * delivery, ACH failing days later, offline payments, refunds, fees stored from
 * the balance transaction — is the database's behaviour and is exercised for
 * real.
 */

import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { Tables } from '@/types/db'
import { createInvoiceDraft, issueInvoice } from './invoice-server'
import {
  handleStripeEvent,
  issueReceipt,
  payOptionsForDocument,
  recordOfflinePayment,
  refundPayment,
  type StripeDeps,
  type StripeEvent,
} from './payment-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[payment-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `c14-${Date.now()}`
  const ACCT_A = `acct_TEST${Date.now()}A`
  const ACCT_B = `acct_TEST${Date.now()}B`
  const t: {
    A?: { companyId: string; projectId: string }
    B?: { companyId: string; projectId: string }
  } = {}
  let userId: string

  const deps: StripeDeps = {
    async balanceTransactionForCharge(chargeId) {
      // Stand-in for GET /v1/charges/:id?expand[]=balance_transaction.
      const fee = chargeId.includes('ach') ? 500 : 2_930
      return { id: `txn_${chargeId}`, fee, net: 100_000 - fee }
    },
  }

  const evt = (
    id: string,
    type: string,
    object: Record<string, unknown>,
    account = ACCT_A,
  ): StripeEvent => ({
    id,
    type,
    account,
    data: { object },
  })
  const pi = (
    piId: string,
    invoiceId: string,
    amount: number,
    method: 'card' | 'ach',
    extra: Record<string, unknown> = {},
  ) => ({
    id: piId,
    amount,
    status: 'succeeded',
    latest_charge: `ch_${method}_${piId}`,
    payment_method_types: [method === 'card' ? 'card' : 'us_bank_account'],
    metadata: { invoice_id: invoiceId, company_id: t.A!.companyId, surcharge_cents: '0' },
    ...extra,
  })

  async function seed(label: string, account: string) {
    const { data: company } = await admin
      .from('company')
      .insert({
        name: `${TAG}-${label}`,
        legal_name: `${TAG} ${label} LLC`,
        payment_terms_days: 30,
      })
      .select()
      .single()
    await admin.from('company_payment_account').insert({
      company_id: company!.id,
      stripe_account_id: account,
      status: 'active',
      charges_enabled: true,
      payouts_enabled: true,
      details_submitted: true,
    })
    const { data: client } = await admin
      .from('client')
      .insert({
        company_id: company!.id,
        name: `${TAG} ${label} Client`,
        emails: [`pay-${label}@example.com`],
      })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({
        company_id: company!.id,
        client_id: client!.id,
        address_line1: '5 Pine',
        city: 'Troy',
        state: 'NY',
        zip: '12180',
      })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({ company_id: company!.id, property_id: property!.id, title: `${TAG} ${label} job` })
      .select()
      .single()
    return { companyId: company!.id as string, projectId: project!.id as string }
  }

  /** A fresh issued $1,000.00 standalone invoice on tenant A. */
  async function openInvoice(): Promise<Tables<'invoice'>> {
    const d = await createInvoiceDraft(admin, {
      companyId: t.A!.companyId,
      projectId: t.A!.projectId,
      actorId: userId,
      request: {
        kind: 'standalone',
        title: 'Service',
        lines: [{ description: 'Work', amount_cents: 100_000 }],
      },
    })
    if (!d.ok) throw new Error(d.error)
    const i = await issueInvoice(admin, {
      companyId: t.A!.companyId,
      id: d.invoice.id,
      actorId: userId,
    })
    if (!i.ok) throw new Error(i.error)
    return i.invoice
  }

  const invoiceNow = async (id: string) =>
    (
      await admin
        .from('invoice')
        .select('status, amount_paid_cents, balance_cents')
        .eq('id', id)
        .single()
    ).data!

  beforeAll(async () => {
    t.A = await seed('A', ACCT_A)
    t.B = await seed('B', ACCT_B)
    const { data: user } = await admin.auth.admin.createUser({
      email: `${TAG}@example.com`,
      password: randomUUID(),
      email_confirm: true,
      app_metadata: { company_id: t.A.companyId, role: 'owner' },
    })
    userId = user.user!.id
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (l: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${l}: ${r.error.message}`)
    }
    const paths: string[] = []
    for (const s of [t.A, t.B].filter(Boolean) as Array<{ companyId: string }>) {
      const { data: invs } = await admin
        .from('invoice')
        .select('id, kind')
        .eq('company_id', s.companyId)
      for (const i of invs ?? [])
        fail('purge_invoice', await admin.rpc('purge_invoice', { p_id: i.id }))
      const { data: docs } = await admin
        .from('document')
        .select('id, storage_path')
        .eq('company_id', s.companyId)
      for (const d of docs ?? []) {
        paths.push(d.storage_path)
        fail('purge_document', await admin.rpc('purge_document', { p_document_id: d.id }))
      }
      fail('audit', await admin.rpc('purge_company_audit', { p_company_id: s.companyId }))
      fail(
        'events',
        await admin.from('processed_stripe_event').delete().eq('company_id', s.companyId),
      )
      for (const table of [
        'company_payment_account',
        'document_counter',
        'project',
        'property',
        'client',
      ] as const) {
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
      }
    }
    // Events this suite created that carry no company id (ignored / mismatched).
    fail(
      'events-tag',
      await admin
        .from('processed_stripe_event')
        .delete()
        .like('event_id', `evt_${TAG.replace('-', '_')}%`),
    )
    if (paths.length) fail('storage', await admin.storage.from('documents').remove(paths))
    if (userId) {
      const { error } = await admin.auth.admin.deleteUser(userId)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of [t.A, t.B].filter(Boolean) as Array<{ companyId: string }>) {
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[payment-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  const E = (n: string) => `evt_${TAG.replace('-', '_')}_${n}`

  describe('card payments apply exactly once', () => {
    let inv: Tables<'invoice'>
    beforeAll(async () => {
      inv = await openInvoice()
    })

    it('a duplicate delivery of the same event changes nothing', async () => {
      const e = evt(E('card1'), 'payment_intent.succeeded', pi('pi_card1', inv.id, 100_000, 'card'))
      expect(await handleStripeEvent(admin, e, deps)).toBe('applied')
      expect(await handleStripeEvent(admin, e, deps)).toBe('duplicate')
      const now = await invoiceNow(inv.id)
      expect(now.status).toBe('paid')
      expect(now.amount_paid_cents).toBe(100_000)
    })

    it('stores fee and net from the balance transaction, not an estimate', async () => {
      const { data: pay } = await admin
        .from('payment')
        .select('*')
        .eq('stripe_payment_intent_id', 'pi_card1')
        .single()
      expect(pay!.fee_cents).toBe(2_930)
      expect(pay!.net_cents).toBe(97_070)
      expect(pay!.stripe_balance_transaction_id).toBe('txn_ch_card_pi_card1')
      expect(pay!.method).toBe('card')
    })

    it('concurrent duplicate deliveries apply once', async () => {
      const inv2 = await openInvoice()
      const e = evt(
        E('card2'),
        'payment_intent.succeeded',
        pi('pi_card2', inv2.id, 100_000, 'card'),
      )
      const outcomes = await Promise.all(
        [1, 2, 3, 4].map(() => handleStripeEvent(admin, e, deps).catch(() => 'error')),
      )
      expect(outcomes.filter((o) => o === 'applied')).toHaveLength(1)
      expect((await invoiceNow(inv2.id)).amount_paid_cents).toBe(100_000)
      const { count } = await admin
        .from('payment')
        .select('id', { count: 'exact', head: true })
        .eq('invoice_id', inv2.id)
      expect(count).toBe(1)
    })

    it('a second, different success event for the same payment does not pay twice', async () => {
      const e = evt(
        E('card1b'),
        'payment_intent.succeeded',
        pi('pi_card1', inv.id, 100_000, 'card'),
      )
      expect(await handleStripeEvent(admin, e, deps)).toBe('applied')
      expect((await invoiceNow(inv.id)).amount_paid_cents).toBe(100_000)
    })

    it('a late "processing" never undoes a success', async () => {
      const e = evt(
        E('card1late'),
        'payment_intent.processing',
        pi('pi_card1', inv.id, 100_000, 'card', { status: 'processing' }),
      )
      await handleStripeEvent(admin, e, deps)
      expect((await invoiceNow(inv.id)).status).toBe('paid')
    })

    it('an event from a different connected account is refused', async () => {
      const inv3 = await openInvoice()
      const e = evt(
        E('spoof'),
        'payment_intent.succeeded',
        pi('pi_spoof', inv3.id, 100_000, 'card'),
        ACCT_B,
      )
      expect(await handleStripeEvent(admin, e, deps)).toBe('account_mismatch')
      expect((await invoiceNow(inv3.id)).amount_paid_cents).toBe(0)
    })
  })

  describe('ACH — pending, delayed failure, and returns', () => {
    it('processing records a pending payment and does not touch the invoice', async () => {
      const inv = await openInvoice()
      await handleStripeEvent(
        admin,
        evt(
          E('ach1p'),
          'payment_intent.processing',
          pi('pi_ach1', inv.id, 100_000, 'ach', { status: 'processing' }),
        ),
        deps,
      )
      const { data: pay } = await admin
        .from('payment')
        .select('status, method')
        .eq('stripe_payment_intent_id', 'pi_ach1')
        .single()
      expect(pay).toEqual({ status: 'pending', method: 'ach' })
      expect(await invoiceNow(inv.id)).toMatchObject({ status: 'issued', amount_paid_cents: 0 })

      // ...days later the bank says no.
      await handleStripeEvent(
        admin,
        evt(
          E('ach1f'),
          'payment_intent.payment_failed',
          pi('pi_ach1', inv.id, 100_000, 'ach', {
            status: 'requires_payment_method',
            last_payment_error: { message: 'Insufficient funds' },
          }),
        ),
        deps,
      )
      const { data: failed } = await admin
        .from('payment')
        .select('status, failure_reason')
        .eq('stripe_payment_intent_id', 'pi_ach1')
        .single()
      expect(failed).toEqual({ status: 'failed', failure_reason: 'Insufficient funds' })
      expect(await invoiceNow(inv.id)).toMatchObject({
        status: 'issued',
        amount_paid_cents: 0,
        balance_cents: 100_000,
      })
    })

    it('withholds pay-now while an ACH payment is clearing, and restores it if the payment fails', async () => {
      // Found in the real Stripe test run: the page still offered "Pay" during
      // processing, inviting a second payment.
      const inv = await openInvoice()
      const { data: row } = await admin
        .from('invoice')
        .select('pdf_document_id')
        .eq('id', inv.id)
        .single()
      const opts = () =>
        payOptionsForDocument(admin, {
          companyId: t.A!.companyId,
          documentId: row!.pdf_document_id!,
        })
      const before = await opts()
      await handleStripeEvent(
        admin,
        evt(
          E('ach_hold_p'),
          'payment_intent.processing',
          pi('pi_ach_hold', inv.id, 100_000, 'ach', { status: 'processing' }),
        ),
        deps,
      )
      const during = await opts()
      expect(during?.payable).toBe(false)
      expect(during?.reason).toMatch(/processing/i)
      await handleStripeEvent(
        admin,
        evt(
          E('ach_hold_f'),
          'payment_intent.payment_failed',
          pi('pi_ach_hold', inv.id, 100_000, 'ach', {
            status: 'requires_payment_method',
            last_payment_error: { message: 'Insufficient funds' },
          }),
        ),
        deps,
      )
      const after = await opts()
      // Back to exactly what it was before the bank payment (payable whenever Stripe is configured here).
      expect(after?.payable).toBe(before?.payable)
      expect(after?.reason).toBe(before?.reason)
    })

    it('an ACH return after success reverts the invoice exactly', async () => {
      const inv = await openInvoice()
      await handleStripeEvent(
        admin,
        evt(
          E('ach2p'),
          'payment_intent.processing',
          pi('pi_ach2', inv.id, 100_000, 'ach', { status: 'processing' }),
        ),
        deps,
      )
      await handleStripeEvent(
        admin,
        evt(E('ach2s'), 'payment_intent.succeeded', pi('pi_ach2', inv.id, 100_000, 'ach')),
        deps,
      )
      expect(await invoiceNow(inv.id)).toMatchObject({ status: 'paid', amount_paid_cents: 100_000 })
      const { data: paid } = await admin
        .from('payment')
        .select('fee_cents')
        .eq('stripe_payment_intent_id', 'pi_ach2')
        .single()
      expect(paid!.fee_cents).toBe(500)

      const ret = evt(E('ach2r'), 'charge.failed', {
        id: 'ch_ach_pi_ach2',
        payment_intent: 'pi_ach2',
        status: 'failed',
        failure_message: 'R01 insufficient funds',
      })
      expect(await handleStripeEvent(admin, ret, deps)).toBe('applied')
      expect(await handleStripeEvent(admin, ret, deps)).toBe('duplicate')
      expect(await invoiceNow(inv.id)).toMatchObject({
        status: 'issued',
        amount_paid_cents: 0,
        balance_cents: 100_000,
      })
    })
  })

  describe('refunds', () => {
    it('a Stripe refund lands through charge.refunded, once', async () => {
      const inv = await openInvoice()
      await handleStripeEvent(
        admin,
        evt(E('rf_pay'), 'payment_intent.succeeded', pi('pi_rf', inv.id, 100_000, 'card')),
        deps,
      )
      const refunded = evt(E('rf1'), 'charge.refunded', {
        id: 'ch_card_pi_rf',
        payment_intent: 'pi_rf',
        refunds: {
          data: [
            {
              id: 're_rf1',
              amount: 30_000,
              status: 'succeeded',
              metadata: { reason: 'Unused materials' },
            },
          ],
        },
      })
      expect(await handleStripeEvent(admin, refunded, deps)).toBe('applied')
      expect(await handleStripeEvent(admin, refunded, deps)).toBe('duplicate')
      expect(await invoiceNow(inv.id)).toMatchObject({
        status: 'partially_paid',
        amount_paid_cents: 70_000,
      })
      const { data: rows } = await admin
        .from('payment_refund')
        .select('amount_cents, reason, status')
        .eq('stripe_refund_id', 're_rf1')
      expect(rows).toEqual([
        { amount_cents: 30_000, reason: 'Unused materials', status: 'succeeded' },
      ])
    })

    it('refunds require a reason', async () => {
      const { data: pay } = await admin
        .from('payment')
        .select('id')
        .eq('stripe_payment_intent_id', 'pi_rf')
        .single()
      const r = await refundPayment(admin, {
        companyId: t.A!.companyId,
        paymentId: pay!.id,
        actorId: userId,
        amountCents: 100,
        reason: '  ',
      })
      expect(r.ok).toBe(false)
    })
  })

  describe('offline payments', () => {
    let inv: Tables<'invoice'>
    beforeAll(async () => {
      inv = await openInvoice()
    })

    it('records a check with its reference and moves the invoice to partially paid', async () => {
      const r = await recordOfflinePayment(admin, {
        companyId: t.A!.companyId,
        invoiceId: inv.id,
        actorId: userId,
        method: 'check',
        amountCents: 40_000,
        reference: 'Check #1042',
        receivedOn: '2026-11-29',
      })
      if (!r.ok) throw new Error(r.error)
      expect(r.payment).toMatchObject({
        method: 'check',
        source: 'offline',
        status: 'succeeded',
        reference: 'Check #1042',
        received_on: '2026-11-29',
      })
      expect(await invoiceNow(inv.id)).toMatchObject({
        status: 'partially_paid',
        amount_paid_cents: 40_000,
      })
      const { data: pay } = await admin
        .from('payment')
        .select('receipt_document_id')
        .eq('id', r.payment.id)
        .single()
      expect(pay!.receipt_document_id).not.toBeNull()
      const { data: doc } = await admin
        .from('document')
        .select('kind, number_text')
        .eq('id', pay!.receipt_document_id!)
        .single()
      expect(doc!.kind).toBe('receipt')
      expect(doc!.number_text).toMatch(/^RCP-\d{4,}$/)
      // a receipt is issued once
      expect(
        await issueReceipt(admin, { companyId: t.A!.companyId, paymentId: r.payment.id }),
      ).toBeNull()
    })

    it('refuses an overpayment', async () => {
      const r = await recordOfflinePayment(admin, {
        companyId: t.A!.companyId,
        invoiceId: inv.id,
        actorId: userId,
        method: 'cash',
        amountCents: 60_001,
        reference: null,
        receivedOn: null,
      })
      expect(r.ok).toBe(false)
    })

    it('completes with cash, then an offline refund reverts to partially paid', async () => {
      const r = await recordOfflinePayment(admin, {
        companyId: t.A!.companyId,
        invoiceId: inv.id,
        actorId: userId,
        method: 'cash',
        amountCents: 60_000,
        reference: null,
        receivedOn: null,
      })
      if (!r.ok) throw new Error(r.error)
      expect(await invoiceNow(inv.id)).toMatchObject({ status: 'paid', balance_cents: 0 })
      const refund = await refundPayment(admin, {
        companyId: t.A!.companyId,
        paymentId: r.payment.id,
        actorId: userId,
        amountCents: 10_000,
        reason: 'Overcharged for disposal',
      })
      if (!refund.ok) throw new Error(refund.error)
      expect(await invoiceNow(inv.id)).toMatchObject({
        status: 'partially_paid',
        amount_paid_cents: 90_000,
      })
    })
  })

  describe('the ledger is the only writer', () => {
    it('refuses a direct change to amount paid, even from the service role', async () => {
      const inv = await openInvoice()
      const r = await admin.from('invoice').update({ amount_paid_cents: 100_000 }).eq('id', inv.id)
      expect(r.error?.message).toMatch(/payment ledger/i)
    })

    it('refuses deleting or rewriting a payment', async () => {
      const { data: pay } = await admin
        .from('payment')
        .select('id')
        .eq('stripe_payment_intent_id', 'pi_card1')
        .single()
      expect((await admin.from('payment').delete().eq('id', pay!.id)).error?.message).toMatch(
        /never deleted/i,
      )
      expect(
        (await admin.from('payment').update({ amount_cents: 1 }).eq('id', pay!.id)).error?.message,
      ).toMatch(/immutable/i)
    })
  })
}
