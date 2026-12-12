-- ══════════════════════════════════════════════════════════════════════════════
-- C17 — offline field capture and idempotent sync
--
-- Law 6: field capture works with zero signal and syncs later. Every queued
-- item carries a client-generated UUID that the server uses as its
-- idempotency key, so a retried sync never duplicates (Law 5):
--
--   photo            — photo.client_upload_id (C16)
--   photo_session    — the session's own id, generated on the phone
--   time_entry       — the entry's own id, generated on the phone
--   change_order     — change_order.client_capture_id (fast-capture drafts)
--   field writes     — sync_receipt (phase status/notes, session notes/weather)
--
-- Conflict policy: captured things (photos, sessions, time entries, drafts)
-- are append-only and never conflict. Mutable fields are last-write-wins by
-- the time the person made the change; each field carries its own change
-- time, and the losing value is written to the audit log either way, so
-- nothing is silently destroyed.
--
-- Signatures, issuing and payments are deliberately NOT here: they require
-- connectivity and are never queued.
-- ══════════════════════════════════════════════════════════════════════════════

-- ─── evidence that a record was captured without signal ─────────────────────
alter table public.photo_session add column captured_offline boolean not null default false;
alter table public.change_order add column captured_offline boolean not null default false;
alter table public.change_order add column client_capture_id uuid;
create unique index change_order_client_capture_key
  on public.change_order (company_id, client_capture_id) where client_capture_id is not null;

-- ─── per-field change times for last-write-wins ─────────────────────────────
alter table public.phase add column status_changed_at timestamptz;
alter table public.phase add column notes_changed_at timestamptz;
alter table public.photo_session add column notes_changed_at timestamptz;
alter table public.photo_session add column weather_changed_at timestamptz;

update public.phase set status_changed_at = updated_at, notes_changed_at = updated_at;
update public.photo_session set notes_changed_at = updated_at, weather_changed_at = updated_at;

-- An ordinary write stamps now(); apply_field_write() sets the person's own
-- change time explicitly, which this trigger leaves alone.
create or replace function public.phase_stamp_field_times()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'INSERT' then
    NEW.status_changed_at := coalesce(NEW.status_changed_at, now());
    NEW.notes_changed_at := coalesce(NEW.notes_changed_at, now());
    return NEW;
  end if;
  if NEW.status is distinct from OLD.status
     and NEW.status_changed_at is not distinct from OLD.status_changed_at then
    NEW.status_changed_at := now();
  end if;
  if NEW.notes is distinct from OLD.notes
     and NEW.notes_changed_at is not distinct from OLD.notes_changed_at then
    NEW.notes_changed_at := now();
  end if;
  return NEW;
end;
$fn$;

create trigger phase_stamp_field_times
  before insert or update on public.phase
  for each row execute function public.phase_stamp_field_times();

create or replace function public.photo_session_stamp_field_times()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'INSERT' then
    NEW.notes_changed_at := coalesce(NEW.notes_changed_at, NEW.started_at, now());
    NEW.weather_changed_at := coalesce(NEW.weather_changed_at, NEW.started_at, now());
    return NEW;
  end if;
  if NEW.notes is distinct from OLD.notes
     and NEW.notes_changed_at is not distinct from OLD.notes_changed_at then
    NEW.notes_changed_at := now();
  end if;
  if NEW.weather_note is distinct from OLD.weather_note
     and NEW.weather_changed_at is not distinct from OLD.weather_changed_at then
    NEW.weather_changed_at := now();
  end if;
  return NEW;
end;
$fn$;

create trigger photo_session_stamp_field_times
  before insert or update on public.photo_session
  for each row execute function public.photo_session_stamp_field_times();

-- The C16 guard, with captured_offline added to what a session cannot change.
create or replace function public.photo_session_guard()
returns trigger
language plpgsql
as $fn$
begin
  if NEW.company_id is distinct from OLD.company_id
  or NEW.project_id is distinct from OLD.project_id
  or NEW.phase_id is distinct from OLD.phase_id
  or NEW.kind is distinct from OLD.kind
  or NEW.started_at is distinct from OLD.started_at
  or NEW.captured_offline is distinct from OLD.captured_offline
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Photo session % is a record of where and when; start a new session instead.', OLD.id
      using errcode = '42501';
  end if;
  if OLD.deleted_at is not null and NEW.deleted_at is distinct from OLD.deleted_at then
    raise exception 'Photo session % was already deleted.', OLD.id using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

-- The C12 freeze, with the capture id and offline flag added to identity.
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
  or NEW.client_capture_id is distinct from OLD.client_capture_id
  or NEW.captured_offline is distinct from OLD.captured_offline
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

-- ─── sync_receipt: idempotency for queued field writes ──────────────────────
create table public.sync_receipt (
  company_id    uuid not null references public.company(id) on delete restrict,
  client_id     uuid not null,
  kind          text not null check (kind ~ '^[a-z_.]{1,60}$'),
  entity_id     uuid,
  outcome       text not null check (outcome in ('applied', 'superseded')),
  detail        jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  created_by    uuid references auth.users(id),
  primary key (company_id, client_id)
);

create index sync_receipt_company_idx on public.sync_receipt (company_id, created_at desc);

alter table public.sync_receipt enable row level security;
create policy "sync_receipt: members can read company receipts"
  on public.sync_receipt for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create or replace function public.sync_receipt_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' and coalesce(current_setting('papertrail.purging', true), '') = 'sync_receipt' then
    return OLD;
  end if;
  raise exception 'A sync receipt is a record of what was applied; it cannot change.' using errcode = '42501';
end;
$fn$;

create trigger sync_receipt_freeze
  before update or delete on public.sync_receipt
  for each row execute function public.sync_receipt_freeze();

-- ─── apply one queued field write, last-write-wins ──────────────────────────
-- p_changed_at is when the person made the change on their phone (clamped to
-- now: a fast phone clock cannot win the future). The write applies only if
-- it is newer than the field's current change time; either way the value that
-- lost is written to the audit log. A replay of the same client id returns the
-- first outcome and changes nothing.
create or replace function public.apply_field_write(
  p_company_id uuid,
  p_actor uuid,
  p_client_id uuid,
  p_entity text,
  p_entity_id uuid,
  p_field text,
  p_value text,
  p_changed_at timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_receipt public.sync_receipt;
  v_at timestamptz := least(coalesce(p_changed_at, now()), now());
  v_old text;
  v_old_at timestamptz;
  v_project uuid;
  v_outcome text;
  v_detail jsonb;
  v_value text := nullif(btrim(coalesce(p_value, '')), '');
begin
  select * into v_receipt from public.sync_receipt
   where company_id = p_company_id and client_id = p_client_id;
  if found then
    return jsonb_build_object('outcome', v_receipt.outcome, 'duplicate', true, 'detail', v_receipt.detail);
  end if;

  if p_entity = 'phase' then
    if p_field not in ('status', 'notes') then
      raise exception 'Field % cannot be written offline.', p_field using errcode = '22000';
    end if;
    select case when p_field = 'status' then status::text else notes end,
           case when p_field = 'status' then status_changed_at else notes_changed_at end,
           project_id
      into v_old, v_old_at, v_project
      from public.phase
     where id = p_entity_id and company_id = p_company_id and deleted_at is null
     for update;
    if not found then
      raise exception 'Phase not found.' using errcode = 'P0002';
    end if;
    if p_field = 'status' and (v_value is null or v_value not in ('not_started', 'in_progress', 'blocked', 'complete')) then
      raise exception 'Unknown status.' using errcode = '22000';
    end if;
    if p_field = 'notes' and char_length(coalesce(v_value, '')) > 5000 then
      raise exception 'Notes are limited to 5000 characters.' using errcode = '22000';
    end if;
  elsif p_entity = 'photo_session' then
    if p_field not in ('notes', 'weather_note') then
      raise exception 'Field % cannot be written offline.', p_field using errcode = '22000';
    end if;
    select case when p_field = 'notes' then notes else weather_note end,
           case when p_field = 'notes' then notes_changed_at else weather_changed_at end,
           project_id
      into v_old, v_old_at, v_project
      from public.photo_session
     where id = p_entity_id and company_id = p_company_id and deleted_at is null
     for update;
    if not found then
      raise exception 'Photo session not found.' using errcode = 'P0002';
    end if;
    if char_length(coalesce(v_value, '')) > (case when p_field = 'notes' then 5000 else 500 end) then
      raise exception 'That text is too long.' using errcode = '22000';
    end if;
  else
    raise exception 'Unknown entity %.', p_entity using errcode = '22000';
  end if;

  if v_old_at is null or v_at > v_old_at then
    if p_entity = 'phase' and p_field = 'status' then
      update public.phase set status = v_value::public.phase_status, status_changed_at = v_at
       where id = p_entity_id;
    elsif p_entity = 'phase' then
      update public.phase set notes = v_value, notes_changed_at = v_at where id = p_entity_id;
    elsif p_field = 'notes' then
      update public.photo_session set notes = v_value, notes_changed_at = v_at where id = p_entity_id;
    else
      update public.photo_session set weather_note = v_value, weather_changed_at = v_at where id = p_entity_id;
    end if;
    v_outcome := 'applied';
    v_detail := jsonb_build_object('field', p_field, 'value', v_value, 'replaced_value', v_old,
                                   'replaced_changed_at', v_old_at, 'changed_at', v_at,
                                   'client_id', p_client_id, 'project_id', v_project);
  else
    v_outcome := 'superseded';
    v_detail := jsonb_build_object('field', p_field, 'lost_value', v_value, 'kept_value', v_old,
                                   'kept_changed_at', v_old_at, 'changed_at', v_at,
                                   'client_id', p_client_id, 'project_id', v_project);
  end if;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, p_entity, p_entity_id,
          case when v_outcome = 'applied' then 'offline_write.applied' else 'offline_write.superseded' end,
          p_actor, v_detail);

  insert into public.sync_receipt (company_id, client_id, kind, entity_id, outcome, detail, created_by)
  values (p_company_id, p_client_id, p_entity || '.' || p_field, p_entity_id, v_outcome, v_detail, p_actor);

  return jsonb_build_object('outcome', v_outcome, 'duplicate', false, 'detail', v_detail);
end;
$fn$;

-- ─── fast-capture change order, idempotent on the phone's capture id ────────
-- Same as create_change_order(), plus: under the project lock, an existing
-- change order with this capture id is returned instead of a second one.
create or replace function public.create_change_order_capture(
  p_company_id    uuid,
  p_project_id    uuid,
  p_actor         uuid,
  p_title         text,
  p_description   text,
  p_photo_path    text,
  p_client_capture_id uuid,
  p_captured_offline  boolean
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
  perform 1 from public.project
  where id = p_project_id and company_id = p_company_id and deleted_at is null
  for update;
  if not found then
    raise exception 'Project % not found.', p_project_id using errcode = 'P0002';
  end if;

  select * into v_co from public.change_order
   where company_id = p_company_id and client_capture_id = p_client_capture_id;
  if found then
    if v_co.project_id <> p_project_id then
      raise exception 'That capture id belongs to another project.' using errcode = '22000';
    end if;
    return v_co;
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
    tax_rate_bp, captured_via, capture_photo_path, created_by, client_capture_id, captured_offline
  ) values (
    p_company_id, p_project_id, v_base.id, v_number, btrim(p_title), 'other',
    nullif(btrim(coalesce(p_description, '')), ''), v_base.tax_rate_bp,
    'fast_capture', p_photo_path, p_actor, p_client_capture_id, coalesce(p_captured_offline, false)
  ) returning * into v_co;

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'change_order', v_co.id, 'change_order.created', p_actor,
          jsonb_build_object('number', v_number, 'project_id', p_project_id,
                             'estimate_id', v_base.id, 'captured_via', 'fast_capture',
                             'captured_offline', coalesce(p_captured_offline, false),
                             'client_capture_id', p_client_capture_id));
  return v_co;
end;
$fn$;

-- ─── test teardown ──────────────────────────────────────────────────────────
create or replace function public.purge_sync_receipts(p_company_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_count integer;
begin
  perform set_config('papertrail.purging', 'sync_receipt', true);
  delete from public.sync_receipt where company_id = p_company_id;
  get diagnostics v_count = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_count;
end;
$fn$;

revoke execute on function public.apply_field_write(uuid, uuid, uuid, text, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_field_write(uuid, uuid, uuid, text, uuid, text, text, timestamptz) to service_role;
revoke execute on function public.create_change_order_capture(uuid, uuid, uuid, text, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.create_change_order_capture(uuid, uuid, uuid, text, text, text, uuid, boolean) to service_role;
revoke execute on function public.purge_sync_receipts(uuid) from public, anon, authenticated;
grant execute on function public.purge_sync_receipts(uuid) to service_role;
