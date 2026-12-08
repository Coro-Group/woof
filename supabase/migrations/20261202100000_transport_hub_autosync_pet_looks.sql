-- A dog's looks kick the transport hub sync (2 Dec 2026).
--
-- Breed, colour, gender and size now travel to AE on every sync (they print on the
-- dog's Voltlines driver note). Editing one of them kicks a sync within seconds, like
-- the driver note and address already do. Idempotent.

drop trigger if exists zz_transport_hub_autosync_upd on public.pets;
create trigger zz_transport_hub_autosync_upd after update on public.pets
  for each row execute function public.transport_hub_autosync_row(
    'voltlines_passenger_id', 'name', 'owner_id', 'driver_note', 'breed', 'colour', 'gender', 'size'
  );
