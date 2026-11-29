-- ─────────────────────────────────────────────────────────────────────────────
-- C13 — a document kind for credit notes
--
-- Its own migration on purpose: Postgres will not let a transaction USE an enum
-- value it added, and `db push` runs each file in one transaction. The invoice
-- migration that follows (20261128000004) is the first to use 'credit_note'.
-- ─────────────────────────────────────────────────────────────────────────────

alter type public.document_kind add value if not exists 'credit_note';
