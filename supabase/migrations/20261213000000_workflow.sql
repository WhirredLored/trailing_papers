-- ══════════════════════════════════════════════════════════════════════════════
-- C18 — project pipeline transitions, phase scheduling.
--
-- 1. project_status_allowed(): the legal transition table, written line for line
--    from lib/pipeline.ts (lib/pipeline-db.test.ts checks every pair against it).
-- 2. project_transition_facts(): what the database knows that decides a move.
-- 3. transition_project(): the one way staff change a project's status — row lock,
--    re-check, audit event.
-- 4. A guard trigger: a signed-in user may not create a project past estimating
--    or change its status directly; every status change by anyone is checked
--    against the table. The signing functions' lead/estimating → approved step
--    passes because the estimate is approved before they move the project.
-- 5. Phase scheduling: an end date beside the existing scheduled_date, and
--    phase_assignee (who is on it). No dependencies, no levelling — deliberate.
-- ══════════════════════════════════════════════════════════════════════════════

-- ─── 1. The transition table ─────────────────────────────────────────────────
-- Returns null when the move is legal, otherwise the reason it is not.
create or replace function public.project_status_allowed(
  p_from  public.project_status,
  p_to    public.project_status,
  p_facts jsonb
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_from = p_to then 'Already there.'

    when p_from = 'lead' and p_to = 'estimating' then null
    when p_from = 'lead' and p_to = 'lost' then null
    when p_from in ('lead', 'estimating') and p_to = 'approved' then
      case when coalesce((p_facts->>'has_approved_estimate')::boolean, false) then null
           else 'Needs a signed estimate.' end

    when p_from = 'estimating' and p_to in ('lead', 'lost') then null

    when p_from = 'approved' and p_to = 'scheduled' then
      case when coalesce((p_facts->>'has_scheduled_phase')::boolean, false) then null
           else 'Put at least one phase on the schedule.' end
    when p_from = 'approved' and p_to = 'in_progress' then null

    when p_from = 'scheduled' and p_to in ('approved', 'in_progress') then null

    when p_from = 'in_progress' and p_to = 'complete' then
      case when coalesce((p_facts->>'has_running_timer')::boolean, false) then 'A timer is still running.'
           when coalesce((p_facts->>'has_open_phase')::boolean, false) then 'Every phase must be complete.'
           else null end

    when p_from = 'complete' and p_to = 'in_progress' then null
    when p_from = 'complete' and p_to = 'closed' then
      case when coalesce((p_facts->>'open_balance_cents')::bigint, 0) > 0 then 'An invoice still has a balance.'
           when coalesce((p_facts->>'has_unsigned_change_order')::boolean, false)
             then 'A change order is still waiting for a signature.'
           else null end

    when p_from = 'lost' and p_to = 'lead' then null

    else format('A %s project cannot move to %s.', p_from, p_to)
  end
$$;

revoke all on function public.project_status_allowed(public.project_status, public.project_status, jsonb) from public;
grant execute on function public.project_status_allowed(public.project_status, public.project_status, jsonb)
  to authenticated, service_role;

-- ─── 2. Facts ────────────────────────────────────────────────────────────────
create or replace function public.project_transition_facts(p_project_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'has_approved_estimate', exists (
      select 1 from public.estimate e
      where e.project_id = p_project_id and e.status = 'approved' and e.deleted_at is null),
    'has_scheduled_phase', exists (
      select 1 from public.phase ph
      where ph.project_id = p_project_id and ph.deleted_at is null and ph.scheduled_date is not null),
    'has_open_phase', exists (
      select 1 from public.phase ph
      where ph.project_id = p_project_id and ph.deleted_at is null and ph.status <> 'complete'),
    'has_running_timer', exists (
      select 1 from public.time_entry t
      where t.project_id = p_project_id and t.deleted_at is null and t.ended_at is null),
    'has_unsigned_change_order', exists (
      select 1 from public.change_order c
      where c.project_id = p_project_id and c.status = 'issued'),
    'open_balance_cents', coalesce((
      select sum(i.balance_cents) from public.invoice i
      where i.project_id = p_project_id
        and i.status in ('issued', 'partially_paid')
        and i.kind <> 'credit_note'), 0)
  )
$$;

-- Facts span tables a caller could not otherwise join across; only the server asks.
revoke all on function public.project_transition_facts(uuid) from public, authenticated;
grant execute on function public.project_transition_facts(uuid) to service_role;

-- ─── 3. The staff path ───────────────────────────────────────────────────────
create or replace function public.transition_project(
  p_company_id uuid,
  p_project_id uuid,
  p_to         public.project_status,
  p_actor      uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from   public.project_status;
  v_facts  jsonb;
  v_reason text;
begin
  select status into v_from
  from public.project
  where id = p_project_id and company_id = p_company_id and deleted_at is null
  for update;

  if not found then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;

  v_facts := public.project_transition_facts(p_project_id);
  v_reason := public.project_status_allowed(v_from, p_to, v_facts);
  if v_reason is not null then
    raise exception '%', v_reason using errcode = '23514';
  end if;

  perform set_config('papertrail.transition', 'on', true);
  update public.project set status = p_to where id = p_project_id;
  perform set_config('papertrail.transition', 'off', true);

  insert into public.audit_event (company_id, entity_type, entity_id, action, actor_user_id, detail)
  values (p_company_id, 'project', p_project_id, 'project.status_changed', p_actor,
          jsonb_build_object('from', v_from, 'to', p_to, 'facts', v_facts));

  return jsonb_build_object('from', v_from, 'to', p_to);
end;
$$;

revoke all on function public.transition_project(uuid, uuid, public.project_status, uuid) from public, authenticated;
grant execute on function public.transition_project(uuid, uuid, public.project_status, uuid) to service_role;

-- ─── 4. The backstop ─────────────────────────────────────────────────────────
create or replace function public.project_status_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_signed_in boolean := coalesce(auth.role(), '') = 'authenticated';
begin
  if TG_OP = 'INSERT' then
    if v_signed_in and NEW.status not in ('lead', 'estimating') then
      raise exception 'A new project starts as a lead or estimating, not %.', NEW.status
        using errcode = '23514';
    end if;
    return NEW;
  end if;

  if NEW.status is not distinct from OLD.status then
    return NEW;
  end if;

  -- Staff change status through transition_project(), which writes the audit event.
  if v_signed_in and coalesce(current_setting('papertrail.transition', true), 'off') <> 'on' then
    raise exception 'Change a project''s status through the pipeline.' using errcode = '42501';
  end if;

  v_reason := public.project_status_allowed(OLD.status, NEW.status, public.project_transition_facts(NEW.id));
  if v_reason is not null then
    raise exception '%', v_reason using errcode = '23514';
  end if;
  return NEW;
end;
$$;

create trigger project_status_guard
  before insert or update of status on public.project
  for each row execute function public.project_status_guard();

-- ─── 5. Scheduling ───────────────────────────────────────────────────────────
alter table public.phase add column scheduled_end_date date;
alter table public.phase add constraint phase_schedule_range check (
  scheduled_end_date is null
  or (scheduled_date is not null and scheduled_end_date >= scheduled_date
      and scheduled_end_date - scheduled_date <= 365)
);

create index phase_scheduled_idx on public.phase (company_id, scheduled_date)
  where deleted_at is null and scheduled_date is not null;

create table public.phase_assignee (
  phase_id    uuid not null references public.phase(id) on delete cascade,
  user_id     uuid not null references public.app_user(id) on delete cascade,
  company_id  uuid not null references public.company(id) on delete restrict,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id),
  primary key (phase_id, user_id)
);

create index phase_assignee_company_idx on public.phase_assignee (company_id);
create index phase_assignee_user_idx on public.phase_assignee (user_id);

-- The phase and the person must both belong to the row's company.
create or replace function public.phase_assignee_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.phase
                 where id = NEW.phase_id and company_id = NEW.company_id and deleted_at is null) then
    raise exception 'Phase not found in this company.' using errcode = '23503';
  end if;
  if not exists (select 1 from public.app_user
                 where id = NEW.user_id and company_id = NEW.company_id and deleted_at is null) then
    raise exception 'That person is not on this company''s team.' using errcode = '23503';
  end if;
  return NEW;
end;
$$;

create trigger phase_assignee_check
  before insert or update on public.phase_assignee
  for each row execute function public.phase_assignee_check();

alter table public.phase_assignee enable row level security;

create policy "phase_assignee: members can read company assignments"
  on public.phase_assignee for select
  to authenticated
  using ( (select public.auth_company_id()) = company_id );

create policy "phase_assignee: owners and admins can assign"
  on public.phase_assignee for insert
  to authenticated
  with check (
    (select public.auth_company_id()) = company_id
    and (select public.auth_user_role()) in ('owner', 'admin')
  );

create policy "phase_assignee: owners and admins can unassign"
  on public.phase_assignee for delete
  to authenticated
  using (
    (select public.auth_company_id()) = company_id
    and (select public.auth_user_role()) in ('owner', 'admin')
  );
