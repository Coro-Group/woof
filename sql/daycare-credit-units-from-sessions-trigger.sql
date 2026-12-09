-- Derived days_used (service_credits.units_consumed) for daycare packages.
-- Recalculates from daycare_sessions.package_id on insert/update/delete.
-- Do NOT apply until reviewed — paste into Supabase SQL editor when ready.
--
-- Model: one linked daycare session = one package unit (matches planner check-in).
-- Caps at units_total to honour units_consumed_lte_total.
-- Leaves revoked credits untouched. Reactivates depleted → active when count drops.

BEGIN;

CREATE OR REPLACE FUNCTION public.sync_daycare_credit_units_from_sessions(p_credit_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
DECLARE
  v_credit public.service_credits%ROWTYPE;
  v_linked int;
  v_consumed int;
  v_status text;
BEGIN
  IF p_credit_id IS NULL THEN
    RETURN;
  END IF;

  SELECT *
  INTO v_credit
  FROM public.service_credits
  WHERE id = p_credit_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_credit.service_code IS DISTINCT FROM 'daycare_full_day'
     AND v_credit.service_code IS DISTINCT FROM 'daycare_hourly' THEN
    RETURN;
  END IF;

  IF v_credit.status = 'revoked' THEN
    RETURN;
  END IF;

  SELECT count(*)::int
  INTO v_linked
  FROM public.daycare_sessions
  WHERE package_id = p_credit_id;

  v_consumed := LEAST(GREATEST(v_linked, 0), v_credit.units_total);
  v_status := CASE
    WHEN v_consumed >= v_credit.units_total THEN 'depleted'
    ELSE 'active'
  END;

  IF v_credit.units_consumed IS DISTINCT FROM v_consumed
     OR v_credit.status IS DISTINCT FROM v_status THEN
    UPDATE public.service_credits
    SET units_consumed = v_consumed,
        status = v_status
    WHERE id = p_credit_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_daycare_sessions_sync_credit_units()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.sync_daycare_credit_units_from_sessions(NEW.package_id);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.package_id IS DISTINCT FROM OLD.package_id THEN
      PERFORM public.sync_daycare_credit_units_from_sessions(OLD.package_id);
      PERFORM public.sync_daycare_credit_units_from_sessions(NEW.package_id);
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.sync_daycare_credit_units_from_sessions(OLD.package_id);
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS daycare_sessions_sync_credit_units ON public.daycare_sessions;
CREATE TRIGGER daycare_sessions_sync_credit_units
  AFTER INSERT OR UPDATE OF package_id OR DELETE
  ON public.daycare_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_daycare_sessions_sync_credit_units();

-- Optional one-shot heal for existing drift — DO NOT run with the install above
-- unless you explicitly want to rewrite historic units_consumed. Paste separately:
-- DO $$
-- DECLARE r record;
-- BEGIN
--   FOR r IN
--     SELECT id FROM public.service_credits
--     WHERE service_code IN ('daycare_full_day', 'daycare_hourly')
--       AND status <> 'revoked'
--   LOOP
--     PERFORM public.sync_daycare_credit_units_from_sessions(r.id);
--   END LOOP;
-- END;
-- $$;

GRANT EXECUTE ON FUNCTION public.sync_daycare_credit_units_from_sessions(uuid) TO authenticated, service_role;

COMMIT;

-- After this trigger is live, app-side consume_service_credit on daycare check-in
-- still validates capacity, but units_consumed is re-derived from session links.
-- Prefer keeping consume for the insufficient-units guard, or switch check-in to
-- pre-check remaining units and rely solely on the trigger.
