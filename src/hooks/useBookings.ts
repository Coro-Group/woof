import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "@/hooks/useDebounce";
import { syncInvoiceDueDateForBooking } from "@/lib/invoiceDueDate";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { extractErrorMessage } from "@/lib/bookingAvailabilityErrors";
import { withoutDogSizeColumn } from "@/lib/dogSizeNotes";
import { recentCreateCutoffIso, reuseRecentCall, sameIdSet } from "@/lib/recentCreate";
import { PET_CARE_NOTES_SELECT } from "@/lib/petCareNotes";

type Booking = Database["public"]["Tables"]["bookings"]["Row"];
type BookingInsert = Database["public"]["Tables"]["bookings"]["Insert"];
type BookingUpdate = Database["public"]["Tables"]["bookings"]["Update"];
type Room = Database["public"]["Tables"]["rooms"]["Row"];
type BookingPetInsert = Database["public"]["Tables"]["booking_pets"]["Insert"];

export type BookingPetDetail = {
  pet_id: string;
  feeding_notes: string | null;
  medication_notes: string | null;
  special_instructions: string | null;
  pets: {
    name: string;
    other_notes: string | null;
    feeding_notes: string | null;
    medication_notes: string | null;
    behaviour_notes: string | null;
    feeding_instructions: string | null;
    medications: string | null;
    behavioural_notes: string | null;
    special_alerts: Database["public"]["Tables"]["pets"]["Row"]["special_alerts"];
  } | null;
};

export type BookingWithDetails = Booking & {
  rooms: Room | null;
  owners: { first_name: string; last_name: string; other_notes: string | null } | null;
  booking_pets: BookingPetDetail[];
  /** Populated via `booking_items(count)` for calendar badges */
  booking_items?: { count: number }[];
};

const BOOKING_BASE_SELECT =
  `*, rooms(*), owners(first_name, last_name, other_notes), booking_pets(pet_id, feeding_notes, medication_notes, special_instructions, pets(name, other_notes, ${PET_CARE_NOTES_SELECT}, special_alerts))`;

export const BOOKING_DETAIL_SELECT =
  `${BOOKING_BASE_SELECT}, booking_items(count)`;

/** Payload accepted by useCreateBooking — booking fields + pet_ids to link */
export type CreateBookingPayload = Omit<BookingInsert, "id" | "created_at" | "updated_at"> & {
  pet_ids: string[];
  pet_care_by_pet_id?: Record<
    string,
    {
      feeding_notes?: string | null;
      medication_notes?: string | null;
      special_instructions?: string | null;
    }
  >;
};

export function isAssessmentRequiredError(error: unknown): boolean {
  return extractErrorMessage(error, "").includes("has not passed behavioural assessment");
}

export const queryKeys = {
  bookings: (startDate: string, endDate: string) =>
    ["bookings", startDate, endDate] as const,
  ownerBookings: (ownerId: string) => ["bookings", "owner", ownerId] as const,
  petBookings: (petId: string) => ["bookings", "pet", petId] as const,
  rooms: () => ["rooms"] as const,
  bookingRoomAssignments: (startDate: string, endDate: string) =>
    ["booking_room_assignments", startDate, endDate] as const,
};

/** Segment from `booking_room_assignments` — used by the boarding calendar for imported stays. */
export type CalendarRoomAssignment = {
  id: string;
  booking_id: string;
  room_id: string;
  start_date: string;
  end_date: string;
  rooms: Room;
  bookings: BookingWithDetails;
};

export function useBookings(startDate: string, endDate: string) {
  return useQuery({
    queryKey: queryKeys.bookings(startDate, endDate),
    enabled: !!startDate && !!endDate,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bookings")
        .select(BOOKING_DETAIL_SELECT)
        .lte("check_in_date", endDate)
        .gte("check_out_date", startDate)
        .neq("status", "cancelled")
        .order("check_in_date", { ascending: true });

      if (error) {
        if (error.message?.includes("booking_items")) {
          const { data: d2, error: e2 } = await supabase
            .from("bookings")
            .select(BOOKING_BASE_SELECT)
            .lte("check_in_date", endDate)
            .gte("check_out_date", startDate)
            .neq("status", "cancelled")
            .order("check_in_date", { ascending: true });
          if (e2) throw e2;
          return d2 as BookingWithDetails[];
        }
        throw error;
      }
      return data as BookingWithDetails[];
    },
  });
}

const BOARDING_SEARCH_SELECT =
  "id, booking_ref, owner_id, check_in_date, check_out_date, status, owners(first_name, last_name), booking_pets(pets(name))";

export type BoardingBookingSearchHit = {
  id: string;
  booking_ref: string | null;
  check_in_date: string;
  check_out_date: string;
  status: string;
  owners: { first_name: string; last_name: string } | null;
  booking_pets: { pets: { name: string } | null }[];
};

/** Search boarding stays by ref, owner name/phone, or pet name (for hub calendar/list). */
export function useBoardingBookingSearch(searchTerm: string) {
  const q = useDebounce(searchTerm.trim(), 300);
  return useQuery({
    queryKey: ["bookings", "boardingSearch", q] as const,
    enabled: q.length >= 2,
    queryFn: async () => {
      const pat = `%${q}%`;
      const orOwners = `first_name.ilike.${pat},last_name.ilike.${pat},phone.ilike.${pat}`;
      const merged: BoardingBookingSearchHit[] = [];
      const seen = new Set<string>();

      const pushRows = (rows: BoardingBookingSearchHit[] | null | undefined) => {
        for (const row of rows ?? []) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          merged.push(row);
        }
      };

      const { data: byRef, error: e1 } = await supabase
        .from("bookings")
        .select(BOARDING_SEARCH_SELECT)
        .eq("booking_type", "boarding")
        .ilike("booking_ref", pat)
        .neq("status", "cancelled")
        .order("check_in_date", { ascending: false })
        .limit(12);

      if (e1) throw e1;
      pushRows((byRef ?? []) as BoardingBookingSearchHit[]);

      const { data: ownerRows, error: e2 } = await supabase
        .from("owners")
        .select("id")
        .or(orOwners)
        .limit(12);

      if (e2) throw e2;

      const ownerIds = ownerRows?.map((o) => o.id) ?? [];
      if (ownerIds.length) {
        const { data: byOwner, error: e3 } = await supabase
          .from("bookings")
          .select(BOARDING_SEARCH_SELECT)
          .eq("booking_type", "boarding")
          .in("owner_id", ownerIds)
          .neq("status", "cancelled")
          .order("check_in_date", { ascending: false })
          .limit(12);

        if (e3) throw e3;
        pushRows((byOwner ?? []) as BoardingBookingSearchHit[]);
      }

      const { data: petRows, error: e4 } = await supabase
        .from("pets")
        .select("id")
        .ilike("name", pat)
        .limit(20);

      if (e4) throw e4;

      const petIds = petRows?.map((p) => p.id) ?? [];
      if (petIds.length) {
        const { data: bpRows, error: e5 } = await supabase
          .from("booking_pets")
          .select("booking_id")
          .in("pet_id", petIds);

        if (e5) throw e5;

        const bookingIds = [...new Set((bpRows ?? []).map((r) => r.booking_id))];
        if (bookingIds.length) {
          const { data: byPet, error: e6 } = await supabase
            .from("bookings")
            .select(BOARDING_SEARCH_SELECT)
            .eq("booking_type", "boarding")
            .in("id", bookingIds)
            .neq("status", "cancelled")
            .order("check_in_date", { ascending: false })
            .limit(12);

          if (e6) throw e6;
          pushRows((byPet ?? []) as BoardingBookingSearchHit[]);
        }
      }

      merged.sort((a, b) => b.check_in_date.localeCompare(a.check_in_date));
      return merged.slice(0, 12);
    },
  });
}

export function useBookingById(bookingId: string | null) {
  return useQuery({
    queryKey: ["bookings", "byId", bookingId] as const,
    enabled: !!bookingId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bookings")
        .select(BOOKING_DETAIL_SELECT)
        .eq("id", bookingId!)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as BookingWithDetails | null;
    },
  });
}

/** Past and upcoming stays for a customer profile (includes cancelled). */
export function useOwnerBookings(ownerId: string) {
  return useQuery({
    queryKey: queryKeys.ownerBookings(ownerId),
    enabled: !!ownerId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("bookings")
        .select(BOOKING_DETAIL_SELECT)
        .eq("owner_id", ownerId)
        .order("check_in_date", { ascending: false })
        .order("check_out_date", { ascending: false })
        .limit(80);

      if (error) {
        if (error.message?.includes("booking_items")) {
          const { data: d2, error: e2 } = await supabase
            .from("bookings")
            .select(BOOKING_BASE_SELECT)
            .eq("owner_id", ownerId)
            .order("check_in_date", { ascending: false })
            .order("check_out_date", { ascending: false })
            .limit(80);
          if (e2) throw e2;
          return d2 as BookingWithDetails[];
        }
        throw error;
      }
      return data as BookingWithDetails[];
    },
  });
}

/** Stays that include this pet (includes cancelled). Full booking_pets rows for shared stays. */
export function usePetBookings(petId: string) {
  return useQuery({
    queryKey: queryKeys.petBookings(petId),
    enabled: !!petId,
    queryFn: async () => {
      const { data: links, error: e1 } = await supabase
        .from("booking_pets")
        .select("booking_id")
        .eq("pet_id", petId)
        .limit(200);

      if (e1) throw e1;
      const bookingIds = [...new Set((links ?? []).map((r) => r.booking_id))];
      if (bookingIds.length === 0) return [] as BookingWithDetails[];

      const { data, error } = await supabase
        .from("bookings")
        .select(BOOKING_DETAIL_SELECT)
        .in("id", bookingIds)
        .order("check_in_date", { ascending: false })
        .order("check_out_date", { ascending: false })
        .limit(80);

      if (error) {
        if (error.message?.includes("booking_items")) {
          const { data: d2, error: e2 } = await supabase
            .from("bookings")
            .select(BOOKING_BASE_SELECT)
            .in("id", bookingIds)
            .order("check_in_date", { ascending: false })
            .order("check_out_date", { ascending: false })
            .limit(80);
          if (e2) throw e2;
          return d2 as BookingWithDetails[];
        }
        throw error;
      }
      return data as BookingWithDetails[];
    },
  });
}

const CALENDAR_ASSIGNMENT_SELECT = `
  id,
  booking_id,
  room_id,
  start_date,
  end_date,
  rooms (*),
  bookings (${BOOKING_BASE_SELECT})
`;

export function useBookingRoomAssignments(
  startDate: string,
  endDate: string,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: queryKeys.bookingRoomAssignments(startDate, endDate),
    enabled: options?.enabled ?? (!!startDate && !!endDate),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("booking_room_assignments")
        .select(CALENDAR_ASSIGNMENT_SELECT)
        .lte("start_date", endDate)
        .gte("end_date", startDate);

      if (error) throw error;

      return (data ?? []).filter((row) => {
        const booking = row.bookings as BookingWithDetails | null;
        if (!booking || booking.status === "cancelled") return false;
        if (booking.booking_type && booking.booking_type !== "boarding") return false;
        return true;
      }) as CalendarRoomAssignment[];
    },
  });
}

function filterCalendarRoomAssignments(rows: unknown[]): CalendarRoomAssignment[] {
  return rows.filter((row) => {
    const assignment = row as CalendarRoomAssignment;
    const booking = assignment.bookings as BookingWithDetails | null;
    if (!booking || booking.status === "cancelled") return false;
    if (booking.booking_type && booking.booking_type !== "boarding") return false;
    return true;
  }) as CalendarRoomAssignment[];
}

/** All BRA rows for bookings in the calendar window (not only segments overlapping the window). */
export function useBookingRoomAssignmentsForBookings(
  bookingIds: string[],
  options?: { enabled?: boolean },
) {
  const sortedIds = [...bookingIds].sort();
  return useQuery({
    queryKey: ["booking_room_assignments", "by-bookings", sortedIds] as const,
    enabled: (options?.enabled ?? true) && sortedIds.length > 0,
    queryFn: async () => {
      const chunkSize = 80;
      const all: CalendarRoomAssignment[] = [];
      for (let i = 0; i < sortedIds.length; i += chunkSize) {
        const chunk = sortedIds.slice(i, i + chunkSize);
        const { data, error } = await supabase
          .from("booking_room_assignments")
          .select(CALENDAR_ASSIGNMENT_SELECT)
          .in("booking_id", chunk);
        if (error) throw error;
        all.push(...filterCalendarRoomAssignments(data ?? []));
      }
      return all;
    },
  });
}

export function useRooms() {
  return useQuery({
    queryKey: queryKeys.rooms(),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("rooms")
        .select("*")
        .eq("is_active", true)
        .order("wing", { ascending: true })
        .order("room_number", { ascending: true });

      if (error) throw error;
      return data as Room[];
    },
  });
}

/** Fetches ALL rooms regardless of active status — used by the admin table */
export function useAllRooms() {
  return useQuery({
    queryKey: ["rooms", "all"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("rooms")
        .select("*")
        .order("display_name", { ascending: true })
        .order("wing", { ascending: true })
        .order("room_number", { ascending: true });

      if (error) throw error;
      return data as Room[];
    },
  });
}

type RoomUpdate = Database["public"]["Tables"]["rooms"]["Update"];
type RoomInsert = Database["public"]["Tables"]["rooms"]["Insert"];

export function useUpdateRoom() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...updates }: RoomUpdate & { id: string }) => {
      const { data, error } = await supabase
        .from("rooms")
        .update(updates)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      return data as Room;
    },
    onSuccess: (data) => {
      queryClient.setQueryData<Room[]>(["rooms", "all"], (old) =>
        old ? old.map((r) => (r.id === data.id ? data : r)) : old,
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.rooms() });
    },
  });
}

export function useCreateRoom() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (payload: RoomInsert) => {
      const { data, error } = await supabase.from("rooms").insert(payload).select().single();
      if (error) throw error;
      return data as Room;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rooms"] });
    },
  });
}

export function useDeleteRoom() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: string) => {
      const { data: linkedBookings, error: checkErr } = await supabase
        .from("bookings")
        .select("id")
        .eq("room_id", id)
        .limit(1);
      if (checkErr) throw checkErr;
      if (linkedBookings && linkedBookings.length > 0) {
        throw new Error("Cannot delete a room that has bookings assigned to it.");
      }

      const { error } = await supabase.from("rooms").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["rooms"] });
    },
  });
}

async function insertBookingOrReuse(
  payload: BookingInsert,
  petIds: string[],
  petCareByPetId: CreateBookingPayload["pet_care_by_pet_id"],
): Promise<Booking> {
  let recentQuery = supabase
    .from("bookings")
    .select("*")
    .eq("owner_id", payload.owner_id)
    .eq("check_in_date", payload.check_in_date)
    .eq("check_out_date", payload.check_out_date)
    .eq("booking_type", payload.booking_type ?? "boarding")
    .gte("created_at", recentCreateCutoffIso())
    .order("created_at", { ascending: false })
    .limit(5);
  recentQuery = payload.room_id
    ? recentQuery.eq("room_id", payload.room_id)
    : recentQuery.is("room_id", null);
  if (payload.boarding_type) recentQuery = recentQuery.eq("boarding_type", payload.boarding_type);

  const { data: recent, error: recentErr } = await recentQuery;
  if (recentErr) throw recentErr;

  for (const candidate of recent ?? []) {
    const { data: linked, error: petsErr } = await supabase
      .from("booking_pets")
      .select("pet_id")
      .eq("booking_id", candidate.id);
    if (petsErr) throw petsErr;
    if (sameIdSet((linked ?? []).map((row) => row.pet_id), petIds)) {
      return candidate;
    }
  }

  const { data: booking, error: bookingError } = await supabase
    .from("bookings")
    .insert(payload)
    .select()
    .single();

  if (bookingError) {
    throw bookingError;
  }

  if (petIds.length > 0) {
    const bookingPets: BookingPetInsert[] = petIds.map((pet_id) => ({
      booking_id: booking.id,
      pet_id,
      feeding_notes: petCareByPetId?.[pet_id]?.feeding_notes ?? null,
      medication_notes: petCareByPetId?.[pet_id]?.medication_notes ?? null,
      special_instructions: petCareByPetId?.[pet_id]?.special_instructions ?? null,
    }));

    const { error: petsError } = await supabase
      .from("booking_pets")
      .insert(bookingPets);

    if (petsError) {
      await supabase.from("bookings").delete().eq("id", booking.id);
      throw petsError;
    }
  }

  return booking as Booking;
}

export function useCreateBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      pet_ids,
      pet_care_by_pet_id,
      ...bookingData
    }: CreateBookingPayload) => {
      const payload: BookingInsert = {
        ...withoutDogSizeColumn(bookingData),
        booking_type: bookingData.booking_type ?? "boarding",
      };
      const petKey = [...pet_ids].sort().join(",");
      return reuseRecentCall(
        `booking:${payload.owner_id}:${payload.check_in_date}:${payload.check_out_date}:${payload.room_id ?? ""}:${payload.boarding_type ?? ""}:${petKey}`,
        () => insertBookingOrReuse(payload, pet_ids, pet_care_by_pet_id),
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

/** Link one or more existing pets to an existing booking (skips pets already on the booking). */
export function useAddPetsToBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      booking_id,
      pet_ids,
      pet_care_by_pet_id,
    }: {
      booking_id: string;
      pet_ids: string[];
      pet_care_by_pet_id?: CreateBookingPayload["pet_care_by_pet_id"];
    }) => {
      if (pet_ids.length === 0) return [] as string[];

      const { data: existing, error: existingError } = await supabase
        .from("booking_pets")
        .select("pet_id")
        .eq("booking_id", booking_id);

      if (existingError) throw existingError;

      const alreadyLinked = new Set((existing ?? []).map((r) => r.pet_id));
      const newPetIds = pet_ids.filter((id) => !alreadyLinked.has(id));
      if (newPetIds.length === 0) return [] as string[];

      const rows: BookingPetInsert[] = newPetIds.map((pet_id) => ({
        booking_id,
        pet_id,
        feeding_notes: pet_care_by_pet_id?.[pet_id]?.feeding_notes ?? null,
        medication_notes: pet_care_by_pet_id?.[pet_id]?.medication_notes ?? null,
        special_instructions: pet_care_by_pet_id?.[pet_id]?.special_instructions ?? null,
      }));

      const { error } = await supabase.from("booking_pets").insert(rows);
      if (error) throw error;

      return newPetIds;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

export function useUpdateBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, ...updates }: BookingUpdate & { id: string }) => {
      const payload = withoutDogSizeColumn(updates);
      const { data, error } = await supabase
        .from("bookings")
        .update(payload)
        .eq("id", id)
        .select()
        .single();

      if (error) throw error;
      if (updates.check_in_date) {
        await syncInvoiceDueDateForBooking(id, updates.check_in_date);
      }
      return data as Booking;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

export function useCheckIn() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (bookingId: string) => {
      const { data, error } = await supabase
        .from("bookings")
        .update({
          status: "checked_in",
          actual_check_in_at: new Date().toISOString(),
        })
        .eq("id", bookingId)
        .select()
        .single();

      if (error) throw error;
      await syncInvoiceDueDateForBooking(bookingId, data.check_in_date);
      return data as Booking;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

export function useCheckOut() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (bookingId: string) => {
      const { data, error } = await supabase
        .from("bookings")
        .update({
          status: "checked_out",
          actual_check_out_at: new Date().toISOString(),
        })
        .eq("id", bookingId)
        .select()
        .single();

      if (error) throw error;
      return data as Booking;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

export function useUndoCheckOut() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (bookingId: string) => {
      const { data, error } = await supabase
        .from("bookings")
        .update({
          status: "checked_in",
          actual_check_out_at: null,
        })
        .eq("id", bookingId)
        .select()
        .single();

      if (error) throw error;
      return data as Booking;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}

/** Revert check-in while keeping the booking active (confirmed, not cancelled). */
export function useUndoCheckIn() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (bookingId: string) => {
      const { data, error } = await supabase
        .from("bookings")
        .update({
          status: "confirmed",
          actual_check_in_at: null,
        })
        .eq("id", bookingId)
        .select()
        .single();

      if (error) throw error;
      return data as Booking;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bookings"] });
    },
  });
}
