-- Read-only: active daycare packages where days_used (units_consumed)
-- does not match the number of linked daycare_sessions.
-- Run in Supabase SQL editor. Does not write.

SELECT
  sc.id AS credit_id,
  sc.service_code,
  sc.status,
  sc.units_total AS total_days,
  sc.units_consumed AS days_used,
  coalesce(linked.session_count, 0) AS linked_sessions,
  coalesce(linked.session_count, 0) - sc.units_consumed AS drift,
  sc.expires_at,
  p.name AS pet_name,
  o.first_name,
  o.last_name,
  o.id AS owner_id,
  pd.display_name AS package_name
FROM public.service_credits sc
LEFT JOIN LATERAL (
  SELECT count(*)::int AS session_count
  FROM public.daycare_sessions ds
  WHERE ds.package_id = sc.id
) linked ON true
LEFT JOIN public.pets p ON p.id = sc.pet_id
LEFT JOIN public.owners o ON o.id = p.owner_id
LEFT JOIN public.purchase_groups pg ON pg.id = sc.purchase_group_id
LEFT JOIN public.package_definitions pd ON pd.id = pg.package_definition_id
WHERE sc.service_code IN ('daycare_full_day', 'daycare_hourly')
  AND sc.is_bonus = false
  AND sc.status IN ('active', 'depleted')
  AND coalesce(linked.session_count, 0) IS DISTINCT FROM sc.units_consumed
ORDER BY abs(coalesce(linked.session_count, 0) - sc.units_consumed) DESC,
         o.last_name,
         o.first_name,
         p.name;

-- Optional one-row heal for a single credit (edit the uuid), after reviewing:
-- SELECT public.sync_daycare_credit_units_from_sessions('CREDIT-UUID-HERE');
-- (requires the trigger SQL function to be installed)
--
-- Or without the function:
-- UPDATE public.service_credits sc
-- SET units_consumed = LEAST(
--       (SELECT count(*) FROM daycare_sessions ds WHERE ds.package_id = sc.id),
--       sc.units_total
--     ),
--     status = CASE
--       WHEN LEAST(
--         (SELECT count(*) FROM daycare_sessions ds WHERE ds.package_id = sc.id),
--         sc.units_total
--       ) >= sc.units_total THEN 'depleted'
--       ELSE 'active'
--     END
-- WHERE sc.id = 'CREDIT-UUID-HERE'
--   AND sc.status <> 'revoked';
