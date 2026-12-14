-- ─────────────────────────────────────────────────────────────────────────────
-- C19 — the project evidence packet
--
-- A packet is one PDF that gathers a project's record — contract history,
-- signature certificates, payment ledger, phase hours, photos and the client's
-- access log — as it stood at one instant. It is a `document` like any other
-- (Law 3): numbered PKT-0001, hashed, stored once and frozen.
--
-- The `evidence_packet` row holds what the document row cannot: which project,
-- what scope (whole job, a date range, one phase), whether internal notes,
-- costs and margins were included, and the cut-off instant. Together they are
-- the complete input to the renderer, so the packet can be regenerated later
-- and its hash compared — "hash is stable across regeneration" — and anything
-- recorded after the cut-off never changes it.
-- ─────────────────────────────────────────────────────────────────────────────

create type public.packet_scope as enum ('project', 'dates', 'phase');

create table public.evidence_packet (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.company(id) on delete restrict,
  project_id       uuid not null references public.project(id) on delete restrict,
  scope            public.packet_scope not null default 'project',
  -- Inclusive calendar dates (UTC) for scope 'dates'.
  from_date        date,
  to_date          date,
  phase_id         uuid references public.phase(id) on delete restrict,
  -- Client mode (false) leaves out internal notes, costs, margins, fees and
  -- internal-only photos; the cover page says which mode was used.
  include_internal boolean not null default false,
  -- The record as of this instant. Nothing created later is in the packet.
  as_of            timestamptz not null default now(),
  -- Set once, by record_document(), when the PDF has been stored.
  document_id      uuid references public.document(id) on delete restrict,
  created_at       timestamptz not null default now(),
  created_by       uuid references auth.users(id),

  constraint evidence_packet_dates_scope check (
    (scope = 'dates') = (from_date is not null and to_date is not null)
    and (from_date is null or to_date >= from_date)
  ),
  constraint evidence_packet_phase_scope check ((scope = 'phase') = (phase_id is not null))
);

create index evidence_packet_project_idx on public.evidence_packet (company_id, project_id, created_at desc);

alter table public.evidence_packet enable row level security;

create policy "evidence_packet: members can read their company packets"
  on public.evidence_packet for select
  to authenticated
  using ( (select public.auth_company_id()) = company_id );

-- No insert, update or delete policy: packets are written by the server.

-- A packet is evidence about evidence: frozen like the document it describes.
-- The single permitted change is attaching the document, once.
create or replace function public.evidence_packet_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    if current_setting('papertrail.purging', true) = 'packet:' || OLD.project_id::text then
      return OLD;
    end if;
    raise exception 'Evidence packet % cannot be deleted (Law 8).', OLD.id using errcode = '42501';
  end if;

  if OLD.document_id is null and NEW.document_id is not null
     and (NEW.company_id, NEW.project_id, NEW.scope, NEW.from_date, NEW.to_date, NEW.phase_id,
          NEW.include_internal, NEW.as_of, NEW.created_at, NEW.created_by)
         is not distinct from
         (OLD.company_id, OLD.project_id, OLD.scope, OLD.from_date, OLD.to_date, OLD.phase_id,
          OLD.include_internal, OLD.as_of, OLD.created_at, OLD.created_by) then
    return NEW;
  end if;

  raise exception 'Evidence packet % is immutable (Law 3). Export a new packet instead.', OLD.id
    using errcode = '42501';
end;
$fn$;

create trigger evidence_packet_freeze
  before update or delete on public.evidence_packet
  for each row execute function public.evidence_packet_freeze();

-- The phase, when there is one, must belong to the packet's project.
create or replace function public.evidence_packet_check_phase()
returns trigger
language plpgsql
as $fn$
begin
  if NEW.phase_id is not null and not exists (
    select 1 from public.phase
     where id = NEW.phase_id and project_id = NEW.project_id and company_id = NEW.company_id
  ) then
    raise exception 'That phase is not part of this project.' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.project where id = NEW.project_id and company_id = NEW.company_id
  ) then
    raise exception 'Project not found.' using errcode = 'P0002';
  end if;
  return NEW;
end;
$fn$;

create trigger evidence_packet_check_phase
  before insert on public.evidence_packet
  for each row execute function public.evidence_packet_check_phase();

-- ─── numbering: PKT-0001 ─────────────────────────────────────────────────────
create or replace function public.document_number_text(
  p_kind   public.document_kind,
  p_number integer
) returns text
  language sql
  immutable
as $$
  select case p_kind
           when 'estimate'        then 'EST'
           when 'change_order'    then 'CO'
           when 'invoice'         then 'INV'
           when 'signed_copy'     then 'SIG'
           when 'receipt'         then 'RCP'
           when 'credit_note'     then 'CN'
           when 'evidence_packet' then 'PKT'
         end || '-' ||
         lpad(p_number::text, greatest(4, length(p_number::text)), '0')
$$;

-- ─── record_document: link a packet to its PDF ───────────────────────────────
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
  elsif p_kind = 'evidence_packet' then
    update public.evidence_packet set document_id = v_document.id
    where id = p_related_id and company_id = p_company_id and document_id is null;
  end if;

  return v_document;
end;
$fn$;

-- ─── teardown path (tests) ───────────────────────────────────────────────────
-- Packets pin their documents, and documents pin the company. Service role
-- only; invoker, so RLS still finds nothing for anyone else.
create or replace function public.purge_evidence_packets(p_project_id uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $fn$
declare
  v_docs uuid[];
  v_doc uuid;
  v_count integer;
begin
  select coalesce(array_agg(document_id) filter (where document_id is not null), '{}')
    into v_docs
    from public.evidence_packet where project_id = p_project_id;
  perform set_config('papertrail.purging', 'packet:' || p_project_id::text, true);
  delete from public.evidence_packet where project_id = p_project_id;
  get diagnostics v_count = row_count;
  perform set_config('papertrail.purging', '', true);
  foreach v_doc in array v_docs loop
    perform public.purge_document(v_doc);
  end loop;
  return v_count;
end;
$fn$;

revoke execute on function public.purge_evidence_packets(uuid) from public, anon, authenticated;
grant execute on function public.purge_evidence_packets(uuid) to service_role;

-- ─── storage: photo ZIPs ─────────────────────────────────────────────────────
-- The optional ZIP of full-resolution photos is too large to stream through a
-- serverless response, so it is written here and handed out as a short-lived
-- signed URL. Paths are <company_id>/<project_id>/<packet>.zip. Not evidence
-- itself (the PDF is): it can be rebuilt at any time and lists every photo's
-- sha256 so each file can be checked against the packet.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('packet-exports', 'packet-exports', false, 52428800, array['application/zip'])
on conflict (id) do nothing;

create policy "packet-exports: company members can read their exports"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'packet-exports'
    and (storage.foldername(name))[1] = (select public.auth_company_id())::text
  );
