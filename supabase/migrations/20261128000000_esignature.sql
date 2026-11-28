-- ══════════════════════════════════════════════════════════════════════════════
-- C11 — e-signature with audit trail
--
-- Two tables:
--
--   audit_event — the append-only log Law 8 has always called for and no commit
--                 has needed until now. State changes on documents, signatures and
--                 (from C14) payments append here. Nothing updates or deletes it.
--
--   signature   — one ESIGN/UETA signing event. Written once by record_signature()
--                 and frozen by trigger: no update policy, no delete policy, and a
--                 trigger that refuses both even to the service role.
--
-- And one function, record_signature(), which writes the signature AND moves the
-- estimate and project forward in a single transaction (Law 5). A signature that
-- landed without its approval, or an approval without its signature, would be a
-- broken evidence chain; the function makes the pair indivisible.
-- ══════════════════════════════════════════════════════════════════════════════

-- ─── audit_event ─────────────────────────────────────────────────────────────

create table public.audit_event (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.company(id) on delete restrict,
  occurred_at   timestamptz not null default now(),

  -- What changed. entity_type is free text rather than an enum because every
  -- later commit (change orders, invoices, payments) adds kinds, and an enum
  -- migration per commit buys nothing a check constraint does not.
  entity_type   text not null check (entity_type ~ '^[a-z_]{1,40}$'),
  entity_id     uuid not null,
  action        text not null check (action ~ '^[a-z_.]{1,80}$'),

  -- Who. A staff member has a user id; a client signing through a share link has
  -- none, so the link and a free-text label (the name they typed) stand in.
  actor_user_id uuid references auth.users(id),
  actor_label   text check (actor_label is null or char_length(actor_label) <= 320),
  share_link_id uuid references public.share_link(id) on delete restrict,

  ip            inet,
  user_agent    text check (user_agent is null or char_length(user_agent) <= 1000),

  detail        jsonb not null default '{}'::jsonb
);

create index audit_event_company_idx on public.audit_event (company_id, occurred_at desc);
create index audit_event_entity_idx on public.audit_event (company_id, entity_type, entity_id, occurred_at);
create index audit_event_share_link_idx on public.audit_event (share_link_id) where share_link_id is not null;

alter table public.audit_event enable row level security;

create policy "audit_event: members can read their company log"
  on public.audit_event for select
  to authenticated
  using ( (select public.auth_company_id()) = company_id );

-- No insert, update or delete policy: the log is written by the server through
-- the service role, never by a browser.

create or replace function public.audit_event_guard()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    -- The same named-row purge escape as document and share_link, keyed to the
    -- company because the only legitimate caller is test teardown removing a
    -- whole fixture tenant.
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.company_id::text then
      return OLD;
    end if;
    raise exception 'Audit event % is evidence and cannot be deleted (Law 8).', OLD.id
      using errcode = '42501';
  end if;

  raise exception 'Audit event % is immutable (Law 8).', OLD.id
    using errcode = '42501';
end;
$fn$;

create trigger audit_event_guard
  before update or delete on public.audit_event
  for each row execute function public.audit_event_guard();

-- ─── signature ───────────────────────────────────────────────────────────────

create type public.signer_role as enum ('client', 'contractor');
create type public.signature_method as enum ('drawn', 'typed');

create table public.signature (
  id                       uuid primary key default gen_random_uuid(),
  company_id               uuid not null references public.company(id) on delete restrict,

  -- The exact issued document that was signed — the PDF row, not the estimate,
  -- because the signature attaches to bytes the signer could see and download.
  document_id              uuid not null references public.document(id) on delete restrict,

  -- How the signer reached the document. A client comes through a share link
  -- (Law 7: no account needed); a contractor comes through a staff session.
  share_link_id            uuid references public.share_link(id) on delete restrict,
  signer_user_id           uuid references auth.users(id),

  signer_name              text not null check (char_length(btrim(signer_name)) between 1 and 200),
  signer_email             text not null check (
                             char_length(signer_email) between 3 and 320
                             and signer_email ~ '^[^@\s]+@[^@\s]+$'
                           ),
  signer_role              public.signer_role not null,

  method                   public.signature_method not null,
  -- Drawn: a PNG in the documents bucket under <company_id>/signature/.
  -- Typed: the name as typed. Exactly one of the two, matching the method.
  signature_image_path     text check (signature_image_path is null or char_length(signature_image_path) between 1 and 500),
  typed_name               text check (typed_name is null or char_length(btrim(typed_name)) between 1 and 200),

  signed_at                timestamptz not null default now(),
  ip                       inet,
  user_agent               text check (user_agent is null or char_length(user_agent) <= 1000),

  -- Which disclosure the signer saw and when they accepted it, and which intent
  -- statement sat next to the button. Versions are constants in lib/esign.ts, so
  -- the text behind each version is in the repository's history.
  consent_shown_version    text not null check (char_length(consent_shown_version) between 1 and 80),
  consent_accepted_at      timestamptz not null,
  intent_statement_version text not null check (char_length(intent_statement_version) between 1 and 80),

  -- sha256 of the document bytes at the moment of signing. Copied from the
  -- document row by record_signature() only after the server re-hashed the stored
  -- file and found it matching, so this is a hash of what was actually signed.
  document_sha256          text not null check (document_sha256 ~ '^[0-9a-f]{64}$'),

  -- Everything else the certificate prints: timezone, review evidence, consent
  -- text hash, signing session id.
  audit_json               jsonb not null default '{}'::jsonb,

  created_at               timestamptz not null default now(),

  constraint signature_method_matches check (
    (method = 'drawn' and signature_image_path is not null and typed_name is null)
    or (method = 'typed' and typed_name is not null and signature_image_path is null)
  ),
  constraint signature_client_has_link check (
    signer_role <> 'client' or share_link_id is not null
  ),
  constraint signature_contractor_has_user check (
    signer_role <> 'contractor' or signer_user_id is not null
  ),
  constraint signature_consent_before_signing check (consent_accepted_at <= signed_at),

  -- A document is signed once per side. The second client signature on the same
  -- document collides here, however it was attempted.
  constraint signature_once_per_role unique (document_id, signer_role)
);

create index signature_company_idx on public.signature (company_id);
create index signature_document_idx on public.signature (company_id, document_id);

alter table public.signature enable row level security;

create policy "signature: members can read their company signatures"
  on public.signature for select
  to authenticated
  using ( (select public.auth_company_id()) = company_id );

-- No insert, update or delete policy. Signatures are written by
-- record_signature() through the server, and never changed afterwards.

create or replace function public.signature_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.document_id::text then
      return OLD;
    end if;
    raise exception
      'Signature % cannot be deleted. A signing event is evidence (Law 8).', OLD.id
      using errcode = '42501';
  end if;

  raise exception
    'Signature % is immutable (Law 3). A correction is a new document and a new signature.', OLD.id
    using errcode = '42501';
end;
$fn$;

create trigger signature_freeze
  before update or delete on public.signature
  for each row execute function public.signature_freeze();

-- ─── record_signature ────────────────────────────────────────────────────────
--
-- Writes the signature and its consequences atomically:
--
--   client     → estimate issued → approved; project advances to approved
--   contractor → requires the client's signature to exist first (countersignature)
--
-- The document row is locked FOR SHARE and the estimate FOR UPDATE, so two
-- concurrent client signatures serialize: the second waits, then fails on the
-- signature_once_per_role constraint or on the estimate no longer being issued.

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

  -- The hash the caller verified against the stored bytes must be the hash the
  -- document was recorded with. Anything else means the file and the record
  -- disagree, and nothing should be signed until a human has looked.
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

    -- Advance, never regress: a project already scheduled or underway (an
    -- approved revision on a running job) keeps its later status.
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

  return v_signature;
end;
$fn$;

revoke execute on function public.record_signature(
  uuid, uuid, uuid, uuid, text, text, public.signer_role, public.signature_method,
  text, text, inet, text, text, timestamptz, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.record_signature(
  uuid, uuid, uuid, uuid, text, text, public.signer_role, public.signature_method,
  text, text, inet, text, text, timestamptz, text, text, jsonb
) to service_role;

-- ─── purge paths (test teardown only) ────────────────────────────────────────
-- Same shape as purge_document(): SECURITY INVOKER, so only a caller that already
-- bypasses RLS can delete anything, and EXECUTE narrowed to service_role.

create or replace function public.purge_signatures(p_document_id uuid)
returns integer
language plpgsql
security invoker
as $fn$
declare
  v_purged integer;
begin
  perform set_config('papertrail.purging', p_document_id::text, true);
  delete from public.signature where document_id = p_document_id;
  get diagnostics v_purged = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_purged;
end;
$fn$;

revoke execute on function public.purge_signatures(uuid) from public, anon, authenticated;
grant execute on function public.purge_signatures(uuid) to service_role;

create or replace function public.purge_company_audit(p_company_id uuid)
returns integer
language plpgsql
security invoker
as $fn$
declare
  v_purged integer;
begin
  perform set_config('papertrail.purging', p_company_id::text, true);
  delete from public.audit_event where company_id = p_company_id;
  get diagnostics v_purged = row_count;
  perform set_config('papertrail.purging', '', true);
  return v_purged;
end;
$fn$;

revoke execute on function public.purge_company_audit(uuid) from public, anon, authenticated;
grant execute on function public.purge_company_audit(uuid) to service_role;
