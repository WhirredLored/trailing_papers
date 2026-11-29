-- ─────────────────────────────────────────────────────────────────────────────
-- C13 fix — the invoice freeze trigger refused every credit note's PDF pointer
--
-- 20261128000004's invoice_freeze() refused any update leaving balance < 0. A
-- credit note's balance is negative by construction (total ≤ 0, nothing paid),
-- so the write-once pdf_document_id update record_document() makes after issue
-- was rejected and no credit note could get its document. Found by
-- lib/invoice-db.test.ts on its first run against the live project.
--
-- The rule it was meant to enforce is "applying a payment or a credit must not
-- take an invoice below zero", so it now checks exactly that: only when
-- amount_paid_cents or credited_cents changes. Everything else is unchanged.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.invoice_freeze()
returns trigger
language plpgsql
as $fn$
begin
  if TG_OP = 'DELETE' then
    if OLD.status = 'draft' then return OLD; end if;
    if coalesce(current_setting('papertrail.purging', true), '') = OLD.id::text then return OLD; end if;
    raise exception 'Invoice % is % and cannot be deleted; void it or issue a credit note (Law 8).',
      coalesce(OLD.number_text, OLD.id::text), OLD.status using errcode = '42501';
  end if;

  if NEW.company_id is distinct from OLD.company_id
  or NEW.project_id is distinct from OLD.project_id
  or NEW.kind is distinct from OLD.kind
  or NEW.created_at is distinct from OLD.created_at
  or NEW.created_by is distinct from OLD.created_by then
    raise exception 'Invoice % identity is immutable.', OLD.id using errcode = '42501';
  end if;

  if OLD.status = 'draft' then
    if NEW.status <> 'draft' and coalesce(current_setting('papertrail.issuing', true), '') <> OLD.id::text then
      raise exception 'Invoice % can only leave draft through issue_invoice().', OLD.id using errcode = '42501';
    end if;
    return NEW;
  end if;

  if NEW.estimate_id is distinct from OLD.estimate_id
  or NEW.number is distinct from OLD.number
  or NEW.number_text is distinct from OLD.number_text
  or NEW.credits_invoice_id is distinct from OLD.credits_invoice_id
  or NEW.title is distinct from OLD.title
  or NEW.issue_date is distinct from OLD.issue_date
  or NEW.due_date is distinct from OLD.due_date
  or NEW.terms is distinct from OLD.terms
  or NEW.notes is distinct from OLD.notes
  or NEW.subtotal_cents is distinct from OLD.subtotal_cents
  or NEW.tax_portion_cents is distinct from OLD.tax_portion_cents
  or NEW.total_cents is distinct from OLD.total_cents
  or NEW.contract_total_cents is distinct from OLD.contract_total_cents
  or NEW.billed_before_cents is distinct from OLD.billed_before_cents
  or NEW.issued_at is distinct from OLD.issued_at then
    raise exception 'Invoice % was issued and is immutable (Law 3). Void it or issue a credit note.',
      OLD.number_text using errcode = '42501';
  end if;

  if OLD.pdf_document_id is not null and NEW.pdf_document_id is distinct from OLD.pdf_document_id then
    raise exception 'Invoice % already has its PDF snapshot.', OLD.number_text using errcode = '42501';
  end if;
  if NEW.credited_cents < OLD.credited_cents then
    raise exception 'Invoice % credited amount cannot decrease.', OLD.number_text using errcode = '42501';
  end if;
  -- Only when money is being applied. (A stored generated column is not yet
  -- recalculated in a BEFORE trigger, so the balance is computed here.)
  if (NEW.amount_paid_cents is distinct from OLD.amount_paid_cents
      or NEW.credited_cents is distinct from OLD.credited_cents)
     and NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents < 0 then
    raise exception 'Invoice % would be over-credited or over-paid (balance %).', OLD.number_text,
      NEW.total_cents - NEW.amount_paid_cents - NEW.credited_cents
      using errcode = '23514';
  end if;

  if NEW.status is distinct from OLD.status then
    if not (
         (OLD.status = 'issued' and NEW.status in ('partially_paid', 'paid', 'void', 'written_off'))
      or (OLD.status = 'partially_paid' and NEW.status in ('paid', 'written_off'))
    ) then
      raise exception 'Illegal invoice transition % → % on %.', OLD.status, NEW.status, OLD.number_text
        using errcode = '42501';
    end if;
  end if;
  return NEW;
end;
$fn$;
