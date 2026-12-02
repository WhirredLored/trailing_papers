-- ══════════════════════════════════════════════════════════════════════════════
-- C14 — payments: Stripe Connect (Standard), card + ACH, offline payments,
--        refunds, idempotent webhooks
--
-- THE LEDGER RULE. An invoice's amount_paid_cents is never incremented by hand.
-- It is RECOMPUTED, under a lock on the invoice row, from the payment rows:
--
--     applied = amount − surcharge − refunded     for every succeeded payment
--
-- So a duplicate webhook, an out-of-order event, a late ACH return or a refund
-- all converge on the same answer: re-applying anything changes nothing, and a
-- failure after success reverts the invoice exactly. Stripe events are recorded
-- in processed_stripe_event inside the SAME transaction that applies them
-- (Law 5), so a duplicate delivery is a no-op even when two arrive at once.
-- ══════════════════════════════════════════════════════════════════════════════

-- ─── the contractor's Stripe account ────────────────────────────────────────
-- Not columns on company: owners may update their company row through RLS, and
-- a browser that could write stripe_account_id could point a tenant's payments
-- at someone else's account. This table is readable by the tenant and written
-- only by the server.
create table public.company_payment_account (
  company_id              uuid primary key references public.company(id) on delete restrict,
  stripe_account_id       text unique check (stripe_account_id is null or stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  status                  text not null default 'not_started'
                            check (status in ('not_started', 'pending', 'active', 'restricted')),
  charges_enabled         boolean not null default false,
  payouts_enabled         boolean not null default false,
  details_submitted       boolean not null default false,
  disabled_reason         text,
  -- Card surcharging: off unless the contractor turns it on deliberately.
  -- Capped at 3% (card network rules); legality varies by state.
  card_surcharge_enabled  boolean not null default false,
  card_surcharge_bp       integer not null default 0 check (card_surcharge_bp between 0 and 300),
  surcharge_acknowledged_at timestamptz,
  surcharge_acknowledged_by uuid references auth.users(id),
  status_checked_at       timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

alter table public.company_payment_account enable row level security;
create policy "company_payment_account: members can read their account"
  on public.company_payment_account for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create trigger company_payment_account_updated_at
  before update on public.company_payment_account
  for each row execute function public.set_updated_at();

-- ─── payments ────────────────────────────────────────────────────────────────
create type public.payment_method as enum ('card', 'ach', 'check', 'cash', 'card_external', 'other');
create type public.payment_status as enum ('pending', 'succeeded', 'failed', 'canceled');

create table public.payment (
  id                          uuid primary key default gen_random_uuid(),
  company_id                  uuid not null references public.company(id) on delete restrict,
  invoice_id                  uuid not null references public.invoice(id) on delete restrict,
  method                      public.payment_method not null,
  status                      public.payment_status not null,
  source                      text not null check (source in ('stripe', 'offline')),

  amount_cents                integer not null check (amount_cents > 0),
  -- Card surcharge collected on top of the invoice; never applied to the invoice.
  surcharge_cents             integer not null default 0 check (surcharge_cents >= 0),
  -- From the Stripe balance transaction, never estimated. Null until known.
  fee_cents                   integer check (fee_cents is null or fee_cents >= 0),
  net_cents                   integer,
  refunded_cents              integer not null default 0 check (refunded_cents >= 0),

  stripe_payment_intent_id    text unique,
  stripe_checkout_session_id  text unique,
  stripe_charge_id            text,
  stripe_balance_transaction_id text,
  raw_event_id                text,

  reference                   text check (reference is null or char_length(reference) <= 200),
  received_on                 date,
  paid_at                     timestamptz,
  failed_at                   timestamptz,
  failure_reason              text check (failure_reason is null or char_length(failure_reason) <= 1000),
  receipt_document_id         uuid references public.document(id) on delete restrict,
  recorded_by                 uuid references auth.users(id),
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),

  constraint payment_source_shape check (
    (source = 'stripe' and method in ('card', 'ach') and stripe_payment_intent_id is not null)
    or (source = 'offline' and method in ('check', 'cash', 'card_external', 'other') and stripe_payment_intent_id is null)
  ),
  constraint payment_refund_within_amount check (refunded_cents <= amount_cents)
);

create index payment_invoice_idx on public.payment (invoice_id);
create index payment_company_idx on public.payment (company_id, created_at desc);

create table public.payment_refund (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.company(id) on delete restrict,
  payment_id       uuid not null references public.payment(id) on delete restrict,
  amount_cents     integer not null check (amount_cents > 0),
  reason           text not null check (char_length(btrim(reason)) between 1 and 1000),
  status           text not null check (status in ('pending', 'succeeded', 'failed', 'canceled')),
  stripe_refund_id text unique,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index payment_refund_payment_idx on public.payment_refund (payment_id);

-- Every Stripe event id we have applied. Written in the same transaction as the
-- effect, so "seen" and "applied" can never disagree. Not tenant-readable.
create table public.processed_stripe_event (
  event_id     text primary key check (event_id ~ '^evt_[A-Za-z0-9_]+$'),
  type         text not null,
  company_id   uuid references public.company(id) on delete restrict,
  outcome      text not null,
  processed_at timestamptz not null default now()
);

alter table public.payment enable row level security;
alter table public.payment_refund enable row level security;
alter table public.processed_stripe_event enable row level security;

create policy "payment: members can read company payments"
  on public.payment for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "payment_refund: members can read company refunds"
  on public.payment_refund for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
-- processed_stripe_event: no policies at all — server only.

create trigger payment_updated_at before update on public.payment
  for each row execute function public.set_updated_at();
create trigger payment_refund_updated_at before update on public.payment_refund
  for each row execute function public.set_updated_at();

-- Payments are evidence: never deleted (purge path for tests only), identity fixed.
create or replace function public.payment_guard()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.invoice_id::text then return OLD; end if;
    raise exception 'Payments are never deleted; refund or reverse them (Law 8).' using errcode = '42501';
  end if;
  if NEW.company_id is distinct from OLD.company_id
  or NEW.invoice_id is distinct from OLD.invoice_id
  or NEW.method is distinct from OLD.method
  or NEW.source is distinct from OLD.source
  or NEW.amount_cents is distinct from OLD.amount_cents
  or NEW.surcharge_cents is distinct from OLD.surcharge_cents
  or NEW.stripe_payment_intent_id is distinct from OLD.stripe_payment_intent_id
  or NEW.created_at is distinct from OLD.created_at then
    raise exception 'Payment % identity and amount are immutable.', OLD.id using errcode = '42501';
  end if;
  if NEW.refunded_cents < OLD.refunded_cents then
    raise exception 'Refunded amount cannot decrease.' using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

create trigger payment_guard before update or delete on public.payment
  for each row execute function public.payment_guard();

create or replace function public.payment_refund_guard()
returns trigger
language plpgsql
as $fn$
declare
  v_invoice uuid;
begin
  if TG_OP = 'DELETE' then
    select invoice_id into v_invoice from public.payment where id = OLD.payment_id;
    if coalesce(current_setting('papertrail.purging', true), '') = v_invoice::text then return OLD; end if;
    raise exception 'Refund records are never deleted (Law 8).' using errcode = '42501';
  end if;
  if NEW.amount_cents is distinct from OLD.amount_cents or NEW.payment_id is distinct from OLD.payment_id then
    raise exception 'Refund % amount is immutable.', OLD.id using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

create trigger payment_refund_guard before update or delete on public.payment_refund
  for each row execute function public.payment_refund_guard();

-- ─── invoice freeze: allow payment reversals, but only from the ledger ──────
-- C13's trigger allowed paid states only to move forward. A refund or an ACH
-- return must move an invoice BACK (paid → partially paid → issued). That is
-- permitted only inside recompute_invoice_payments(), which announces itself.
create or replace function public.invoice_freeze()
returns trigger
language plpgsql
as $fn$
declare
  v_ledger boolean := coalesce(current_setting('papertrail.applying_payment', true), '') = OLD.id::text;
begin
  if TG_OP = 'DELETE' then
    if OLD.status = 'draft' then return OLD; end if;
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.id::text then return OLD; end if;
    raise exception 'Invoice % is % and cannot be deleted; void it or issue a credit note (Law 8).',
      coalesce(OLD.number_text, OLD.id::text), OLD.status using errcode = '42501';
  end if;

  if NEW.company_id is distinct from OLD.company_id
  or NEW.project_id is distinct from OLD.project_id
  or NEW.kind is distinct from OLD.kind
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Invoice % identity is immutable.', OLD.id using errcode = '42501';
  end if;

  if OLD.status = 'draft' then
    if NEW.status <> 'draft' and coalesce(current_setting('papertrail.issuing', true), '') <> OLD.id::text then
      raise exception 'Invoice % can only leave draft through issue_invoice().', OLD.id using errcode = '42501';
    end if;
    return NEW;
  end if;

  if NEW.estimate_id is distinct from OLD.estimate_id
  or NEW.number is distinct from OLD.number
  or NEW.number_text is distinct from OLD.number_text
  or NEW.credits_invoice_id is distinct from OLD.credits_invoice_id
  or NEW.title is distinct from OLD.title
  or NEW.issue_date is distinct from OLD.issue_date
  or NEW.due_date is distinct from OLD.due_date
  or NEW.terms is distinct from OLD.terms
  or NEW.notes is distinct from OLD.notes
  or NEW.subtotal_cents is distinct from OLD.subtotal_cents
  or NEW.tax_portion_cents is distinct from OLD.tax_portion_cents
  or NEW.total_cents is distinct from OLD.total_cents
  or NEW.contract_total_cents is distinct from OLD.contract_total_cents
  or NEW.billed_before_cents is distinct from OLD.billed_before_cents
  or NEW.issued_at is distinct from OLD.issued_at then
    raise exception 'Invoice % was issued and is immutable (Law 3). Void it or issue a credit note.',
      OLD.number_text using errcode = '42501';
  end if;

  if OLD.pdf_document_id is not null and NEW.pdf_document_id is distinct from OLD.pdf_document_id then
    raise exception 'Invoice % already has its PDF snapshot.', OLD.number_text using errcode = '42501';
  end if;
  if NEW.credited_cents < OLD.credited_cents then
    raise exception 'Invoice % credited amount cannot decrease.', OLD.number_text using errcode = '42501';
  end if;
  if NEW.amount_paid_cents is distinct from OLD.amount_paid_cents and not v_ledger then
    raise exception 'Invoice % amount paid is set only by the payment ledger.', OLD.number_text using errcode = '42501';
  end if;
  if (NEW.amount_paid_cents is distinct from OLD.amount_paid_cents
      or NEW.credited_cents is distinct from OLD.credited_cents)
     and NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents < 0 then
    raise exception 'Invoice % would be over-credited or over-paid (balance %).', OLD.number_text,
      NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents
      using errcode = '23514';
  end if;

  if NEW.status is distinct from OLD.status then
    if not (
         (OLD.status = 'issued' and NEW.status in ('partially_paid', 'paid', 'void', 'written_off'))
      or (OLD.status = 'partially_paid' and NEW.status in ('paid', 'written_off'))
      or (v_ledger and OLD.status in ('paid', 'partially_paid') and NEW.status in ('issued', 'partially_paid', 'paid'))
    ) then
      raise exception 'Illegal invoice transition % → % on %.', OLD.status, NEW.status, OLD.number_text
        using errcode = '42501';
    end if;
  end if;
  return NEW;
end;
$fn$;

-- ─── the ledger ──────────────────────────────────────────────────────────────
-- Recompute an invoice's paid amount and status from its payments. Idempotent by
-- construction. Caller must already hold the invoice row lock (or this takes it).
create or replace function public.recompute_invoice_payments(p_invoice_id uuid)
returns public.invoice
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_inv     public.invoice;
  v_applied bigint;
  v_cap     bigint;
  v_paid    integer;
  v_status  public.invoice_status;
begin
  select * into v_inv from public.invoice where id = p_invoice_id for update;
  if not found then raise exception 'Invoice % not found.', p_invoice_id using errcode = 'P0002'; end if;

  select coalesce(sum(greatest(amount_cents - surcharge_cents - refunded_cents, 0)), 0) into v_applied
  from public.payment where invoice_id = p_invoice_id and status = 'succeeded';

  -- Never more than the invoice can take; any excess stays visible on the
  -- payment rows (amount vs applied) for the contractor to refund.
  v_cap := greatest(v_inv.total_cents - v_inv.credited_cents, 0);
  v_paid := least(v_applied, v_cap);

  v_status := v_inv.status;
  if v_inv.status in ('issued', 'partially_paid', 'paid') then
    v_status := case
      when v_paid = 0 then 'issued'
      when v_paid >= v_cap then 'paid'
      else 'partially_paid'
    end;
  end if;

  if v_paid is distinct from v_inv.amount_paid_cents or v_status is distinct from v_inv.status then
    perform set_config('papertrail.applying_payment', p_invoice_id::text, true);
    update public.invoice set amount_paid_cents = v_paid, status = v_status
    where id = p_invoice_id returning * into v_inv;
    perform set_config('papertrail.applying_payment', '', true);
  end if;
  return v_inv;
end;
$fn$;

-- One Stripe event, applied exactly once. The TypeScript handler extracts the
-- fields (and fetches fee/net from the balance transaction) and calls this; the
-- event id is claimed in the same transaction as the effect.
create or replace function public.apply_stripe_payment_event(
  p_event_id          text,
  p_event_type        text,
  p_company_id        uuid,
  p_invoice_id        uuid,
  p_payment_intent_id text,
  p_method            public.payment_method,
  p_status            public.payment_status,
  p_amount_cents      integer,
  p_surcharge_cents   integer,
  p_fee_cents         integer,
  p_net_cents         integer,
  p_charge_id         text,
  p_balance_txn_id    text,
  p_session_id        text,
  p_failure_reason    text,
  p_refunds           jsonb
) returns text
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_claimed  text;
  v_inv      public.invoice;
  v_pay      public.payment;
  v_refund   jsonb;
  v_before   public.invoice_status;
begin
  insert into public.processed_stripe_event (event_id, type, company_id, outcome)
  values (p_event_id, p_event_type, p_company_id, 'applying')
  on conflict (event_id) do nothing
  returning event_id into v_claimed;
  if v_claimed is null then
    return 'duplicate';
  end if;

  select * into v_inv from public.invoice
  where id = p_invoice_id and company_id = p_company_id for update;
  if not found then
    update public.processed_stripe_event set outcome = 'invoice_not_found' where event_id = p_event_id;
    return 'invoice_not_found';
  end if;
  v_before := v_inv.status;

  select * into v_pay from public.payment where stripe_payment_intent_id = p_payment_intent_id for update;

  if not found then
    insert into public.payment (
      company_id, invoice_id, method, status, source, amount_cents, surcharge_cents,
      fee_cents, net_cents, stripe_payment_intent_id, stripe_checkout_session_id,
      stripe_charge_id, stripe_balance_transaction_id, raw_event_id,
      paid_at, failed_at, failure_reason
    ) values (
      p_company_id, p_invoice_id, p_method, p_status, 'stripe', p_amount_cents, coalesce(p_surcharge_cents, 0),
      p_fee_cents, p_net_cents, p_payment_intent_id, p_session_id,
      p_charge_id, p_balance_txn_id, p_event_id,
      case when p_status = 'succeeded' then now() end,
      case when p_status = 'failed' then now() end,
      p_failure_reason
    ) returning * into v_pay;
  else
    -- Status precedence: a late "processing" never undoes a success or a
    -- failure; a failure after success (an ACH return) does revert it.
    update public.payment set
      status = case
        when p_status = 'pending' and v_pay.status in ('succeeded', 'failed', 'canceled') then v_pay.status
        else p_status
      end,
      fee_cents = coalesce(p_fee_cents, fee_cents),
      net_cents = coalesce(p_net_cents, net_cents),
      stripe_charge_id = coalesce(p_charge_id, stripe_charge_id),
      stripe_balance_transaction_id = coalesce(p_balance_txn_id, stripe_balance_transaction_id),
      stripe_checkout_session_id = coalesce(stripe_checkout_session_id, p_session_id),
      raw_event_id = p_event_id,
      paid_at = case when p_status = 'succeeded' then coalesce(paid_at, now()) else paid_at end,
      failed_at = case when p_status = 'failed' then coalesce(failed_at, now()) else failed_at end,
      failure_reason = coalesce(p_failure_reason, failure_reason)
    where id = v_pay.id
    returning * into v_pay;
  end if;

  -- Refunds: upsert each Stripe refund, then roll the succeeded total onto the payment.
  for v_refund in select * from jsonb_array_elements(coalesce(p_refunds, '[]'::jsonb)) loop
    insert into public.payment_refund (company_id, payment_id, amount_cents, reason, status, stripe_refund_id)
    values (p_company_id, v_pay.id, (v_refund->>'amount')::integer,
            coalesce(nullif(v_refund->>'reason', ''), 'Refunded in Stripe'),
            v_refund->>'status', v_refund->>'id')
    on conflict (stripe_refund_id) do update set status = excluded.status;
  end loop;
  update public.payment set refunded_cents = (
    select coalesce(sum(amount_cents), 0) from public.payment_refund
    where payment_id = v_pay.id and status = 'succeeded'
  ) where id = v_pay.id and refunded_cents <> (
    select coalesce(sum(amount_cents), 0) from public.payment_refund
    where payment_id = v_pay.id and status = 'succeeded'
  );

  v_inv := public.recompute_invoice_payments(p_invoice_id);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_label, detail)
  values (p_company_id, 'payment', v_pay.id, 'payment.' || p_event_type, 'stripe',
          jsonb_build_object('event_id', p_event_id, 'payment_status', v_pay.status,
                             'invoice', v_inv.number_text, 'invoice_status_before', v_before,
                             'invoice_status_after', v_inv.status, 'amount_paid_cents', v_inv.amount_paid_cents));

  update public.processed_stripe_event set outcome = 'applied' where event_id = p_event_id;
  return 'applied';
end;
$fn$;

-- Offline payments: checks, cash, cards run on another terminal.
create or replace function public.record_offline_payment(
  p_company_id  uuid,
  p_invoice_id  uuid,
  p_actor       uuid,
  p_method      public.payment_method,
  p_amount      integer,
  p_reference   text,
  p_received_on date
) returns public.payment
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_inv public.invoice;
  v_pay public.payment;
begin
  select * into v_inv from public.invoice where id = p_invoice_id and company_id = p_company_id for update;
  if not found then raise exception 'Invoice not found.' using errcode = 'P0002'; end if;
  if v_inv.status not in ('issued', 'partially_paid') or v_inv.kind = 'credit_note' then
    raise exception 'Payments can only be recorded against an open invoice (% is %).', v_inv.number_text, v_inv.status
      using errcode = '22000';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > v_inv.balance_cents then
    raise exception 'Payment of % must be positive and no more than the % balance of %.', p_amount,
      v_inv.number_text, v_inv.balance_cents using errcode = '23514';
  end if;

  insert into public.payment (
    company_id, invoice_id, method, status, source, amount_cents, reference, received_on,
    paid_at, fee_cents, net_cents, recorded_by
  ) values (
    p_company_id, p_invoice_id, p_method, 'succeeded', 'offline', p_amount,
    nullif(btrim(coalesce(p_reference, '')), ''), coalesce(p_received_on, current_date),
    now(), 0, p_amount, p_actor
  ) returning * into v_pay;

  v_inv := public.recompute_invoice_payments(p_invoice_id);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'payment', v_pay.id, 'payment.recorded_offline', p_actor,
          jsonb_build_object('invoice', v_inv.number_text, 'method', p_method, 'amount_cents', p_amount,
                             'reference', v_pay.reference, 'invoice_status_after', v_inv.status));
  return v_pay;
end;
$fn$;

-- A refund of an OFFLINE payment (money handed back outside Stripe). Stripe
-- refunds are created through the API and land through the webhook instead.
create or replace function public.record_offline_refund(
  p_company_id uuid,
  p_payment_id uuid,
  p_actor      uuid,
  p_amount     integer,
  p_reason     text
) returns public.payment
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_pay public.payment;
begin
  select * into v_pay from public.payment where id = p_payment_id and company_id = p_company_id for update;
  if not found then raise exception 'Payment not found.' using errcode = 'P0002'; end if;
  if v_pay.source <> 'offline' then
    raise exception 'Card and ACH refunds go through Stripe.' using errcode = '22000';
  end if;
  if v_pay.status <> 'succeeded' or p_amount <= 0 or p_amount > v_pay.amount_cents - v_pay.refunded_cents then
    raise exception 'Refund must be positive and no more than the unrefunded % of this payment.',
      v_pay.amount_cents - v_pay.refunded_cents using errcode = '23514';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A refund needs a reason.' using errcode = '22000';
  end if;

  perform 1 from public.invoice where id = v_pay.invoice_id for update;
  insert into public.payment_refund (company_id, payment_id, amount_cents, reason, status, created_by)
  values (p_company_id, p_payment_id, p_amount, btrim(p_reason), 'succeeded', p_actor);
  update public.payment set refunded_cents = refunded_cents + p_amount where id = p_payment_id
  returning * into v_pay;
  perform public.recompute_invoice_payments(v_pay.invoice_id);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'payment', p_payment_id, 'payment.refunded_offline', p_actor,
          jsonb_build_object('amount_cents', p_amount, 'reason', btrim(p_reason)));
  return v_pay;
end;
$fn$;

-- record_document: link a receipt to its payment.
create or replace function public.record_document(
  p_company_id   uuid,
  p_kind         public.document_kind,
  p_related_id   uuid,
  p_version      integer,
  p_number       integer,
  p_storage_path text,
  p_sha256       text,
  p_byte_size    integer,
  p_actor        uuid default null
) returns public.document
  language plpgsql
  security definer
  set search_path = public
as $fn$
declare
  v_document public.document;
begin
  insert into public.document (
    company_id, kind, related_id, version, number, number_text,
    storage_path, sha256, byte_size, generated_by
  ) values (
    p_company_id, p_kind, p_related_id, p_version, p_number,
    public.document_number_text(p_kind, p_number),
    p_storage_path, p_sha256, p_byte_size, p_actor
  )
  returning * into v_document;

  if p_kind = 'estimate' then
    update public.estimate set pdf_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and pdf_document_id is null;
  elsif p_kind = 'change_order' then
    update public.change_order set pdf_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and pdf_document_id is null;
  elsif p_kind in ('invoice', 'credit_note') then
    update public.invoice set pdf_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and pdf_document_id is null;
  elsif p_kind = 'receipt' then
    update public.payment set receipt_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and receipt_document_id is null;
  end if;

  return v_document;
end;
$fn$;

-- ─── grants ──────────────────────────────────────────────────────────────────
revoke execute on function public.recompute_invoice_payments(uuid) from public, anon, authenticated;
grant execute on function public.recompute_invoice_payments(uuid) to service_role;
revoke execute on function public.apply_stripe_payment_event(text, text, uuid, uuid, text, public.payment_method, public.payment_status, integer, integer, integer, integer, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_stripe_payment_event(text, text, uuid, uuid, text, public.payment_method, public.payment_status, integer, integer, integer, integer, text, text, text, text, jsonb) to service_role;
revoke execute on function public.record_offline_payment(uuid, uuid, uuid, public.payment_method, integer, text, date) from public, anon, authenticated;
grant execute on function public.record_offline_payment(uuid, uuid, uuid, public.payment_method, integer, text, date) to service_role;
revoke execute on function public.record_offline_refund(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.record_offline_refund(uuid, uuid, uuid, integer, text) to service_role;

-- purge_invoice now also clears payments, refunds and the receipt pointer path.
create or replace function public.purge_invoice(p_id uuid)
returns integer
language plpgsql
security invoker
as $fn$
declare
  v_purged integer;
begin
  perform set_config('papertrail.purging', p_id::text, true);
  delete from public.payment_refund where payment_id in (select id from public.payment where invoice_id = p_id);
  delete from public.payment where invoice_id = p_id;
  delete from public.invoice_reminder where invoice_id = p_id;
  delete from public.invoice where id = p_id;
  get diagnostics v_purged = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_purged;
end;
$fn$;
