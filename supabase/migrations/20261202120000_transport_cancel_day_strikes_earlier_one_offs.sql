-- A cancel-day ("skip") or a move strikes the one-offs already booked when it was
-- approved, here in the SQL, so the AE hub sync sees them struck (2 Dec 2026).
--
-- The Nov–Jan schedule was imported as dated one-offs. Cancelling a day saves a
-- cancel-day; it does not touch the one-off. mergeDemand struck it on Woof's own
-- screens, but the hub sync reads these rows raw: it sent AE the cancel AND the
-- still-approved one-off, AE kept the one-off ("replaced by that day's own booking"),
-- and the dog stayed on the Master.
--
-- Same rule as Petzania (migration 20261125135901): a one-off home trip is struck when
-- an approved cancel-day or move for that dog, day and direction came after it was
-- booked. A one-off booked after the cancel replaces the cancelled run. Branch moves
-- and vet legs that are their own stop are never struck. Regulars are still struck by
-- mergeDemand. Only a new `day_off` CTE and the request branch's `struck` change;
-- built from the live pg_get_functiondef.

CREATE OR REPLACE FUNCTION public.transport_day_demand(p_date date, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(source text, source_id uuid, branch_id uuid, owner_id uuid, pet_id uuid, direction text, run_time time without time zone, status text, location_text text, location_lat double precision, location_lng double precision, note text, purpose text, kind text, deadline_min integer, window_start_min integer, window_end_min integer, moved_date date, struck text, transfer_from_branch_id uuid, transfer_to_branch_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with allowed as (
    select b.id
    from public.branches b
    where ((select auth.uid()) is not null or (select auth.role()) = 'service_role')
      and (p_branch_id is null or b.id = p_branch_id)
  ),
  dirs as (
    select * from (values ('pickup'), ('dropoff')) as d(dir)
  ),
  boarding as (
    select bp.pet_id,
           case when b.check_in_date = p_date then 'dropoff'
                when b.check_out_date = p_date then 'pickup'
                else 'all' end as dirs
    from public.bookings b
    join public.booking_pets bp on bp.booking_id = b.id
    where coalesce(b.booking_type::text, 'boarding') = 'boarding'
      and (b.status::text in ('confirmed', 'checked_in')
           or (b.status::text = 'checked_out' and b.check_out_date = p_date))
      and b.check_in_date < b.check_out_date
      and p_date between b.check_in_date and b.check_out_date
  ),
  at_vet as (
    select unnest(v.pet_ids) as pet_id, 'all'::text as dirs
    from public.transport_vet_visit v
    where v.status in ('planned', 'at_vet')
      and v.visit_mode = 'admitted'
      and p_date > v.appointment_date
      and (v.return_date is null or p_date < v.return_date)
    union all
    select unnest(v.pet_ids), 'pickup'
    from public.transport_vet_visit v
    where v.status in ('planned', 'at_vet')
      and v.visit_mode = 'admitted'
      and v.return_date = p_date
    union all
    select unnest(v.pet_ids), 'dropoff'
    from public.transport_vet_visit v
    where v.status in ('planned', 'at_vet')
      and v.appointment_date = p_date
      and (v.visit_mode = 'admitted' or v.return_to = 'owner_collects')
  ),
  -- Approved cancel-days and moves off this day, with when they were approved. Only
  -- ones on the dog's home run (mergeDemand's pet|direction key: not a branch move, not
  -- a vet leg that is its own stop).
  day_off as (
    select rp.pet_id, r.direction, coalesce(r.decided_at, r.created_at) as at,
           case when r.kind = 'change' then 'Moved to ' || r.service_date::text else 'Cancelled' end as why
    from public.transport_request r
    join public.transport_request_pet rp on rp.request_id = r.id
    where r.status = 'approved'
      and ((r.kind = 'cancel' and r.cadence = 'one_off' and r.service_date = p_date)
           or (r.kind = 'change' and r.from_date = p_date))
      and r.purpose is distinct from 'transfer'
      and not (r.purpose = 'vet' and (r.deadline_min is not null or r.direction = 'pickup'))
      and r.branch_id in (select id from allowed)
      and (p_branch_id is null or r.branch_id = p_branch_id)
  )
  select 'regular', rg.id, rg.branch_id, rg.owner_id, rg.pet_id, d.dir,
         case d.dir when 'pickup' then rg.pickup_time else rg.dropoff_time end,
         'scheduled', null::text, null::double precision, null::double precision, rg.notes,
         case when rg.transfer_to_branch_id is not null then 'transfer' else 'regular' end,
         null::text, null::int,
         case d.dir when 'pickup' then rg.pickup_window_start_min else rg.dropoff_window_start_min end,
         case d.dir when 'pickup' then rg.pickup_window_end_min else rg.dropoff_window_end_min end,
         null::date,
         case
           when rg.paused_from is not null and p_date >= rg.paused_from
                and (rg.paused_until is null or p_date <= rg.paused_until) then 'Paused'
           when exists (select 1 from boarding x where x.pet_id = rg.pet_id and x.dirs in ('all', d.dir)) then 'Boarding'
           when exists (select 1 from at_vet a where a.pet_id = rg.pet_id and (a.dirs = 'all' or a.dirs = d.dir)) then 'At the vet'
         end,
         case when rg.transfer_to_branch_id is null then null::uuid
              when d.dir = 'pickup' then rg.branch_id else rg.transfer_to_branch_id end,
         case when rg.transfer_to_branch_id is null then null::uuid
              when d.dir = 'pickup' then rg.transfer_to_branch_id else rg.branch_id end
  from public.transport_regular rg
  join dirs d on rg.direction in (d.dir, 'both')
  where rg.is_active
    and rg.weekday = extract(dow from p_date)::int
    and rg.starts_on <= p_date
    and (rg.ends_on is null or rg.ends_on >= p_date)
    and rg.branch_id in (select id from allowed)
    and (p_branch_id is null or rg.branch_id = p_branch_id)

  union all
  select 'request', r.id, r.branch_id, r.owner_id, rp.pet_id, r.direction,
         coalesce(make_time(r.window_start_min / 60, r.window_start_min % 60, 0),
                  (select make_time(s.start_min / 60, s.start_min % 60, 0) from public.transport_slots s where s.id = r.requested_slot_id)),
         r.status, r.location_text, r.location_lat, r.location_lng, r.notes,
         r.purpose, r.kind, r.deadline_min, r.window_start_min, r.window_end_min,
         case when r.kind = 'change' then r.from_date end,
         case
           when r.status = 'cancelled' then 'Cancelled'
           when r.purpose = 'regular' and r.location_text is null
                and exists (select 1 from boarding x where x.pet_id = rp.pet_id and x.dirs in ('all', r.direction)) then 'Boarding'
           when r.kind = 'one_off'
                and r.purpose is distinct from 'transfer'
                and not (r.purpose = 'vet' and (r.deadline_min is not null or r.direction = 'pickup'))
             then (select o.why from day_off o
                   where o.pet_id = rp.pet_id and o.direction = r.direction and o.at >= r.created_at
                   order by (o.why = 'Cancelled') desc, o.at desc
                   limit 1)
         end,
         r.transfer_from_branch_id, r.transfer_to_branch_id
  from public.transport_request r
  join public.transport_request_pet rp on rp.request_id = r.id
  where r.service_date = p_date
    and r.kind in ('one_off', 'change')
    and (r.status in ('received', 'offered', 'approved') or (r.status = 'cancelled' and r.purpose in ('vet', 'transfer')))
    and r.branch_id in (select id from allowed)
    and (p_branch_id is null or r.branch_id = p_branch_id)

  union all
  select 'skip', r.id, r.branch_id, r.owner_id, rp.pet_id, r.direction, null::time,
         r.status, null, null, null, r.notes,
         r.purpose, r.kind, null, null, null, null, null, null, null
  from public.transport_request r
  join public.transport_request_pet rp on rp.request_id = r.id
  where r.service_date = p_date
    and r.kind = 'cancel' and r.cadence = 'one_off' and r.status = 'approved'
    and r.branch_id in (select id from allowed)
    and (p_branch_id is null or r.branch_id = p_branch_id)

  union all
  select 'moved', r.id, r.branch_id, r.owner_id, rp.pet_id, r.direction, null::time,
         r.status, null, null, null, r.notes,
         r.purpose, r.kind, null, null, null, r.service_date, null, null, null
  from public.transport_request r
  join public.transport_request_pet rp on rp.request_id = r.id
  where r.from_date = p_date
    and r.kind = 'change' and r.status = 'approved'
    and r.branch_id in (select id from allowed)
    and (p_branch_id is null or r.branch_id = p_branch_id)

  union all
  select 'daycare', s.id, (select id from allowed limit 1), s.owner_id, s.pet_id, d.dir, null::time,
         'scheduled', null, null, null, null,
         'regular', null, null, null, null, null, null, null, null
  from public.daycare_sessions s
  join dirs d on (d.dir = 'pickup' and s.pickup_used) or (d.dir = 'dropoff' and s.dropoff_used)
  where s.session_date = p_date
    and (select id from allowed limit 1) is not null

  union all
  select 'boarding', b.id, (select id from allowed limit 1), b.owner_id, bp.pet_id, d.dir, null::time,
         'scheduled', null, null, null, b.booking_ref,
         'regular', null, null, null, null, null, null, null, null
  from public.bookings b
  join public.booking_pets bp on bp.booking_id = b.id
  join dirs d on (d.dir = 'pickup' and b.pickup_required and b.check_in_date = p_date)
              or (d.dir = 'dropoff' and b.dropoff_required and b.check_out_date = p_date)
  where b.status::text in ('confirmed', 'checked_in', 'checked_out')
    and (b.check_in_date = p_date or b.check_out_date = p_date)
    and (select id from allowed limit 1) is not null;
$function$;
