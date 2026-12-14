-- ─────────────────────────────────────────────────────────────────────────────
-- C19 — a document kind for evidence packets
--
-- Its own migration for the same reason as 20261128000003 (credit_note): a
-- transaction cannot use an enum value it added, and the next migration is the
-- first to use 'evidence_packet'.
-- ─────────────────────────────────────────────────────────────────────────────

alter type public.document_kind add value if not exists 'evidence_packet';
