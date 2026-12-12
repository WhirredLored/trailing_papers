-- ══════════════════════════════════════════════════════════════════════════════
-- C16 — phase-tagged photo sessions, guided capture checklists, shareable sets
--
-- Photos are evidence (the thesis). A photo is pinned to a session, a session
-- to one phase of one project, and both to a company — by composite foreign
-- keys, so no write path can tag a photo to another project's phase.
--
--   photo_session        — "progress on Siding, Tuesday morning"
--   photo                — one image: sha256, captured_at, optional device
--                          position, an optional checklist shot it answers.
--                          Its bytes, hash and time are write-once (Law 3/8):
--                          a caption can change, the evidence cannot.
--   photo_checklist_item — per-company, per-phase-name guidance ("overlap at
--                          seams"). Never a requirement; progress only.
--   photo_set / _item    — a frozen selection shared through a C10 share link.
--
-- share_link now points at EITHER a document OR a photo set. Every existing
-- document path resolves through document_id and already treats a link with
-- none as not found, so a photo-set token can never reach signing or payment.
--
-- Tenancy: select-only RLS keyed to the caller's company on every new table
-- (Law 1); writes go through the server (Law 2) and the functions below.
-- ══════════════════════════════════════════════════════════════════════════════

create type public.photo_session_kind as enum (
  'before', 'progress', 'after', 'issue', 'hidden_condition', 'completion'
);

-- ─── photo_session ───────────────────────────────────────────────────────────
create table public.photo_session (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.company(id) on delete restrict,
  project_id    uuid not null references public.project(id) on delete restrict,
  phase_id      uuid not null,
  kind          public.photo_session_kind not null default 'progress',
  started_at    timestamptz not null default now(),
  ended_at      timestamptz,
  notes         text check (notes is null or char_length(notes) <= 5000),
  weather_note  text check (weather_note is null or char_length(weather_note) <= 500),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid references auth.users(id),
  deleted_at    timestamptz,
  deleted_by    uuid references auth.users(id),

  constraint photo_session_phase_fk foreign key (phase_id, project_id, company_id)
    references public.phase (id, project_id, company_id) on delete restrict,
  constraint photo_session_id_company_key unique (id, company_id),
  constraint photo_session_ends_after_start check (ended_at is null or ended_at >= started_at)
);

create index photo_session_company_idx on public.photo_session (company_id);
create index photo_session_project_idx on public.photo_session (project_id, started_at) where deleted_at is null;
create index photo_session_phase_idx on public.photo_session (phase_id) where deleted_at is null;

-- ─── photo ───────────────────────────────────────────────────────────────────
create table public.photo (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.company(id) on delete restrict,
  session_id        uuid not null,
  storage_path      text not null unique check (char_length(storage_path) <= 500),
  thumbnail_path    text not null check (char_length(thumbnail_path) <= 500),
  -- When the shutter was pressed (from the phone), and when the server got it.
  captured_at       timestamptz not null,
  uploaded_at       timestamptz not null default now(),
  device_lat        numeric(9,6) check (device_lat is null or device_lat between -90 and 90),
  device_lon        numeric(9,6) check (device_lon is null or device_lon between -180 and 180),
  device_accuracy_m numeric(10,2) check (device_accuracy_m is null or device_accuracy_m >= 0),
  caption           text check (caption is null or char_length(caption) <= 1000),
  sort_order        integer not null default 0,
  sha256            text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size         integer not null check (byte_size > 0),
  width             integer check (width is null or width > 0),
  height            integer check (height is null or height > 0),
  -- The checklist shot this answers, copied as text: editing the checklist
  -- later never rewrites what a photo was taken for.
  checklist_label   text check (checklist_label is null or char_length(checklist_label) <= 200),
  -- Hidden damage documented for a change order and the like: never in a
  -- client set unless explicitly chosen.
  internal_only     boolean not null default false,
  -- Generated on the phone per photo; a retried upload is the same photo.
  client_upload_id  uuid not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id),
  deleted_at        timestamptz,
  deleted_by        uuid references auth.users(id),

  constraint photo_session_fk foreign key (session_id, company_id)
    references public.photo_session (id, company_id) on delete restrict,
  constraint photo_client_upload_key unique (company_id, client_upload_id),
  constraint photo_location_pair check ((device_lat is null) = (device_lon is null))
);

create index photo_company_idx on public.photo (company_id);
create index photo_session_idx on public.photo (session_id, sort_order) where deleted_at is null;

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

create trigger photo_session_guard
  before update on public.photo_session
  for each row execute function public.photo_session_guard();

create or replace function public.photo_guard()
returns trigger
language plpgsql
as $fn$
begin
  if NEW.company_id is distinct from OLD.company_id
  or NEW.session_id is distinct from OLD.session_id
  or NEW.storage_path is distinct from OLD.storage_path
  or NEW.thumbnail_path is distinct from OLD.thumbnail_path
  or NEW.captured_at is distinct from OLD.captured_at
  or NEW.uploaded_at is distinct from OLD.uploaded_at
  or NEW.device_lat is distinct from OLD.device_lat
  or NEW.device_lon is distinct from OLD.device_lon
  or NEW.device_accuracy_m is distinct from OLD.device_accuracy_m
  or NEW.sha256 is distinct from OLD.sha256
  or NEW.byte_size is distinct from OLD.byte_size
  or NEW.width is distinct from OLD.width
  or NEW.height is distinct from OLD.height
  or NEW.client_upload_id is distinct from OLD.client_upload_id
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Photo % is evidence; its image, hash, time and place cannot change.', OLD.id
      using errcode = '42501';
  end if;
  if OLD.deleted_at is not null and NEW.deleted_at is distinct from OLD.deleted_at then
    raise exception 'Photo % was already deleted.', OLD.id using errcode = '42501';
  end if;
  return NEW;
end;
$fn$;

create trigger photo_guard
  before update on public.photo
  for each row execute function public.photo_guard();

-- ─── photo_checklist_item ────────────────────────────────────────────────────
-- Keyed by phase NAME, not phase id: a checklist is company guidance that
-- applies to every project's "Water barrier", template-copied or ad hoc.
create table public.photo_checklist_item (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.company(id) on delete restrict,
  phase_name  text not null check (char_length(btrim(phase_name)) between 1 and 200),
  label       text not null check (char_length(btrim(label)) between 1 and 200),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id),
  deleted_at  timestamptz,
  deleted_by  uuid references auth.users(id)
);

create index photo_checklist_item_company_idx on public.photo_checklist_item (company_id, phase_name, sort_order)
  where deleted_at is null;

-- ─── photo_set / photo_set_item ──────────────────────────────────────────────
-- A set is frozen at creation: what a client was shown is a record (Law 8).
create table public.photo_set (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.company(id) on delete restrict,
  project_id        uuid not null references public.project(id) on delete restrict,
  title             text not null check (char_length(btrim(title)) between 1 and 200),
  -- GPS is stripped from what a client sees unless the contractor opts in.
  include_location  boolean not null default false,
  created_at        timestamptz not null default now(),
  created_by        uuid references auth.users(id),
  constraint photo_set_id_company_key unique (id, company_id)
);

create index photo_set_company_idx on public.photo_set (company_id);
create index photo_set_project_idx on public.photo_set (project_id);

create table public.photo_set_item (
  photo_set_id  uuid not null,
  photo_id      uuid not null references public.photo(id) on delete restrict,
  company_id    uuid not null references public.company(id) on delete restrict,
  sort_order    integer not null default 0,
  primary key (photo_set_id, photo_id),
  constraint photo_set_item_set_fk foreign key (photo_set_id, company_id)
    references public.photo_set (id, company_id) on delete cascade
);

create index photo_set_item_company_idx on public.photo_set_item (company_id);
create index photo_set_item_photo_idx on public.photo_set_item (photo_id);

create or replace function public.photo_set_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if coalesce(current_setting('papertrail.purging', true), '') = 'photo_set' then
    if TG_OP = 'DELETE' then return OLD; end if;
    return NEW;
  end if;
  raise exception 'A shared photo set is a record of what the client was shown; create a new set instead.'
    using errcode = '42501';
end;
$fn$;

create trigger photo_set_freeze
  before update or delete on public.photo_set
  for each row execute function public.photo_set_freeze();
create trigger photo_set_item_freeze
  before update or delete on public.photo_set_item
  for each row execute function public.photo_set_freeze();

-- ─── share_link: a document OR a photo set ───────────────────────────────────
alter table public.share_link alter column document_id drop not null;
alter table public.share_link
  add column photo_set_id uuid references public.photo_set(id) on delete restrict;
alter table public.share_link
  add constraint share_link_one_target check (num_nonnulls(document_id, photo_set_id) = 1);
create index share_link_photo_set_idx on public.share_link (company_id, photo_set_id) where photo_set_id is not null;

-- The C10 guard, with photo_set_id added to the immutable identity.
create or replace function public.share_link_guard()
returns trigger
language plpgsql
as $$
begin
  if TG_OP = 'DELETE' then
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.id::text then
      return OLD;
    end if;
    raise exception
      'Share link % cannot be deleted; revoke it instead (Law 8). To purge a row that must truly go, use purge_share_link().',
      OLD.id
      using errcode = '42501';
  end if;

  if NEW.company_id   is distinct from OLD.company_id
  or NEW.document_id  is distinct from OLD.document_id
  or NEW.photo_set_id is distinct from OLD.photo_set_id
  or NEW.token_hash   is distinct from OLD.token_hash
  or NEW.created_at   is distinct from OLD.created_at
  or NEW.created_by   is distinct from OLD.created_by
  then
    raise exception 'Share link % identity is immutable; create a new link instead.', OLD.id
      using errcode = '42501';
  end if;

  if OLD.revoked_at is not null and NEW.revoked_at is distinct from OLD.revoked_at then
    raise exception 'Share link % was revoked at %; revocation is final.', OLD.id, OLD.revoked_at
      using errcode = '42501';
  end if;

  if NEW.view_count < OLD.view_count then
    raise exception 'Share link % view_count cannot decrease.', OLD.id
      using errcode = '42501';
  end if;

  return NEW;
end;
$$;

-- ─── RLS (Law 1) ─────────────────────────────────────────────────────────────
alter table public.photo_session enable row level security;
alter table public.photo enable row level security;
alter table public.photo_checklist_item enable row level security;
alter table public.photo_set enable row level security;
alter table public.photo_set_item enable row level security;

create policy "photo_session: members can read company sessions"
  on public.photo_session for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "photo: members can read company photos"
  on public.photo for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "photo_checklist_item: members can read company checklists"
  on public.photo_checklist_item for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "photo_set: members can read company photo sets"
  on public.photo_set for select to authenticated
  using ( (select public.auth_company_id()) = company_id );
create policy "photo_set_item: members can read company photo set items"
  on public.photo_set_item for select to authenticated
  using ( (select public.auth_company_id()) = company_id );

create trigger photo_session_updated_at
  before update on public.photo_session
  for each row execute function public.set_updated_at();
create trigger photo_updated_at
  before update on public.photo
  for each row execute function public.set_updated_at();
create trigger photo_checklist_item_updated_at
  before update on public.photo_checklist_item
  for each row execute function public.set_updated_at();

-- ─── default checklists ──────────────────────────────────────────────────────
-- Seeded lazily per company on first use; skipped once a company has ever had
-- a checklist item (soft-deleted ones included), so clearing them sticks.
create or replace function public.ensure_default_photo_checklists(p_company_id uuid, p_actor uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_count integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('photo_checklist:' || p_company_id::text, 0));
  perform 1 from public.photo_checklist_item where company_id = p_company_id limit 1;
  if found then
    return 0;
  end if;

  insert into public.photo_checklist_item (company_id, phase_name, label, sort_order, created_by)
  select p_company_id, d.phase_name, d.label, d.ord, p_actor
    from (values
      ('Demo', 'Existing condition, each elevation', 0),
      ('Demo', 'Damage found under the old siding', 1),
      ('Demo', 'Site protected, debris cleared', 2),
      ('Water barrier', 'Overlap at seams', 0),
      ('Water barrier', 'Flashing at penetrations', 1),
      ('Water barrier', 'Tie-in at windows and doors', 2),
      ('Water barrier', 'Taped corners', 3),
      ('Backerboard', 'Fastener pattern', 0),
      ('Backerboard', 'Board joints', 1),
      ('Backerboard', 'Around openings', 2),
      ('J-channel', 'Window and door trim-out', 0),
      ('J-channel', 'Corner posts', 1),
      ('J-channel', 'Starter strip level', 2),
      ('Siding', 'Courses level and aligned', 0),
      ('Siding', 'Nailing — hung, not driven tight', 1),
      ('Siding', 'Each finished elevation', 2),
      ('Trim / soffit / fascia', 'Soffit vents', 0),
      ('Trim / soffit / fascia', 'Fascia joints', 1),
      ('Trim / soffit / fascia', 'Drip edge and gutters', 2),
      ('Cleanup', 'Magnet sweep, yard clear', 0),
      ('Cleanup', 'Final, each elevation', 1),
      ('Cleanup', 'Dumpster gone', 2)
    ) as d(phase_name, label, ord);
  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

-- ─── create a shared set and its link, atomically ────────────────────────────
-- Internal-only photos are refused unless each is named in p_allow_internal:
-- "require explicit selection" is enforced here, not only in the UI.
create or replace function public.create_photo_set(
  p_company_id uuid,
  p_project_id uuid,
  p_actor uuid,
  p_title text,
  p_photo_ids uuid[],
  p_allow_internal uuid[],
  p_include_location boolean,
  p_token_hash text,
  p_expires_at timestamptz
)
returns public.share_link
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_set_id uuid;
  v_found integer;
  v_internal uuid;
  v_link public.share_link;
begin
  perform 1 from public.project
   where id = p_project_id and company_id = p_company_id and deleted_at is null;
  if not found then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  if coalesce(array_length(p_photo_ids, 1), 0) = 0 then
    raise exception 'Pick at least one photo.' using errcode = '22000';
  end if;
  if array_length(p_photo_ids, 1) > 500 then
    raise exception 'A shared set is limited to 500 photos.' using errcode = '22000';
  end if;

  select count(*) into v_found
    from public.photo p
    join public.photo_session s on s.id = p.session_id
   where p.id = any(p_photo_ids)
     and p.company_id = p_company_id
     and s.project_id = p_project_id
     and p.deleted_at is null and s.deleted_at is null;
  if v_found <> (select count(distinct x) from unnest(p_photo_ids) x) then
    raise exception 'Some of those photos are not on this project.' using errcode = '22000';
  end if;

  select p.id into v_internal
    from public.photo p
   where p.id = any(p_photo_ids) and p.internal_only
     and not (p.id = any(coalesce(p_allow_internal, '{}')))
   limit 1;
  if v_internal is not null then
    raise exception 'An internal-only photo was included without being explicitly chosen.' using errcode = '42501';
  end if;

  insert into public.photo_set (company_id, project_id, title, include_location, created_by)
  values (p_company_id, p_project_id, btrim(p_title), coalesce(p_include_location, false), p_actor)
  returning id into v_set_id;

  insert into public.photo_set_item (photo_set_id, photo_id, company_id, sort_order)
  select v_set_id, x.id, p_company_id, (x.ord - 1)::integer
    from (select distinct on (u) u as id, o as ord from unnest(p_photo_ids) with ordinality as t(u, o) order by u, o) x;

  insert into public.share_link (company_id, photo_set_id, token_hash, created_by, expires_at)
  values (p_company_id, v_set_id, p_token_hash, p_actor, p_expires_at)
  returning * into v_link;
  return v_link;
end;
$fn$;

-- ─── test teardown ───────────────────────────────────────────────────────────
-- Photos, sessions, sets and their share links pin the project and company.
-- Live suites clear them through this (storage objects are removed by the
-- caller). Share links go through purge_share_link so their access log goes too.
create or replace function public.purge_project_photos(p_project_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_link uuid;
  v_count integer;
begin
  for v_link in
    select sl.id from public.share_link sl
      join public.photo_set ps on ps.id = sl.photo_set_id
     where ps.project_id = p_project_id
  loop
    perform public.purge_share_link(v_link);
  end loop;
  perform set_config('papertrail.purging', 'photo_set', true);
  delete from public.photo_set_item where photo_set_id in (select id from public.photo_set where project_id = p_project_id);
  delete from public.photo_set where project_id = p_project_id;
  perform set_config('papertrail.purging', '', true);
  delete from public.photo where session_id in (select id from public.photo_session where project_id = p_project_id);
  get diagnostics v_count = row_count;
  delete from public.photo_session where project_id = p_project_id;
  return v_count;
end;
$fn$;

revoke execute on function public.ensure_default_photo_checklists(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ensure_default_photo_checklists(uuid, uuid) to service_role;
revoke execute on function public.create_photo_set(uuid, uuid, uuid, text, uuid[], uuid[], boolean, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_photo_set(uuid, uuid, uuid, text, uuid[], uuid[], boolean, text, timestamptz) to service_role;
revoke execute on function public.purge_project_photos(uuid) from public, anon, authenticated;
grant execute on function public.purge_project_photos(uuid) to service_role;

-- ─── storage ─────────────────────────────────────────────────────────────────
-- Private. Phones downscale before upload, so 5 MB is generous; JPEG/WebP only.
-- Paths are <company_id>/<project_id>/<session_id>/<photo>.jpg — the first
-- folder is the tenant, and the read policy is keyed to it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('project-photos', 'project-photos', false, 5242880, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy "project-photos: company members can read their photos"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'project-photos'
    and (storage.foldername(name))[1] = (select public.auth_company_id())::text
  );
