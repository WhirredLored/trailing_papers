-- ══════════════════════════════════════════════════════════════════════════════
-- C15 — project phases, phase templates, and time entries
--
-- A phase is a stage of work on a project with an estimate to beat; a time
-- entry is an hour logged against one. The comparison of the two is the data
-- that makes the NEXT estimate accurate.
--
--   phase_template / phase_template_item — per-company, editable. Applying one
--       COPIES rows into `phase`; nothing links back, so a later template edit
--       can never rewrite a live project.
--   phase                — per project; carries estimated_hours.
--   phase_estimate_line  — which labor line of the project's approved estimate
--       counts toward which phase. A line belongs to at most one phase.
--   time_entry           — timer or manual. Overlap for the same person is
--       refused by an exclusion constraint, so a running timer (open range) and
--       "one running timer per user" are the same rule.
--
-- Tenancy: every table has company_id and a select policy keyed to the caller's
-- company (Law 1). There are no write policies: every write goes through the
-- server, which re-checks role and company (Law 2), and the read-then-write
-- paths (start/switch a timer, apply a template, assign lines) are functions
-- that lock what they read (Law 5).
-- ══════════════════════════════════════════════════════════════════════════════

create extension if not exists btree_gist with schema extensions;

create type public.phase_status as enum ('not_started', 'in_progress', 'blocked', 'complete');
create type public.time_entry_source as enum ('timer', 'manual');

-- ─── phase_template ──────────────────────────────────────────────────────────
create table public.phase_template (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.company(id) on delete restrict,
  name        text not null check (char_length(btrim(name)) between 1 and 200),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id),
  deleted_at  timestamptz,
  deleted_by  uuid references auth.users(id)
);

create index phase_template_company_idx on public.phase_template (company_id) where deleted_at is null;

create table public.phase_template_item (
  id           uuid primary key default gen_random_uuid(),
  template_id  uuid not null references public.phase_template(id) on delete cascade,
  company_id   uuid not null references public.company(id) on delete restrict,
  name         text not null check (char_length(btrim(name)) between 1 and 200),
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid references auth.users(id)
);

create index phase_template_item_template_idx on public.phase_template_item (template_id, sort_order);
create index phase_template_item_company_idx on public.phase_template_item (company_id);

-- ─── phase ───────────────────────────────────────────────────────────────────
create table public.phase (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.company(id) on delete restrict,
  project_id          uuid not null references public.project(id) on delete restrict,
  name                text not null check (char_length(btrim(name)) between 1 and 200),
  sort_order          integer not null default 0,
  status              public.phase_status not null default 'not_started',
  -- The estimate to beat. When any estimate line is assigned to the phase this
  -- is the sum of those lines' hours and is owned by
  -- set_phase_estimate_lines(); otherwise it is typed in by hand.
  estimated_hours     numeric(8,2) check (estimated_hours is null or estimated_hours >= 0),
  hours_from_estimate boolean not null default false,
  scheduled_date      date,
  completed_at        timestamptz,
  notes               text check (notes is null or char_length(notes) <= 5000),
  -- Provenance only: which template this was copied from. Not a link — the
  -- template may be edited or deleted and this phase stays as it was.
  source_template_id  uuid,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  created_by          uuid references auth.users(id),
  deleted_at          timestamptz,
  deleted_by          uuid references auth.users(id),

  -- Target of time_entry's composite key: an entry's phase is always on the
  -- entry's project and in the entry's company.
  constraint phase_id_project_company_key unique (id, project_id, company_id),
  constraint phase_complete_has_timestamp check ((status = 'complete') = (completed_at is not null))
);

create index phase_company_idx on public.phase (company_id);
create index phase_project_idx on public.phase (project_id, sort_order) where deleted_at is null;

-- completed_at follows status, so a client never has to send it and can never
-- send it wrong.
create or replace function public.phase_set_completed_at()
returns trigger
language plpgsql
as $fn$
begin
  if NEW.status = 'complete' then
    if TG_OP = 'INSERT' or OLD.status is distinct from 'complete' then
      NEW.completed_at := now();
    else
      NEW.completed_at := OLD.completed_at;
    end if;
  else
    NEW.completed_at := null;
  end if;
  if TG_OP = 'UPDATE' and (NEW.company_id is distinct from OLD.company_id
                           or NEW.project_id is distinct from OLD.project_id) then
    raise exception 'Phase % cannot move between projects or companies.', OLD.id using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

create trigger phase_set_completed_at
  before insert or update on public.phase
  for each row execute function public.phase_set_completed_at();

-- ─── phase_estimate_line ─────────────────────────────────────────────────────
create table public.phase_estimate_line (
  estimate_line_id  uuid primary key references public.estimate_line(id) on delete cascade,
  phase_id          uuid not null references public.phase(id) on delete cascade,
  company_id        uuid not null references public.company(id) on delete restrict,
  created_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id)
);

create index phase_estimate_line_phase_idx on public.phase_estimate_line (phase_id);
create index phase_estimate_line_company_idx on public.phase_estimate_line (company_id);

-- ─── time_entry ──────────────────────────────────────────────────────────────
create table public.time_entry (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.company(id) on delete restrict,
  project_id        uuid not null references public.project(id) on delete restrict,
  phase_id          uuid not null,
  user_id           uuid not null references auth.users(id) on delete restrict,
  started_at        timestamptz not null,
  -- Null while a timer is running.
  ended_at          timestamptz,
  duration_minutes  integer generated always as (
                      case when ended_at is null then null
                           else round(extract(epoch from (ended_at - started_at)) / 60)::integer end
                    ) stored,
  note              text check (note is null or char_length(note) <= 2000),
  source            public.time_entry_source not null,
  created_offline   boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id),
  deleted_at        timestamptz,
  deleted_by        uuid references auth.users(id),

  constraint time_entry_phase_fk foreign key (phase_id, project_id, company_id)
    references public.phase (id, project_id, company_id) on delete restrict,
  constraint time_entry_ends_after_start check (ended_at is null or ended_at > started_at),
  -- "I forgot to start it" is a finished block of time; only a timer runs open.
  constraint time_entry_manual_is_closed check (source = 'timer' or ended_at is not null),
  constraint time_entry_max_length check (ended_at is null or ended_at - started_at <= interval '24 hours'),
  -- One person cannot be in two places at once. A running timer is an open
  -- range to infinity, so this also means one running timer per user, and a
  -- manual entry cannot be backfilled over a running one.
  constraint time_entry_no_overlap exclude using gist (
    user_id with =,
    tstzrange(started_at, coalesce(ended_at, 'infinity'::timestamptz), '[)') with &&
  ) where (deleted_at is null)
);

create index time_entry_company_idx on public.time_entry (company_id);
create index time_entry_project_idx on public.time_entry (project_id, started_at desc) where deleted_at is null;
create index time_entry_phase_idx on public.time_entry (phase_id) where deleted_at is null;
create index time_entry_running_idx on public.time_entry (user_id) where ended_at is null and deleted_at is null;

-- A logged hour is a record. Its who/where/when-it-started never changes; a
-- running timer may be stopped once; an entry may be soft-deleted with
-- attribution (Law 8). A wrong entry is corrected by deleting it and logging
-- the right one, so both stay visible.
create or replace function public.time_entry_guard()
returns trigger
language plpgsql
as $fn$
begin
  if NEW.company_id is distinct from OLD.company_id
  or NEW.project_id is distinct from OLD.project_id
  or NEW.phase_id is distinct from OLD.phase_id
  or NEW.user_id is distinct from OLD.user_id
  or NEW.started_at is distinct from OLD.started_at
  or NEW.source is distinct from OLD.source
  or NEW.created_offline is distinct from OLD.created_offline
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Time entry % cannot be rewritten; delete it and log a new one.', OLD.id
      using errcode = '42501';
  end if;
  if OLD.ended_at is not null and NEW.ended_at is distinct from OLD.ended_at then
    raise exception 'Time entry % is already finished.', OLD.id using errcode = '42501';
  end if;
  if OLD.deleted_at is not null and (NEW.deleted_at is distinct from OLD.deleted_at
                                     or NEW.deleted_by is distinct from OLD.deleted_by) then
    raise exception 'Time entry % was already deleted.', OLD.id using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

create trigger time_entry_guard
  before update on public.time_entry
  for each row execute function public.time_entry_guard();

-- ─── RLS (Law 1) ─────────────────────────────────────────────────────────────
alter table public.phase_template enable row level security;
alter table public.phase_template_item enable row level security;
alter table public.phase enable row level security;
alter table public.phase_estimate_line enable row level security;
alter table public.time_entry enable row level security;

create policy "phase_template: members can read company templates"
  on public.phase_template for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "phase_template_item: members can read company template items"
  on public.phase_template_item for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "phase: members can read company phases"
  on public.phase for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "phase_estimate_line: members can read company assignments"
  on public.phase_estimate_line for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "time_entry: members can read company time entries"
  on public.time_entry for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create trigger phase_template_updated_at
  before update on public.phase_template
  for each row execute function public.set_updated_at();
create trigger phase_template_item_updated_at
  before update on public.phase_template_item
  for each row execute function public.set_updated_at();
create trigger phase_updated_at
  before update on public.phase
  for each row execute function public.set_updated_at();
create trigger time_entry_updated_at
  before update on public.time_entry
  for each row execute function public.set_updated_at();

-- ─── estimated hours from an estimate line ───────────────────────────────────
-- Only labor priced by time carries hours: 'hour' as-is, 'day' as 8 hours.
-- Labor priced per square or per foot has no hour count to inherit, and an
-- optional line the client did not select is not part of the job.
-- Mirrored by lineHours() in lib/phase.ts for display; this one is authoritative.
create or replace function public.estimate_line_hours(
  p_kind public.catalog_item_kind,
  p_unit public.catalog_item_unit,
  p_quantity numeric,
  p_is_optional boolean,
  p_is_selected boolean
)
returns numeric
language sql
immutable
as $$
  select case
    when p_kind <> 'labor' then null
    when p_is_optional and not p_is_selected then null
    when p_unit = 'hour' then p_quantity
    when p_unit = 'day' then p_quantity * 8
    else null
  end
$$;

-- Recompute estimated_hours for every phase of a project whose hours come
-- from (or until now came from) the estimate.
create or replace function public.recompute_phase_estimates(p_company_id uuid, p_project_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $fn$
begin
  update public.phase p
     set estimated_hours = s.hours,
         hours_from_estimate = s.assigned
    from (
      select ph.id,
             count(pel.estimate_line_id) > 0 as assigned,
             case when count(pel.estimate_line_id) > 0
                  then round(coalesce(sum(public.estimate_line_hours(
                         el.kind, el.unit, el.quantity, el.is_optional, el.is_selected)), 0), 2)
             end as hours
        from public.phase ph
        left join public.phase_estimate_line pel on pel.phase_id = ph.id
        left join public.estimate_line el on el.id = pel.estimate_line_id
       where ph.company_id = p_company_id and ph.project_id = p_project_id
       group by ph.id
    ) s
   where p.id = s.id
     and (s.assigned or p.hours_from_estimate)
     and (p.estimated_hours is distinct from s.hours or p.hours_from_estimate is distinct from s.assigned);
end;
$fn$;

-- ─── default template ────────────────────────────────────────────────────────
-- The exterior sequence this product targets. Seeded lazily (on first use) for
-- each company and here for every company that already exists.
create or replace function public.ensure_default_phase_template(p_company_id uuid, p_actor uuid)
returns uuid
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_id uuid;
  v_names text[] := array['Demo', 'Water barrier', 'Backerboard', 'J-channel', 'Siding',
                          'Trim / soffit / fascia', 'Cleanup'];
begin
  perform pg_advisory_xact_lock(hashtextextended('phase_template:' || p_company_id::text, 0));
  -- Any template ever created means the company has been seeded: deleting
  -- every template is a choice, not something to undo on the next page load.
  select id into v_id from public.phase_template
   where company_id = p_company_id
   order by created_at limit 1;
  if v_id is not null then
    return null;
  end if;

  insert into public.phase_template (company_id, name, created_by)
  values (p_company_id, 'Exterior siding', p_actor)
  returning id into v_id;

  insert into public.phase_template_item (template_id, company_id, name, sort_order, created_by)
  select v_id, p_company_id, n, i - 1, p_actor
    from unnest(v_names) with ordinality as t(n, i);
  return v_id;
end;
$fn$;

do $$
declare
  c record;
begin
  for c in select id from public.company where deleted_at is null loop
    perform public.ensure_default_phase_template(c.id, null);
  end loop;
end;
$$;

-- ─── apply a template ────────────────────────────────────────────────────────
-- Copies the template's items onto the project after any phases it already
-- has. Copy, not link (C15 item 2).
create or replace function public.apply_phase_template(
  p_company_id uuid,
  p_project_id uuid,
  p_template_id uuid,
  p_actor uuid
)
returns setof public.phase
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_next integer;
begin
  perform 1 from public.project
   where id = p_project_id and company_id = p_company_id and deleted_at is null
   for update;
  if not found then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  perform 1 from public.phase_template
   where id = p_template_id and company_id = p_company_id and deleted_at is null;
  if not found then
    raise exception 'Template not found.' using errcode = 'P0002';
  end if;

  select coalesce(max(sort_order) + 1, 0) into v_next
    from public.phase where project_id = p_project_id and deleted_at is null;

  return query
  insert into public.phase (company_id, project_id, name, sort_order, source_template_id, created_by)
  select p_company_id, p_project_id, ti.name, v_next + row_number() over (order by ti.sort_order, ti.created_at) - 1,
         p_template_id, p_actor
    from public.phase_template_item ti
   where ti.template_id = p_template_id
   order by ti.sort_order, ti.created_at
  returning *;
end;
$fn$;

-- ─── assign estimate lines to phases ─────────────────────────────────────────
-- p_assignments: [{ "estimate_line_id": uuid, "phase_id": uuid | null }, ...]
-- null unassigns. Only labor lines of the project's approved (base) estimate
-- may be assigned, and only to that project's live phases.
create or replace function public.set_phase_estimate_lines(
  p_company_id uuid,
  p_project_id uuid,
  p_actor uuid,
  p_assignments jsonb
)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_base public.estimate;
  v_item jsonb;
  v_line_id uuid;
  v_phase_id uuid;
  v_count integer := 0;
begin
  perform 1 from public.project
   where id = p_project_id and company_id = p_company_id and deleted_at is null
   for update;
  if not found then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;

  v_base := public.project_base_estimate(p_company_id, p_project_id);
  if v_base.id is null then
    raise exception 'This project has no approved estimate to take hours from.' using errcode = '22000';
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) loop
    v_line_id := (v_item ->> 'estimate_line_id')::uuid;
    v_phase_id := nullif(v_item ->> 'phase_id', '')::uuid;

    perform 1 from public.estimate_line
     where id = v_line_id and estimate_id = v_base.id and company_id = p_company_id and kind = 'labor';
    if not found then
      raise exception 'Line % is not a labor line of the approved estimate.', v_line_id using errcode = '22000';
    end if;

    if v_phase_id is null then
      delete from public.phase_estimate_line where estimate_line_id = v_line_id;
    else
      perform 1 from public.phase
       where id = v_phase_id and project_id = p_project_id and company_id = p_company_id and deleted_at is null;
      if not found then
        raise exception 'Phase % is not on this project.', v_phase_id using errcode = '22000';
      end if;
      insert into public.phase_estimate_line (estimate_line_id, phase_id, company_id, created_by)
      values (v_line_id, v_phase_id, p_company_id, p_actor)
      on conflict (estimate_line_id) do update set phase_id = excluded.phase_id, created_by = excluded.created_by,
        created_at = now()
      where phase_estimate_line.phase_id is distinct from excluded.phase_id;
    end if;
    v_count := v_count + 1;
  end loop;

  perform public.recompute_phase_estimates(p_company_id, p_project_id);
  return v_count;
end;
$fn$;

-- ─── timers ──────────────────────────────────────────────────────────────────
-- Start a timer on a phase. If the person already has one running it is
-- stopped at the same instant (the "switch"), so there is never a gap and
-- never two. Starting the phase that is already running changes nothing.
-- A not-started phase moves to in progress.
create or replace function public.start_phase_timer(
  p_company_id uuid,
  p_user_id uuid,
  p_phase_id uuid,
  p_note text,
  p_created_offline boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_phase public.phase;
  v_running public.time_entry;
  v_stopped public.time_entry;
  v_started public.time_entry;
  v_now timestamptz := clock_timestamp();
begin
  perform pg_advisory_xact_lock(hashtextextended('time_entry:' || p_user_id::text, 0));

  select * into v_phase from public.phase
   where id = p_phase_id and company_id = p_company_id and deleted_at is null;
  if v_phase.id is null then
    raise exception 'Phase not found.' using errcode = 'P0002';
  end if;

  select * into v_running from public.time_entry
   where user_id = p_user_id and ended_at is null and deleted_at is null
   for update;

  if v_running.id is not null and v_running.phase_id = p_phase_id then
    return jsonb_build_object('started', to_jsonb(v_running), 'stopped', null, 'unchanged', true);
  end if;

  if v_running.id is not null then
    if v_running.company_id <> p_company_id then
      raise exception 'A timer is running under another company.' using errcode = '42501';
    end if;
    update public.time_entry set ended_at = greatest(v_now, v_running.started_at + interval '1 second')
     where id = v_running.id
    returning * into v_stopped;
    v_now := v_stopped.ended_at;
  end if;

  insert into public.time_entry (company_id, project_id, phase_id, user_id, started_at, note, source,
                                 created_offline, created_by)
  values (p_company_id, v_phase.project_id, p_phase_id, p_user_id, v_now, nullif(btrim(p_note), ''),
          'timer', coalesce(p_created_offline, false), p_user_id)
  returning * into v_started;

  if v_phase.status = 'not_started' then
    update public.phase set status = 'in_progress' where id = p_phase_id;
  end if;

  return jsonb_build_object('started', to_jsonb(v_started), 'stopped', to_jsonb(v_stopped), 'unchanged', false);
end;
$fn$;

-- Stop the person's running timer. Idempotent: no running timer returns null.
create or replace function public.stop_phase_timer(p_company_id uuid, p_user_id uuid)
returns public.time_entry
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_running public.time_entry;
  v_stopped public.time_entry;
begin
  perform pg_advisory_xact_lock(hashtextextended('time_entry:' || p_user_id::text, 0));
  select * into v_running from public.time_entry
   where user_id = p_user_id and company_id = p_company_id and ended_at is null and deleted_at is null
   for update;
  if v_running.id is null then
    return null;
  end if;
  update public.time_entry
     set ended_at = greatest(clock_timestamp(), v_running.started_at + interval '1 second')
   where id = v_running.id
  returning * into v_stopped;
  return v_stopped;
end;
$fn$;

-- ─── test teardown ───────────────────────────────────────────────────────────
-- Phases and time entries reference project and company `on delete restrict`.
-- Live suites clear a project's field data through this before the project.
create or replace function public.purge_project_phases(p_project_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_count integer;
begin
  delete from public.time_entry where project_id = p_project_id;
  delete from public.phase where project_id = p_project_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

revoke execute on function public.recompute_phase_estimates(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recompute_phase_estimates(uuid, uuid) to service_role;
revoke execute on function public.ensure_default_phase_template(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ensure_default_phase_template(uuid, uuid) to service_role;
revoke execute on function public.apply_phase_template(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.apply_phase_template(uuid, uuid, uuid, uuid) to service_role;
revoke execute on function public.set_phase_estimate_lines(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.set_phase_estimate_lines(uuid, uuid, uuid, jsonb) to service_role;
revoke execute on function public.start_phase_timer(uuid, uuid, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.start_phase_timer(uuid, uuid, uuid, text, boolean) to service_role;
revoke execute on function public.stop_phase_timer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.stop_phase_timer(uuid, uuid) to service_role;
revoke execute on function public.purge_project_phases(uuid) from public, anon, authenticated;
grant execute on function public.purge_project_phases(uuid) to service_role;
