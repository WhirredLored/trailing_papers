-- ─────────────────────────────────────────────────────────────────────────────
-- C11 — the `signatures` bucket, for drawn signature images
--
-- The `documents` bucket is application/pdf only (20260917000000), which is
-- right for it and wrong for a hand-drawn signature PNG. Rather than widen the
-- documents bucket's MIME allowlist — and with it what could be stored where a
-- client-facing PDF is expected — drawn signatures get a bucket of their own.
--
-- Declared in SQL, as CLAUDE.md requires: storage.buckets is an ordinary table
-- and `db push` connects as a role that may insert into it.
--
-- Private, PNG only, 1 MB ceiling (lib/esign.ts caps uploads far below that).
-- ─────────────────────────────────────────────────────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('signatures', 'signatures', false, 1048576, array['image/png'])
on conflict (id) do nothing;

-- Paths are <company_id>/<document_id>/<signer_role>-<uuid>.png, so the first
-- segment is the tenancy boundary, the same as documents and company-assets.
--
-- Read only, and only for the tenant. No insert, update or delete policy: images
-- are written once by the signing route through the service role, so no browser
-- session can place or replace a signature image.
create policy "signatures: company members can read their signature images"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'signatures'
    and (storage.foldername(name))[1] = (select public.auth_company_id())::text
  );
