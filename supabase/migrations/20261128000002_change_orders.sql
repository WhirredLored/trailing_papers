-- ══════════════════════════════════════════════════════════════════════════════
-- C12 — change orders
--
-- A change order is a signed delta against an APPROVED estimate. It carries:
--   * its own lines, which may be NEGATIVE (credits and deletions)
--   * a totals snapshot that may be negative
--   * the contract context frozen at issue — original contract, previously
--     approved changes, new contract total — so the document a client signs
--     says the same thing forever, however many later change orders land
--
-- Same lifecycle discipline as estimates (Law 3): editable only as a draft;
-- issued content is frozen by trigger; it can only become approved through a
-- signature. It goes through the C09–C11 machinery unchanged — record_document()
-- and record_signature() are extended below to know about the new kind.
-- ══════════════════════════════════════════════════════════════════════════════

create type public.change_order_status as enum ('draft', 'issued', 'approved', 'declined', 'void');

create type public.change_order_reason as enum (
  'client_request', 'site_condition', 'code_requirement',
  'hidden_damage', 'material_substitution', 'other'
);

create table public.change_order (
  id                      uuid primary key default gen_random_uuid(),
  company_id              uuid not null references public.company(id) on delete restrict,
  project_id              uuid not null references public.project(id) on delete restrict,
  -- The approved estimate this changes. Set by create_change_order(), which
  -- refuses a project with no approved estimate.
  estimate_id             uuid not null references public.estimate(id) on delete restrict,

  -- "Change Order #3" on this project. Allocated per project under a row lock.
  number                  integer not null check (number >= 1),

  status                  public.change_order_status not null default 'draft',
  reason                  public.change_order_reason not null default 'other',
  title                   text not null check (char_length(btrim(title)) between 1 and 200),
  description             text check (description is null or char_length(description) <= 5000),
  schedule_impact_days    integer not null default 0 check (schedule_impact_days between -365 and 365),

  -- Copied from the base estimate at creation; a change order is taxed like the
  -- contract it changes.
  tax_rate_bp             integer not null default 0 check (tax_rate_bp between 0 and 10000),

  -- Totals snapshot. Any sign: a credit change order is negative throughout.
  subtotal_cents          integer not null default 0,
  taxable_subtotal_cents  integer not null default 0,
  tax_cents               integer not null default 0,
  total_cents             integer not null default 0,

  -- Contract context, frozen by issue_change_order(). Null while a draft.
  original_contract_cents integer,
  prior_changes_cents     integer,
  new_contract_cents      integer,

  issued_at               timestamptz,
  voided_at               timestamptz,
  voided_by               uuid references auth.users(id),
  void_reason             text check (void_reason is null or char_length(void_reason) <= 1000),
  declined_at             timestamptz,

  pdf_document_id         uuid references public.document(id) on delete restrict,
  client_signature_id     uuid references public.signature(id) on delete restrict,

  -- Fast capture (C12 item 5): the jobsite photo and how the draft was started.
  capture_photo_path      text check (capture_photo_path is null or char_length(capture_photo_path) <= 500),
  captured_via            text not null default 'builder' check (captured_via in ('builder', 'fast_capture')),

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  created_by              uuid references auth.users(id),

  constraint change_order_number_unique unique (project_id, number),
  constraint change_order_issued_has_context check (
    status in ('draft') or (status = 'void' and issued_at is null)
    or (issued_at is not null and original_contract_cents is not null
        and prior_changes_cents is not null and new_contract_cents is not null)
  ),
  -- Approved means signed. There is no other path to approved.
  constraint change_order_approved_is_signed check (status <> 'approved' or client_signature_id is not null),
  constraint change_order_void_has_timestamp check (status <> 'void' or voided_at is not null)
);

create index change_order_company_idx on public.change_order (company_id);
create index change_order_project_idx on public.change_order (company_id, project_id, number);
create index change_order_status_idx on public.change_order (company_id, status);

create table public.change_order_line (
  id                uuid primary key default gen_random_uuid(),
  change_order_id   uuid not null references public.change_order(id) on delete cascade,
  company_id        uuid not null references public.company(id) on delete restrict,

  sort_order        integer not null default 0,
  kind              public.catalog_item_kind not null default 'material',
  catalog_item_id   uuid references public.catalog_item(id) on delete restrict,

  description       text not null check (char_length(description) between 1 and 500),
  quantity          numeric(12,4) not null default 1 check (quantity >= 0),
  unit              public.catalog_item_unit not null default 'ea',
  -- Signed, unlike estimate_line: a credit is a NEGATIVE unit price on a
  -- positive quantity ("remove 40 lin ft J-channel at -$1.45").
  unit_price_cents  integer not null default 0,
  unit_cost_cents   integer not null default 0,
  taxable           boolean not null default true,
  group_label       text check (group_label is null or char_length(group_label) <= 200),

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id)
);

create index change_order_line_parent_idx on public.change_order_line (change_order_id, sort_order);
create index change_order_line_company_idx on public.change_order_line (company_id);

alter table public.change_order enable row level security;
alter table public.change_order_line enable row level security;

create policy "change_order: members can read company change orders"
  on public.change_order for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "change_order_line: members can read company lines"
  on public.change_order_line for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

-- No write policies: every write goes through the functions below via the
-- server, which is where totals are recomputed (Law 4) and state is locked (Law 5).

create trigger change_order_updated_at
  before update on public.change_order
  for each row execute function public.set_updated_at();
create trigger change_order_line_updated_at
  before update on public.change_order_line
  for each row execute function public.set_updated_at();

-- ─── immutability (Law 3) ────────────────────────────────────────────────────

create or replace function public.change_order_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.id::text then
      return OLD;
    end if;
    raise exception 'Change order % (#%) cannot be deleted; void it instead (Law 8).', OLD.id, OLD.number
      using errcode = '42501';
  end if;

  if NEW.company_id is distinct from OLD.company_id
  or NEW.project_id is distinct from OLD.project_id
  or NEW.estimate_id is distinct from OLD.estimate_id
  or NEW.number is distinct from OLD.number
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Change order % identity is immutable.', OLD.id using errcode = '42501';
  end if;

  if OLD.status = 'draft' then
    if NEW.status = 'issued'
       and coalesce(current_setting('papertrail.issuing', true), '') <> OLD.id::text then
      raise exception 'Change order % can only be issued through issue_change_order().', OLD.id
        using errcode = '42501';
    end if;
    if NEW.status not in ('draft', 'issued', 'void') then
      raise exception 'Illegal change order transition draft → %.', NEW.status using errcode = '42501';
    end if;
    return NEW;
  end if;

  -- Not a draft: the content and the frozen money are fixed.
  if NEW.reason is distinct from OLD.reason
  or NEW.title is distinct from OLD.title
  or NEW.description is distinct from OLD.description
  or NEW.schedule_impact_days is distinct from OLD.schedule_impact_days
  or NEW.tax_rate_bp is distinct from OLD.tax_rate_bp
  or NEW.subtotal_cents is distinct from OLD.subtotal_cents
  or NEW.taxable_subtotal_cents is distinct from OLD.taxable_subtotal_cents
  or NEW.tax_cents is distinct from OLD.tax_cents
  or NEW.total_cents is distinct from OLD.total_cents
  or NEW.original_contract_cents is distinct from OLD.original_contract_cents
  or NEW.prior_changes_cents is distinct from OLD.prior_changes_cents
  or NEW.new_contract_cents is distinct from OLD.new_contract_cents
  or NEW.issued_at is distinct from OLD.issued_at
  or NEW.capture_photo_path is distinct from OLD.capture_photo_path
  or NEW.captured_via is distinct from OLD.captured_via then
    raise exception 'Change order % (#%) was issued and is immutable (Law 3). Issue a new change order instead.',
      OLD.id, OLD.number using errcode = '42501';
  end if;

  if OLD.pdf_document_id is not null and NEW.pdf_document_id is distinct from OLD.pdf_document_id then
    raise exception 'Change order % already has its PDF snapshot.', OLD.id using errcode = '42501';
  end if;
  if OLD.client_signature_id is not null and NEW.client_signature_id is distinct from OLD.client_signature_id then
    raise exception 'Change order % signature reference is write-once.', OLD.id using errcode = '42501';
  end if;

  if NEW.status is distinct from OLD.status then
    if not (OLD.status = 'issued' and NEW.status in ('approved', 'declined', 'void')) then
      raise exception 'Illegal change order transition % → % on %.', OLD.status, NEW.status, OLD.id
        using errcode = '42501';
    end if;
  end if;

  return NEW;
end;
$fn$;

create trigger change_order_freeze
  before update or delete on public.change_order
  for each row execute function public.change_order_freeze();

create or replace function public.change_order_line_freeze()
returns trigger
language plpgsql
as $fn$
declare
  v_status public.change_order_status;
  v_parent uuid := coalesce(NEW.change_order_id, OLD.change_order_id);
begin
  select status into v_status from public.change_order where id = v_parent;
  -- Parent gone: this is the cascade from a purge; let it through.
  if v_status is not null and v_status <> 'draft' then
    raise exception 'Change order % is %; its lines are frozen (Law 3).', v_parent, v_status
      using errcode = '42501';
  end if;
  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$fn$;

create trigger change_order_line_freeze
  before insert or update or delete on public.change_order_line
  for each row execute function public.change_order_line_freeze();

-- ─── base estimate ───────────────────────────────────────────────────────────
-- The approved estimate a project's change orders are measured against: the
-- latest approved, non-retired version.
create or replace function public.project_base_estimate(p_company_id uuid, p_project_id uuid)
returns public.estimate
language sql
stable
security invoker
set search_path = public
as $$
  select * from public.estimate
  where company_id = p_company_id and project_id = p_project_id
    and status = 'approved' and deleted_at is null
  order by version desc
  limit 1
$$;

-- ─── create ──────────────────────────────────────────────────────────────────
create or replace function public.create_change_order(
  p_company_id    uuid,
  p_project_id    uuid,
  p_actor         uuid,
  p_title         text,
  p_reason        public.change_order_reason,
  p_description   text,
  p_captured_via  text,
  p_photo_path    text
) returns public.change_order
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_base   public.estimate;
  v_number integer;
  v_co     public.change_order;
begin
  -- Serializes numbering per project.
  perform 1 from public.project
  where id = p_project_id and company_id = p_company_id and deleted_at is null
  for update;
  if not found then
    raise exception 'Project % not found.', p_project_id using errcode = 'P0002';
  end if;

  v_base := public.project_base_estimate(p_company_id, p_project_id);
  if v_base.id is null then
    raise exception 'This project has no approved estimate yet. A change order changes an approved contract.'
      using errcode = '22000';
  end if;

  select coalesce(max(number), 0) + 1 into v_number
  from public.change_order where project_id = p_project_id;

  insert into public.change_order (
    company_id, project_id, estimate_id, number, title, reason, description,
    tax_rate_bp, captured_via, capture_photo_path, created_by
  ) values (
    p_company_id, p_project_id, v_base.id, v_number, btrim(p_title), coalesce(p_reason, 'other'),
    nullif(btrim(coalesce(p_description, '')), ''), v_base.tax_rate_bp,
    coalesce(p_captured_via, 'builder'), p_photo_path, p_actor
  ) returning * into v_co;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'change_order', v_co.id, 'change_order.created', p_actor,
          jsonb_build_object('number', v_number, 'project_id', p_project_id,
                             'estimate_id', v_base.id, 'captured_via', v_co.captured_via));
  return v_co;
end;
$fn$;

-- ─── save draft ──────────────────────────────────────────────────────────────
-- Fields, lines and totals in one transaction; totals come from the server's
-- recomputation over these exact lines (Law 4).
create or replace function public.save_change_order_draft(
  p_company_id uuid,
  p_id         uuid,
  p_actor      uuid,
  p_fields     jsonb,
  p_lines      jsonb,
  p_totals     jsonb
) returns public.change_order
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_co public.change_order;
  v_line jsonb;
  v_i integer := 0;
begin
  select * into v_co from public.change_order
  where id = p_id and company_id = p_company_id for update;
  if not found then raise exception 'Change order % not found.', p_id using errcode = 'P0002'; end if;
  if v_co.status <> 'draft' then
    raise exception 'Change order #% is % and can no longer be edited.', v_co.number, v_co.status
      using errcode = '42501';
  end if;

  update public.change_order set
    title = coalesce(nullif(btrim(p_fields->>'title'), ''), title),
    reason = coalesce((p_fields->>'reason')::public.change_order_reason, reason),
    description = case when p_fields ? 'description'
                       then nullif(btrim(coalesce(p_fields->>'description', '')), '')
                       else description end,
    schedule_impact_days = coalesce((p_fields->>'schedule_impact_days')::integer, schedule_impact_days),
    subtotal_cents = (p_totals->>'subtotalCents')::integer,
    taxable_subtotal_cents = (p_totals->>'taxableSubtotalCents')::integer,
    tax_cents = (p_totals->>'taxCents')::integer,
    total_cents = (p_totals->>'totalCents')::integer
  where id = p_id
  returning * into v_co;

  delete from public.change_order_line where change_order_id = p_id;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    insert into public.change_order_line (
      change_order_id, company_id, sort_order, kind, catalog_item_id, description,
      quantity, unit, unit_price_cents, unit_cost_cents, taxable, group_label, created_by
    ) values (
      p_id, p_company_id, v_i,
      coalesce((v_line->>'kind')::public.catalog_item_kind, 'material'),
      nullif(v_line->>'catalog_item_id', '')::uuid,
      v_line->>'description',
      (v_line->>'quantity')::numeric,
      coalesce((v_line->>'unit')::public.catalog_item_unit, 'ea'),
      (v_line->>'unit_price_cents')::integer,
      coalesce((v_line->>'unit_cost_cents')::integer, 0),
      coalesce((v_line->>'taxable')::boolean, true),
      nullif(btrim(coalesce(v_line->>'group_label', '')), ''),
      p_actor
    );
    v_i := v_i + 1;
  end loop;

  return v_co;
end;
$fn$;

-- ─── issue ───────────────────────────────────────────────────────────────────
-- Freezes the change order and the contract context it will be signed against.
-- The project row is locked so two change orders issued at once cannot both
-- read the same "previously approved" figure and disagree about it later.
create or replace function public.issue_change_order(
  p_company_id uuid,
  p_id         uuid,
  p_actor      uuid,
  p_totals     jsonb
) returns public.change_order
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_co    public.change_order;
  v_base  public.estimate;
  v_prior bigint;
begin
  select * into v_co from public.change_order
  where id = p_id and company_id = p_company_id for update;
  if not found then raise exception 'Change order % not found.', p_id using errcode = 'P0002'; end if;
  if v_co.status <> 'draft' then
    raise exception 'Change order #% is already %.', v_co.number, v_co.status using errcode = '22000';
  end if;
  if not exists (select 1 from public.change_order_line where change_order_id = p_id) then
    raise exception 'Add at least one line before issuing change order #%.', v_co.number using errcode = '22000';
  end if;

  perform 1 from public.project where id = v_co.project_id for update;

  select * into v_base from public.estimate where id = v_co.estimate_id;
  if v_base.status <> 'approved' or v_base.deleted_at is not null then
    raise exception 'The estimate this change order is based on is no longer the approved contract (%).', v_base.status
      using errcode = '22000';
  end if;

  select coalesce(sum(total_cents), 0) into v_prior
  from public.change_order
  where project_id = v_co.project_id and status = 'approved' and id <> p_id;

  perform set_config('papertrail.issuing', p_id::text, true);

  update public.change_order set
    status = 'issued',
    issued_at = now(),
    subtotal_cents = (p_totals->>'subtotalCents')::integer,
    taxable_subtotal_cents = (p_totals->>'taxableSubtotalCents')::integer,
    tax_cents = (p_totals->>'taxCents')::integer,
    total_cents = (p_totals->>'totalCents')::integer,
    original_contract_cents = v_base.total_cents,
    prior_changes_cents = v_prior,
    new_contract_cents = v_base.total_cents + v_prior + (p_totals->>'totalCents')::integer
  where id = p_id
  returning * into v_co;

  perform set_config('papertrail.issuing', '', true);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'change_order', p_id, 'change_order.issued', p_actor,
          jsonb_build_object('number', v_co.number, 'total_cents', v_co.total_cents,
                             'original_contract_cents', v_co.original_contract_cents,
                             'prior_changes_cents', v_co.prior_changes_cents,
                             'new_contract_cents', v_co.new_contract_cents));
  return v_co;
end;
$fn$;

-- ─── void / decline ──────────────────────────────────────────────────────────
create or replace function public.close_change_order(
  p_company_id uuid,
  p_id         uuid,
  p_actor      uuid,
  p_status     public.change_order_status,
  p_reason     text
) returns public.change_order
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_co public.change_order;
begin
  if p_status not in ('void', 'declined') then
    raise exception 'close_change_order only voids or declines.' using errcode = '22000';
  end if;
  select * into v_co from public.change_order
  where id = p_id and company_id = p_company_id for update;
  if not found then raise exception 'Change order % not found.', p_id using errcode = 'P0002'; end if;
  if p_status = 'declined' and v_co.status <> 'issued' then
    raise exception 'Only an issued change order can be declined.' using errcode = '22000';
  end if;
  if v_co.status not in ('draft', 'issued') then
    raise exception 'Change order #% is % and cannot be %.', v_co.number, v_co.status, p_status using errcode = '22000';
  end if;

  update public.change_order set
    status = p_status,
    voided_at = case when p_status = 'void' then now() else voided_at end,
    voided_by = case when p_status = 'void' then p_actor else voided_by end,
    declined_at = case when p_status = 'declined' then now() else declined_at end,
    void_reason = nullif(btrim(coalesce(p_reason, '')), '')
  where id = p_id
  returning * into v_co;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'change_order', p_id, 'change_order.' || p_status::text, p_actor,
          jsonb_build_object('number', v_co.number, 'reason', v_co.void_reason));
  return v_co;
end;
$fn$;

-- ─── record_document: link a change order's PDF snapshot ─────────────────────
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
    update public.estimate
    set pdf_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and pdf_document_id is null;
  elsif p_kind = 'change_order' then
    update public.change_order
    set pdf_document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and pdf_document_id is null;
  end if;

  return v_document;
end;
$fn$;

-- ─── record_signature: a signed change order becomes approved ────────────────
-- Identical to C11's version except for the change_order branches.
create or replace function public.record_signature(
  p_company_id            uuid,
  p_document_id           uuid,
  p_share_link_id         uuid,
  p_signer_user_id        uuid,
  p_signer_name           text,
  p_signer_email          text,
  p_signer_role           public.signer_role,
  p_method                public.signature_method,
  p_signature_image_path  text,
  p_typed_name            text,
  p_ip                    inet,
  p_user_agent            text,
  p_consent_version       text,
  p_consent_accepted_at   timestamptz,
  p_intent_version        text,
  p_document_sha256       text,
  p_audit_json            jsonb
) returns public.signature
  language plpgsql
  security invoker
  set search_path = public
as $fn$
declare
  v_document  public.document;
  v_estimate  public.estimate;
  v_co        public.change_order;
  v_link      public.share_link;
  v_signature public.signature;
  v_project_status public.project_status;
begin
  select * into v_document
  from public.document
  where id = p_document_id and company_id = p_company_id
  for share;

  if not found then
    raise exception 'Document % not found.', p_document_id using errcode = 'P0002';
  end if;

  if p_document_sha256 is distinct from v_document.sha256 then
    raise exception
      'Document % hash mismatch: recorded %, presented %. Refusing to sign.',
      v_document.number_text, v_document.sha256, p_document_sha256
      using errcode = '22000';
  end if;

  if p_signer_role = 'client' then
    select * into v_link
    from public.share_link
    where id = p_share_link_id and company_id = p_company_id;

    if not found or v_link.document_id <> p_document_id then
      raise exception 'Share link does not authorize signing this document.' using errcode = '42501';
    end if;
    if v_link.revoked_at is not null then
      raise exception 'Share link was revoked; it can no longer be used to sign.' using errcode = '42501';
    end if;
    if v_link.expires_at <= now() then
      raise exception 'Share link has expired; it can no longer be used to sign.' using errcode = '42501';
    end if;
  else
    if not exists (
      select 1 from public.signature
      where document_id = p_document_id and signer_role = 'client'
    ) then
      raise exception 'Countersignature requires the client signature first.' using errcode = '22000';
    end if;
  end if;

  if v_document.kind = 'estimate' then
    select * into v_estimate
    from public.estimate
    where id = v_document.related_id and company_id = p_company_id
    for update;

    if not found or v_estimate.deleted_at is not null then
      raise exception 'Estimate for document % not found.', v_document.number_text using errcode = 'P0002';
    end if;

    if p_signer_role = 'client' then
      if v_estimate.status <> 'issued' then
        raise exception 'Estimate % is %; only an issued estimate can be signed.',
          v_document.number_text, v_estimate.status
          using errcode = '22000';
      end if;
      if v_estimate.expires_at is not null and v_estimate.expires_at <= now() then
        raise exception 'Estimate % expired on %; it can no longer be signed.',
          v_document.number_text, v_estimate.expires_at
          using errcode = '22000';
      end if;
    end if;
  elsif v_document.kind = 'change_order' then
    select * into v_co
    from public.change_order
    where id = v_document.related_id and company_id = p_company_id
    for update;

    if not found then
      raise exception 'Change order for document % not found.', v_document.number_text using errcode = 'P0002';
    end if;
    if p_signer_role = 'client' and v_co.status <> 'issued' then
      raise exception 'Change order #% is %; only an issued change order can be signed.',
        v_co.number, v_co.status
        using errcode = '22000';
    end if;
  else
    raise exception 'Documents of kind % are not signed online.', v_document.kind using errcode = '22000';
  end if;

  insert into public.signature (
    company_id, document_id, share_link_id, signer_user_id,
    signer_name, signer_email, signer_role, method,
    signature_image_path, typed_name, ip, user_agent,
    consent_shown_version, consent_accepted_at, intent_statement_version,
    document_sha256, audit_json
  ) values (
    p_company_id, p_document_id,
    case when p_signer_role = 'client' then p_share_link_id else null end,
    case when p_signer_role = 'contractor' then p_signer_user_id else null end,
    btrim(p_signer_name), lower(btrim(p_signer_email)), p_signer_role, p_method,
    p_signature_image_path, p_typed_name, p_ip, left(p_user_agent, 1000),
    p_consent_version, p_consent_accepted_at, p_intent_version,
    v_document.sha256, coalesce(p_audit_json, '{}'::jsonb)
  )
  returning * into v_signature;

  insert into public.audit_event (
    company_id, entity_type, entity_id, action, actor_user_id, actor_label,
    share_link_id, ip, user_agent, detail
  ) values (
    p_company_id, 'signature', v_signature.id,
    case when p_signer_role = 'client' then 'signature.signed' else 'signature.countersigned' end,
    v_signature.signer_user_id, v_signature.signer_name, v_signature.share_link_id,
    p_ip, left(p_user_agent, 1000),
    jsonb_build_object(
      'document_id', p_document_id,
      'document_number', v_document.number_text,
      'document_sha256', v_document.sha256,
      'signer_role', p_signer_role,
      'method', p_method
    )
  );

  if v_document.kind = 'estimate' and p_signer_role = 'client' then
    update public.estimate set status = 'approved' where id = v_estimate.id;

    insert into public.audit_event (
      company_id, entity_type, entity_id, action, actor_label, share_link_id, detail
    ) values (
      p_company_id, 'estimate', v_estimate.id, 'estimate.approved',
      v_signature.signer_name, v_signature.share_link_id,
      jsonb_build_object('from', 'issued', 'to', 'approved', 'signature_id', v_signature.id)
    );

    select status into v_project_status
    from public.project
    where id = v_estimate.project_id and company_id = p_company_id
    for update;

    if v_project_status in ('lead', 'estimating') then
      update public.project set status = 'approved' where id = v_estimate.project_id;

      insert into public.audit_event (
        company_id, entity_type, entity_id, action, actor_label, share_link_id, detail
      ) values (
        p_company_id, 'project', v_estimate.project_id, 'project.status_changed',
        v_signature.signer_name, v_signature.share_link_id,
        jsonb_build_object('from', v_project_status, 'to', 'approved', 'signature_id', v_signature.id)
      );
    end if;
  end if;

  if v_document.kind = 'change_order' and p_signer_role = 'client' then
    update public.change_order
    set status = 'approved', client_signature_id = v_signature.id
    where id = v_co.id;

    insert into public.audit_event (
      company_id, entity_type, entity_id, action, actor_label, share_link_id, detail
    ) values (
      p_company_id, 'change_order', v_co.id, 'change_order.approved',
      v_signature.signer_name, v_signature.share_link_id,
      jsonb_build_object('number', v_co.number, 'total_cents', v_co.total_cents,
                         'new_contract_cents', v_co.new_contract_cents, 'signature_id', v_signature.id)
    );
  end if;

  return v_signature;
end;
$fn$;

-- ─── grants ──────────────────────────────────────────────────────────────────
revoke execute on function public.create_change_order(uuid, uuid, uuid, text, public.change_order_reason, text, text, text) from public, anon, authenticated;
grant execute on function public.create_change_order(uuid, uuid, uuid, text, public.change_order_reason, text, text, text) to service_role;
revoke execute on function public.save_change_order_draft(uuid, uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_change_order_draft(uuid, uuid, uuid, jsonb, jsonb, jsonb) to service_role;
revoke execute on function public.issue_change_order(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.issue_change_order(uuid, uuid, uuid, jsonb) to service_role;
revoke execute on function public.close_change_order(uuid, uuid, uuid, public.change_order_status, text) from public, anon, authenticated;
grant execute on function public.close_change_order(uuid, uuid, uuid, public.change_order_status, text) to service_role;

-- ─── purge (test teardown only) ──────────────────────────────────────────────
create or replace function public.purge_change_order(p_id uuid)
returns integer
language plpgsql
security invoker
as $fn$
declare
  v_purged integer;
begin
  perform set_config('papertrail.purging', p_id::text, true);
  delete from public.change_order where id = p_id;
  get diagnostics v_purged = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_purged;
end;
$fn$;

revoke execute on function public.purge_change_order(uuid) from public, anon, authenticated;
grant execute on function public.purge_change_order(uuid) to service_role;

-- ─── fast-capture photos ─────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('change-order-photos', 'change-order-photos', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "change-order-photos: company members can read their photos"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'change-order-photos'
    and (storage.foldername(name))[1] = (select public.auth_company_id())::text
  );
