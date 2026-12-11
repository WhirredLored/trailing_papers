-- C15 — estimated hours come from hour-priced labor only.
--
-- 20261208000000_phases.sql counted a 'day' labor line as 8 hours. C08's
-- computeProfitability() (lib/estimate.ts) deliberately does not: "there is no
-- defensible constant to convert one into the other, and inventing one would put
-- a wrong number in front of a contractor scheduling a crew." The phase screen
-- and the estimate builder's hours panel must agree, so a day line now carries
-- no hours here either. Mirrored by lineHours() in lib/phase.ts.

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
    else null
  end
$$;
