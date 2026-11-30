-- ══════════════════════════════════════════════════════════════════════════════
-- C13 — invoices: deposit, progress, final, standalone; credit notes; reminders
--
-- The money rule this file exists to enforce, in the database and not the UI:
--
--     billed to date on the contract  ≤  contract total
--     contract total = approved estimate + approved change orders
--
-- issue_invoice() checks it under a lock on the project row, so two invoices
-- issued at once cannot each see room the other is about to use. A final
-- invoice must close the contract to the cent.
--
-- Amounts on invoices are slices of the CONTRACT TOTAL, which already includes
-- tax. Each line also carries its share of the contract's tax so the invoice
-- can disclose "includes $X sales tax"; the final invoice takes whatever tax is
-- left, so the tax portions across a project also sum exactly.
--
-- Immutable once issued (Law 3). Corrections are a void (nothing paid, nothing
-- credited) or a credit note — never an edit. Numbers are allocated at ISSUE
-- from the C09 counter, so a discarded draft never burns one and an issued
-- number is never reused.
-- ══════════════════════════════════════════════════════════════════════════════

create type public.invoice_kind as enum ('deposit', 'progress', 'final', 'standalone', 'credit_note');
create type public.invoice_status as enum ('draft', 'issued', 'partially_paid', 'paid', 'void', 'written_off');

create table public.invoice (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references public.company(id) on delete restrict,
  project_id           uuid not null references public.project(id) on delete restrict,
  -- The approved estimate the contract was measured against when drafted.
  estimate_id          uuid references public.estimate(id) on delete restrict,
  kind                 public.invoice_kind not null,
  status               public.invoice_status not null default 'draft',

  number               integer check (number is null or number >= 1),
  number_text          text check (number_text is null or char_length(number_text) between 3 and 40),

  -- Credit notes only: the invoice being credited.
  credits_invoice_id   uuid references public.invoice(id) on delete restrict,

  title                text not null check (char_length(btrim(title)) between 1 and 200),
  issue_date           date,
  due_date             date,
  terms                text check (terms is null or char_length(terms) <= 2000),
  notes                text check (notes is null or char_length(notes) <= 5000),

  -- Snapshot, written from the lines by the functions below. total is tax-inclusive.
  subtotal_cents       integer not null default 0,
  tax_portion_cents    integer not null default 0,
  total_cents          integer not null default 0,

  amount_paid_cents    integer not null default 0 check (amount_paid_cents >= 0),
  credited_cents       integer not null default 0 check (credited_cents >= 0),
  balance_cents        integer generated always as (total_cents - amount_paid_cents - credited_cents) stored,

  -- Frozen at issue for contract invoices: what the contract was and what had
  -- been billed against it before this one.
  contract_total_cents integer,
  billed_before_cents  integer,

  issued_at            timestamptz,
  voided_at            timestamptz,
  voided_by            uuid references auth.users(id),
  void_reason          text check (void_reason is null or char_length(void_reason) <= 1000),
  written_off_at       timestamptz,
  written_off_by       uuid references auth.users(id),
  write_off_reason     text check (write_off_reason is null or char_length(write_off_reason) <= 1000),
  last_reminded_at     timestamptz,

  pdf_document_id      uuid references public.document(id) on delete restrict,

  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  created_by           uuid references auth.users(id),

  constraint invoice_number_text_unique unique (company_id, number_text),
  constraint invoice_credit_note_shape check (
    (kind = 'credit_note' and credits_invoice_id is not null and total_cents <= 0)
    or (kind <> 'credit_note' and credits_invoice_id is null and total_cents >= 0)
  ),
  constraint invoice_issued_shape check (
    status = 'draft'
    or (number is not null and number_text is not null and issued_at is not null
        and issue_date is not null and due_date is not null)
  ),
  constraint invoice_due_after_issue check (due_date is null or issue_date is null or due_date >= issue_date),
  constraint invoice_void_has_reason check (status <> 'void' or (voided_at is not null and void_reason is not null)),
  constraint invoice_writeoff_has_reason check (
    status <> 'written_off' or (written_off_at is not null and write_off_reason is not null)
  )
);

create index invoice_company_idx on public.invoice (company_id, status);
create index invoice_project_idx on public.invoice (company_id, project_id);
create index invoice_due_idx on public.invoice (company_id, due_date) where status in ('issued', 'partially_paid');

create table public.invoice_line (
  id                uuid primary key default gen_random_uuid(),
  invoice_id        uuid not null references public.invoice(id) on delete cascade,
  company_id        uuid not null references public.company(id) on delete restrict,
  sort_order        integer not null default 0,
  description       text not null check (char_length(description) between 1 and 500),
  -- What this line bills against: 'group:<label>', 'co:<id>', 'eline:<id>',
  -- 'coline:<id>', 'deposit', 'final', 'adjustment'. Lets progress billing
  -- know what has already been billed per group.
  source_key        text check (source_key is null or char_length(source_key) <= 300),
  -- Cumulative percent complete a progress line was billed to (0–100).
  percent_complete  numeric(7,4) check (percent_complete is null or percent_complete between 0 and 100),
  amount_cents      integer not null,
  tax_portion_cents integer not null default 0,
  created_at        timestamptz not null default now()
);

create index invoice_line_parent_idx on public.invoice_line (invoice_id, sort_order);
create index invoice_line_company_idx on public.invoice_line (company_id);

create table public.invoice_reminder (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.company(id) on delete restrict,
  invoice_id   uuid not null references public.invoice(id) on delete restrict,
  sent_at      timestamptz not null default now(),
  sent_by      uuid references auth.users(id),
  channel      text not null check (channel in ('email', 'logged')),
  recipients   text[] not null default '{}',
  outcome      text not null check (outcome in ('sent', 'failed', 'not_configured', 'logged')),
  message      text check (message is null or char_length(message) <= 5000),
  provider_id  text,
  error        text check (error is null or char_length(error) <= 1000)
);

create index invoice_reminder_invoice_idx on public.invoice_reminder (invoice_id, sent_at desc);
create index invoice_reminder_company_idx on public.invoice_reminder (company_id);

alter table public.invoice enable row level security;
alter table public.invoice_line enable row level security;
alter table public.invoice_reminder enable row level security;

create policy "invoice: members can read company invoices"
  on public.invoice for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "invoice_line: members can read company lines"
  on public.invoice_line for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "invoice_reminder: members can read company reminders"
  on public.invoice_reminder for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create trigger invoice_updated_at
  before update on public.invoice
  for each row execute function public.set_updated_at();

-- ─── immutability ────────────────────────────────────────────────────────────

create or replace function public.invoice_freeze()
returns trigger
language plpgsql
as $fn$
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
  -- Computed here: a stored generated column is not yet recalculated in a BEFORE trigger.
  if NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents < 0 then
    raise exception 'Invoice % would be over-credited or over-paid (balance %).', OLD.number_text,
      NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents
      using errcode = '23514';
  end if;

  if NEW.status is distinct from OLD.status then
    if not (
         (OLD.status = 'issued' and NEW.status in ('partially_paid', 'paid', 'void', 'written_off'))
      or (OLD.status = 'partially_paid' and NEW.status in ('paid', 'written_off'))
    ) then
      raise exception 'Illegal invoice transition % → % on %.', OLD.status, NEW.status, OLD.number_text
        using errcode = '42501';
    end if;
  end if;
  return NEW;
end;
$fn$;

create trigger invoice_freeze
  before update or delete on public.invoice
  for each row execute function public.invoice_freeze();

create or replace function public.invoice_line_freeze()
returns trigger
language plpgsql
as $fn$
declare
  v_status public.invoice_status;
begin
  select status into v_status from public.invoice where id = coalesce(NEW.invoice_id, OLD.invoice_id);
  if v_status is not null and v_status <> 'draft' then
    raise exception 'Invoice lines are frozen once the invoice is issued (Law 3).' using errcode = '42501';
  end if;
  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$fn$;

create trigger invoice_line_freeze
  before insert or update or delete on public.invoice_line
  for each row execute function public.invoice_line_freeze();

create or replace function public.invoice_reminder_guard()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE'
     and coalesce(current_setting('papertrail.purging', true), '') = OLD.invoice_id::text then
    return OLD;
  end if;
  raise exception 'Reminder history is evidence and cannot be changed (Law 8).' using errcode = '42501';
end;
$fn$;

create trigger invoice_reminder_guard
  before update or delete on public.invoice_reminder
  for each row execute function public.invoice_reminder_guard();

-- ─── contract position ───────────────────────────────────────────────────────
-- Contract invoices are deposit/progress/final. Billed = their totals less any
-- credit notes against them, for every one that was ever issued and not voided.
create or replace function public.project_billing_position(p_company_id uuid, p_project_id uuid)
returns table (
  contract_total_cents bigint,
  contract_tax_cents   bigint,
  billed_cents         bigint,
  billed_tax_cents     bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with base as (
    select * from public.project_base_estimate(p_company_id, p_project_id)
  ), cos as (
    select coalesce(sum(total_cents), 0) as total, coalesce(sum(tax_cents), 0) as tax
    from public.change_order
    where company_id = p_company_id and project_id = p_project_id and status = 'approved'
  ), billed as (
    select coalesce(sum(i.total_cents - i.credited_cents), 0) as total,
           coalesce(sum(i.tax_portion_cents), 0) as tax
    from public.invoice i
    where i.company_id = p_company_id and i.project_id = p_project_id
      and i.kind in ('deposit', 'progress', 'final')
      and i.status in ('issued', 'partially_paid', 'paid', 'written_off')
  )
  select (select total_cents from base) + cos.total,
         (select tax_cents from base) + cos.tax,
         billed.total,
         billed.tax
  from cos, billed
$$;

-- ─── create a draft ──────────────────────────────────────────────────────────
-- Totals are summed from the lines here, in the database. Lines arrive computed
-- by the server (lib/invoice-server.ts); they are never trusted from a browser.
create or replace function public.create_invoice_draft(
  p_company_id         uuid,
  p_project_id         uuid,
  p_actor              uuid,
  p_kind               public.invoice_kind,
  p_estimate_id        uuid,
  p_credits_invoice_id uuid,
  p_title              text,
  p_terms              text,
  p_notes              text,
  p_lines              jsonb
) returns public.invoice
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_inv  public.invoice;
  v_line jsonb;
  v_i    integer := 0;
begin
  perform 1 from public.project
  where id = p_project_id and company_id = p_company_id and deleted_at is null;
  if not found then raise exception 'Project % not found.', p_project_id using errcode = 'P0002'; end if;

  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    raise exception 'An invoice needs at least one line.' using errcode = '22000';
  end if;

  insert into public.invoice (
    company_id, project_id, estimate_id, kind, credits_invoice_id, title, terms, notes,
    subtotal_cents, tax_portion_cents, total_cents, created_by
  ) values (
    p_company_id, p_project_id, p_estimate_id, p_kind, p_credits_invoice_id, btrim(p_title),
    nullif(btrim(coalesce(p_terms, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
    0, 0, 0, p_actor
  ) returning * into v_inv;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    insert into public.invoice_line (
      invoice_id, company_id, sort_order, description, source_key, percent_complete,
      amount_cents, tax_portion_cents
    ) values (
      v_inv.id, p_company_id, v_i, v_line->>'description', v_line->>'source_key',
      (v_line->>'percent_complete')::numeric,
      (v_line->>'amount_cents')::integer, coalesce((v_line->>'tax_portion_cents')::integer, 0)
    );
    v_i := v_i + 1;
  end loop;

  update public.invoice i set
    total_cents = s.total, tax_portion_cents = s.tax, subtotal_cents = s.total - s.tax
  from (
    select coalesce(sum(amount_cents), 0) as total, coalesce(sum(tax_portion_cents), 0) as tax
    from public.invoice_line where invoice_id = v_inv.id
  ) s
  where i.id = v_inv.id
  returning i.* into v_inv;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'invoice', v_inv.id, 'invoice.drafted', p_actor,
          jsonb_build_object('kind', p_kind, 'total_cents', v_inv.total_cents, 'project_id', p_project_id));
  return v_inv;
end;
$fn$;

-- ─── issue — the over-billing guard lives here ───────────────────────────────
create or replace function public.issue_invoice(
  p_company_id uuid,
  p_id         uuid,
  p_actor      uuid,
  p_issue_date date,
  p_due_date   date
) returns public.invoice
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_inv    public.invoice;
  v_target public.invoice;
  v_pos    record;
  v_contract bigint;
  v_billed   bigint;
  v_number integer;
  v_doc_kind public.document_kind;
begin
  select * into v_inv from public.invoice where id = p_id and company_id = p_company_id for update;
  if not found then raise exception 'Invoice % not found.', p_id using errcode = 'P0002'; end if;
  if v_inv.status <> 'draft' then
    raise exception 'Invoice is already %.', v_inv.status using errcode = '22000';
  end if;
  if not exists (select 1 from public.invoice_line where invoice_id = p_id) then
    raise exception 'An invoice needs at least one line.' using errcode = '22000';
  end if;
  if p_issue_date is null or p_due_date is null or p_due_date < p_issue_date then
    raise exception 'Issue and due dates are required, and the due date cannot precede the issue date.'
      using errcode = '22000';
  end if;

  -- Serializes every billing decision on this project.
  perform 1 from public.project where id = v_inv.project_id for update;

  if v_inv.kind in ('deposit', 'progress', 'final') then
    if v_inv.total_cents <= 0 then
      raise exception 'A % invoice must bill a positive amount.', v_inv.kind using errcode = '22000';
    end if;

    select * into v_pos from public.project_billing_position(p_company_id, v_inv.project_id);
    v_contract := v_pos.contract_total_cents;
    v_billed := v_pos.billed_cents;
    if v_pos.contract_total_cents is null then
      raise exception 'This project has no approved estimate, so there is no contract to bill against.'
        using errcode = '22000';
    end if;

    if v_pos.billed_cents + v_inv.total_cents > v_pos.contract_total_cents then
      raise exception
        'Over-billing refused: % already billed + % on this invoice = % exceeds the contract total of % (approved estimate + approved change orders).',
        v_pos.billed_cents, v_inv.total_cents, v_pos.billed_cents + v_inv.total_cents, v_pos.contract_total_cents
        using errcode = '23514';
    end if;

    if v_inv.kind = 'final' and v_pos.billed_cents + v_inv.total_cents <> v_pos.contract_total_cents then
      raise exception
        'A final invoice must bring billing exactly to the contract total: % billed + % ≠ %. Regenerate it.',
        v_pos.billed_cents, v_inv.total_cents, v_pos.contract_total_cents
        using errcode = '22000';
    end if;
  elsif v_inv.kind = 'credit_note' then
    select * into v_target from public.invoice
    where id = v_inv.credits_invoice_id and company_id = p_company_id for update;
    if not found then raise exception 'The invoice being credited was not found.' using errcode = 'P0002'; end if;
    if v_target.status not in ('issued', 'partially_paid') then
      raise exception 'Only an open invoice can be credited (% is %).', v_target.number_text, v_target.status
        using errcode = '22000';
    end if;
    if -v_inv.total_cents > v_target.balance_cents then
      raise exception 'Credit of % exceeds the % balance of %.', -v_inv.total_cents, v_target.number_text,
        v_target.balance_cents using errcode = '23514';
    end if;
    if v_inv.total_cents = 0 then
      raise exception 'A credit note must credit something.' using errcode = '22000';
    end if;
    update public.invoice set credited_cents = credited_cents - v_inv.total_cents where id = v_target.id;
  end if;

  v_doc_kind := case when v_inv.kind = 'credit_note' then 'credit_note'::public.document_kind
                     else 'invoice'::public.document_kind end;
  v_number := public.allocate_document_number(p_company_id, v_doc_kind);

  perform set_config('papertrail.issuing', p_id::text, true);
  update public.invoice set
    status = 'issued',
    number = v_number,
    number_text = public.document_number_text(v_doc_kind, v_number),
    issued_at = now(),
    issue_date = p_issue_date,
    due_date = p_due_date,
    contract_total_cents = v_contract,
    billed_before_cents = v_billed
  where id = p_id
  returning * into v_inv;
  perform set_config('papertrail.issuing', '', true);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'invoice', p_id, 'invoice.issued', p_actor,
          jsonb_build_object('number', v_inv.number_text, 'kind', v_inv.kind, 'total_cents', v_inv.total_cents,
                             'contract_total_cents', v_inv.contract_total_cents,
                             'billed_before_cents', v_inv.billed_before_cents,
                             'credits_invoice_id', v_inv.credits_invoice_id));
  return v_inv;
end;
$fn$;

-- ─── void / write off ────────────────────────────────────────────────────────
create or replace function public.close_invoice(
  p_company_id uuid,
  p_id         uuid,
  p_actor      uuid,
  p_status     public.invoice_status,
  p_reason     text
) returns public.invoice
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_inv public.invoice;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null then raise exception 'A reason is required.' using errcode = '22000'; end if;
  select * into v_inv from public.invoice where id = p_id and company_id = p_company_id for update;
  if not found then raise exception 'Invoice % not found.', p_id using errcode = 'P0002'; end if;

  if p_status = 'void' then
    if v_inv.status <> 'issued' or v_inv.amount_paid_cents <> 0 or v_inv.credited_cents <> 0 then
      raise exception 'Only an issued invoice with nothing paid or credited can be voided; issue a credit note instead.'
        using errcode = '22000';
    end if;
    if v_inv.kind = 'credit_note' then
      raise exception 'A credit note cannot be voided; issue a new invoice to reverse it.' using errcode = '22000';
    end if;
    update public.invoice set status = 'void', voided_at = now(), voided_by = p_actor, void_reason = v_reason
    where id = p_id returning * into v_inv;
  elsif p_status = 'written_off' then
    if v_inv.status not in ('issued', 'partially_paid') or v_inv.balance_cents <= 0 or v_inv.kind = 'credit_note' then
      raise exception 'Only an open invoice with a balance can be written off.' using errcode = '22000';
    end if;
    update public.invoice set status = 'written_off', written_off_at = now(), written_off_by = p_actor,
      write_off_reason = v_reason
    where id = p_id returning * into v_inv;
  else
    raise exception 'close_invoice only voids or writes off.' using errcode = '22000';
  end if;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'invoice', p_id, 'invoice.' || p_status::text, p_actor,
          jsonb_build_object('number', v_inv.number_text, 'reason', v_reason, 'balance_cents', v_inv.balance_cents));
  return v_inv;
end;
$fn$;

-- ─── numbering text and the document pointer ────────────────────────────────
create or replace function public.document_number_text(
  p_kind   public.document_kind,
  p_number integer
) returns text
  language sql
  immutable
as $$
  select case p_kind
           when 'estimate'      then 'EST'
           when 'change_order'  then 'CO'
           when 'invoice'       then 'INV'
           when 'signed_copy'   then 'SIG'
           when 'receipt'       then 'RCP'
           when 'credit_note'   then 'CN'
         end || '-' ||
         lpad(p_number::text, greatest(4, length(p_number::text)), '0')
$$;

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
  end if;

  return v_document;
end;
$fn$;

-- ─── grants ──────────────────────────────────────────────────────────────────
revoke execute on function public.create_invoice_draft(uuid, uuid, uuid, public.invoice_kind, uuid, uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_invoice_draft(uuid, uuid, uuid, public.invoice_kind, uuid, uuid, text, text, text, jsonb) to service_role;
revoke execute on function public.issue_invoice(uuid, uuid, uuid, date, date) from public, anon, authenticated;
grant execute on function public.issue_invoice(uuid, uuid, uuid, date, date) to service_role;
revoke execute on function public.close_invoice(uuid, uuid, uuid, public.invoice_status, text) from public, anon, authenticated;
grant execute on function public.close_invoice(uuid, uuid, uuid, public.invoice_status, text) to service_role;

-- ─── purge (test teardown only) ──────────────────────────────────────────────
create or replace function public.purge_invoice(p_id uuid)
returns integer
language plpgsql
security invoker
as $fn$
declare
  v_purged integer;
begin
  perform set_config('papertrail.purging', p_id::text, true);
  delete from public.invoice_reminder where invoice_id = p_id;
  delete from public.invoice where id = p_id;
  get diagnostics v_purged = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_purged;
end;
$fn$;

revoke execute on function public.purge_invoice(uuid) from public, anon, authenticated;
grant execute on function public.purge_invoice(uuid) to service_role;
