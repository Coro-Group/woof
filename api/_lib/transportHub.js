// The transport hub (admin-essentials, "AE").
//
// Dispatchers plan every brand's vans on AE's Master board and Desk. Woof keeps
// requests, the schedule, and regulars, and hands AE the runs through
// /api/transport-partner (Bearer AE_TRANSPORT_PARTNER_SECRET):
//
//   * sync  — dogs that ride, their regulars, and every dated change for the next
//             weeks. AE shows them tagged "Woof".
//   * quote — offer times for a new one-off, from AE's own quote (Master first,
//             then Voltlines routes).
//
// Switched OFF unless TRANSPORT_HUB_ENABLED is exactly "true". Nothing runs on a schedule.
// buildHubSync() is pure so it is tested alone.

import { timingSafeEqual } from "node:crypto";

export const HUB_PREFIX = "woof:";
export const SYNC_DAYS = 56;
export const WOOF_SITE = "AQ";

export function hubEnabled(env = process.env) {
  return env.TRANSPORT_HUB_ENABLED === "true";
}

export function hubConfigured(env = process.env) {
  return !!env.AE_TRANSPORT_PARTNER_URL && !!env.AE_TRANSPORT_PARTNER_SECRET;
}

/**
 * AE asking Woof to sync now (op "kick", 27 Nov 2026): dispatch changed one of our dogs
 * there — its pin, a new transport profile — and Woof only learns it from a sync's
 * answer. Bearer AE_TRANSPORT_PARTNER_SECRET, the secret Woof already sends AE.
 * Constant-time compare; no secret set → nobody.
 */
export function aeKickAuthorized(authorization, env = process.env) {
  const secret = env.AE_TRANSPORT_PARTNER_SECRET;
  if (!secret) return false;
  const header = String(authorization ?? "");
  if (!header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function hubPost(body, env = process.env, fetchImpl = fetch) {
  const res = await fetchImpl(env.AE_TRANSPORT_PARTNER_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.AE_TRANSPORT_PARTNER_SECRET}`,
      "Content-Type": "application/json",
      "User-Agent": "Woof-App/1.0 (transport hub)",
    },
    body: JSON.stringify({ partner: "woof", ...body }),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const err = new Error(parsed?.error || `The hub answered ${res.status}`);
    err.status = res.status;
    err.details = parsed?.details ?? null;
    err.code = parsed?.code ?? null;
    throw err;
  }
  return parsed;
}

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function slotStartMin(time) {
  if (!time) return null;
  const [h] = String(time).split(":").map(Number);
  return Number.isInteger(h) && h >= 0 && h < 24 ? h * 60 : null;
}

const ownerName = (o) => [o?.first_name, o?.last_name].map((v) => String(v ?? "").trim()).filter(Boolean).join(" ") || null;

const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** ownerPhone / ownerEmail / addressLine — each only when the owner has one. */
function ownerContact(o) {
  const out = {};
  const phone = text(o?.phone);
  const email = text(o?.email);
  const address = text(o?.address);
  if (phone) out.ownerPhone = phone;
  if (email) out.ownerEmail = email;
  if (address) out.addressLine = address;
  return out;
}

/**
 * What the dog's box on AE's Master shows, as an MSH / LG box does (23 Nov 2026): the
 * owner's address line, and the standing note — the household's transport notes, then
 * the dog's own driver note. Sent for every dog, on Voltlines or not.
 */
export function clientHome(pet) {
  const out = {};
  const address = text(pet?.owner?.address);
  const note = [text(pet?.owner?.transport_notes), text(pet?.driver_note)].filter(Boolean).join("\n");
  if (address) out.addressLine = address;
  if (note) out.transportNote = note;
  // What the dog looks like, for its Voltlines driver note on AE (breed · colour · gender · size).
  const looks = { breed: text(pet?.breed), colour: text(pet?.colour), gender: text(pet?.gender), size: text(pet?.size ?? pet?.size_category) };
  if (Object.values(looks).some(Boolean)) out.pet = looks;
  return out;
}

/**
 * AE's sync body from Woof's requests, regulars, and the day the schedule shows.
 * One facility (Al Quoz), so every dog is site AQ.
 */
export function buildHubSync({ from, to, regulars, days, pets, openPets = [], allowPinless = false }) {
  const notSent = [];
  const usedPets = new Set();
  const note = (what, petId, reason) => notSent.push({ what, petId, pet: pets.get(petId)?.name ?? null, reason });
  const ref = (...parts) => `${HUB_PREFIX}${parts.join(":")}`;
  const hasProfile = (petId) => !!pets.get(petId)?.voltlines_passenger_id;
  // allowPinless (AE advertises "pinless_clients"): a dog with no Voltlines profile still goes,
  // as a client without a passengerId. It only has to be a dog Woof knows.
  const linked = (petId) => (allowPinless ? pets.has(petId) : hasProfile(petId));
  const use = (petId) => usedPets.add(petId);

  const rules = [];
  for (const rg of regulars) {
    if (rg.ends_on && rg.ends_on < from) continue;
    if (rg.transfer_to_branch_id) {
      note("regular", rg.pet_id, "cross-facility regular — Woof has one site");
      continue;
    }
    if (!linked(rg.pet_id)) {
      note("regular", rg.pet_id, "not on Voltlines");
      continue;
    }
    use(rg.pet_id);
    for (const direction of rg.direction === "both" ? ["pickup", "dropoff"] : [rg.direction]) {
      const time = direction === "pickup" ? rg.pickup_time : rg.dropoff_time;
      const ws = direction === "pickup" ? rg.pickup_window_start_min : rg.dropoff_window_start_min;
      const we = direction === "pickup" ? rg.pickup_window_end_min : rg.dropoff_window_end_min;
      rules.push({
        ref: ref("regular", rg.id, direction),
        clientRef: ref("pet", rg.pet_id),
        weekday: rg.weekday,
        direction,
        startMin: slotStartMin(time),
        windowStartMin: ws ?? null,
        windowEndMin: ws != null ? we ?? null : null,
        effectiveFrom: rg.starts_on ?? null,
        effectiveTo: rg.ends_on ?? null,
        note: rg.notes ?? null,
      });
    }
  }

  const requests = [];
  const seen = new Set();
  const push = (row, petId) => {
    if (seen.has(row.ref)) return;
    seen.add(row.ref);
    use(petId);
    requests.push(row);
  };
  for (const { date, stops } of days) {
    const covered = new Set(
      stops
        .filter((s) => (s.source === "regular" || s.source === "request") && !s.struck)
        .map((s) => `${s.pet_id}|${s.direction}`),
    );
    for (const s of stops) {
      if (!s.pet_id || !s.direction) continue;
      const clientRef = ref("pet", s.pet_id);
      const base = { clientRef, direction: s.direction, date };
      if (!linked(s.pet_id)) {
        if (s.source !== "skip" && s.source !== "moved" && !s.struck) note(`${s.source} ${date}`, s.pet_id, "not on Voltlines");
        continue;
      }
      if (s.source === "regular") {
        if (s.struck && s.purpose !== "transfer") {
          push({ ...base, ref: ref("off", s.source_id, s.pet_id, date, s.direction), kind: "cancel", note: `Woof: ${s.struck}` }, s.pet_id);
        }
        continue;
      }
      if (s.source === "skip" || s.source === "moved") {
        push({ ...base, ref: ref(s.source, s.source_id, s.pet_id, date), kind: "cancel", note: s.note ?? null }, s.pet_id);
        continue;
      }
      if (s.source === "request") {
        if (s.struck) continue; // cancelled, or a home trip a boarding stay pauses
        // AE plans only what has been agreed: a request still received or offered waits.
        // Its dog goes as a client all the same, so AE can offer it times (23 Nov 2026).
        if (s.status && s.status !== "approved") {
          use(s.pet_id);
          continue;
        }
        if (s.purpose === "transfer") {
          note(`branch move ${date}`, s.pet_id, "cross-facility move — Woof has one site");
          continue;
        }
        const location =
          s.location_text && s.location_lat != null && s.location_lng != null
            ? { label: s.location_text, lat: s.location_lat, lng: s.location_lng }
            : null;
        if (s.location_text && !location) {
          note(`trip ${date}`, s.pet_id, "a different address with no pin");
          continue;
        }
        push(
          {
            ...base,
            ref: ref("request", s.source_id, s.pet_id),
            kind: "one_off",
            startMin: slotStartMin(s.run_time),
            // A half-past home trip's one-hour window (9:30–10:30 in the 9–10 slot); AE
            // promises it instead of the slot. Vet legs keep their own times out of it.
            ...(s.purpose === "regular" && s.window_start_min != null && s.window_end_min - s.window_start_min === 60
              ? { windowStartMin: s.window_start_min, windowEndMin: s.window_end_min }
              : {}),
            note: [s.purpose === "vet" ? "Vet" : null, s.note].filter(Boolean).join(" · ") || null,
            ...(location ? { location } : {}),
          },
          s.pet_id,
        );
        continue;
      }
      if (s.source === "daycare" || s.source === "boarding") {
        if (covered.has(`${s.pet_id}|${s.direction}`)) continue;
        push(
          {
            ...base,
            ref: ref(s.source, s.source_id, s.pet_id, s.direction),
            kind: "one_off",
            startMin: null,
            note: s.source === "boarding" ? `Boarding ${s.note ?? ""}`.trim() : "Daycare transport",
          },
          s.pet_id,
        );
      }
    }
  }

  // Dogs on a request still waiting (received / offered) — a new regular is not on any
  // day yet — go as clients with nothing to plan, so AE can quote them (23 Nov 2026).
  for (const o of openPets) if (o.petId && linked(o.petId)) use(o.petId);

  const clients = [...usedPets].map((petId) => {
    const pet = pets.get(petId);
    return {
      ref: ref("pet", petId),
      // Pinless: passengerId only when the dog is on Voltlines (a positive integer).
      ...(!allowPinless
        ? { passengerId: Number(pet.voltlines_passenger_id) }
        : Number.isInteger(Number(pet.voltlines_passenger_id)) && Number(pet.voltlines_passenger_id) > 0
          ? { passengerId: Number(pet.voltlines_passenger_id) }
          : {}),
      petName: pet.name,
      ownerName: ownerName(pet.owner),
      site: WOOF_SITE,
      lat: pet.owner?.pin_lat ?? null,
      lng: pet.owner?.pin_lng ?? null,
      // When and how the pin was set: AE keeps a pin its dispatch saved over one that is
      // older, or only a copy ("voltlines" directory, "hub" from AE itself).
      pinUpdatedAt: pet.owner?.pin_lat != null ? pet.owner?.pin_updated_at ?? null : null,
      pinSource: pet.owner?.pin_lat != null ? pet.owner?.pin_source ?? null : null,
      ...(allowPinless ? ownerContact(pet.owner) : {}),
      ...clientHome(pet),
    };
  });

  return { body: { op: "sync", from, to, clients, rules, requests }, notSent };
}

/**
 * AE's op "crew" answer → the Schedule's per-dog check (Chris, 1 Dec 2026): which van,
 * driver and handler each of our dogs is drafted onto that day, as AE's own Schedule shows
 * on hover. AE names dogs by client ref ("woof:pet:<id>"); refs that are not one of ours
 * are dropped. `drafted` per direction: once true, a dog travelling that way with no stop
 * here is one the Desk's draft left out.
 */
export function crewFromHub(answer, prefix = HUB_PREFIX) {
  const petRef = `${prefix}pet:`;
  const crewPerson = (p) => (p && typeof p.name === "string" ? { name: p.name, phone: typeof p.phone === "string" && p.phone.trim() ? p.phone.trim() : null } : null);
  const stops = [];
  for (const s of Array.isArray(answer?.stops) ? answer.stops : []) {
    if (typeof s?.clientRef !== "string" || !s.clientRef.startsWith(petRef)) continue;
    if (s.direction !== "pickup" && s.direction !== "dropoff") continue;
    stops.push({
      petId: s.clientRef.slice(petRef.length),
      ref: typeof s.ref === "string" ? s.ref : null,
      direction: s.direction,
      van: s.van ?? null,
      trip: Number.isInteger(s.trip) ? s.trip : 1,
      status: typeof s.status === "string" ? s.status : "draft",
      vehicle: s.vehicle ?? null,
      driver: crewPerson(s.driver),
      handler: crewPerson(s.handler),
    });
  }
  return {
    available: true,
    drafted: { pickup: !!answer?.drafted?.pickup, dropoff: !!answer?.drafted?.dropoff },
    stops,
  };
}
