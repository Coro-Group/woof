import {
  GROOMING_BOARD_END_MINUTES,
  GROOMING_BOARD_START_MINUTES,
  parseTimeToMinutes,
} from "@/lib/groomingScheduleUtils";
import { formatMinutes12 } from "@/lib/groomingBoardUi";

/** Visit used for same-station overlap: half-open [start, start + duration). */
export type GroomingOverlapVisit = {
  id: string;
  station_id: string | null | undefined;
  appointment_time: string | null | undefined;
  duration_minutes?: number | null;
  status?: string | null;
  no_show?: boolean | null;
};

export type StationAvailability = {
  id: string;
  name: string;
  free: boolean;
};

export type ScheduleSuggestion = {
  stationId: string;
  stationName: string;
  timeHHMM: string;
  /** True when the suggested time differs from the requested start. */
  timeChanged: boolean;
};

function minutesToHHMM(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = Math.round(totalMin % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Half-open range overlap: [aStart, aEnd) vs [bStart, bEnd). */
export function rangesOverlapHalfOpen(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function isActiveVisit(v: GroomingOverlapVisit): boolean {
  if (v.no_show) return false;
  if ((v.status ?? "").toLowerCase() === "cancelled") return false;
  return true;
}

/**
 * Active visits on the same station whose [start, start+duration) overlaps the candidate.
 * Excludes cancelled, no-show, and the appointment itself.
 */
export function findStationOverlaps(
  candidate: {
    id?: string | null;
    stationId: string;
    startMinutes: number;
    durationMinutes: number;
  },
  others: readonly GroomingOverlapVisit[],
): GroomingOverlapVisit[] {
  const end = candidate.startMinutes + Math.max(1, candidate.durationMinutes);
  return others.filter((o) => {
    if (candidate.id && o.id === candidate.id) return false;
    if (!isActiveVisit(o)) return false;
    if (o.station_id !== candidate.stationId) return false;
    const start = parseTimeToMinutes(o.appointment_time);
    if (start == null) return false;
    const oEnd = start + Math.max(1, o.duration_minutes ?? 60);
    return rangesOverlapHalfOpen(candidate.startMinutes, end, start, oEnd);
  });
}

export function isStationBusyAt(params: {
  stationId: string;
  startHHMM: string;
  durationMinutes: number;
  visits: readonly GroomingOverlapVisit[];
  excludeAppointmentId?: string | null;
}): boolean {
  const start = parseTimeToMinutes(params.startHHMM);
  if (start == null) return false;
  return (
    findStationOverlaps(
      {
        id: params.excludeAppointmentId,
        stationId: params.stationId,
        startMinutes: start,
        durationMinutes: params.durationMinutes,
      },
      params.visits,
    ).length > 0
  );
}

/** Active stations with free/busy for the requested slot. */
export function stationAvailabilityForSlot(params: {
  stations: readonly { id: string; name: string }[];
  startHHMM: string;
  durationMinutes: number;
  visits: readonly GroomingOverlapVisit[];
  excludeAppointmentId?: string | null;
}): StationAvailability[] {
  const start = parseTimeToMinutes(params.startHHMM);
  if (start == null || !params.startHHMM.trim()) {
    return params.stations.map((s) => ({ id: s.id, name: s.name, free: true }));
  }
  return params.stations.map((s) => ({
    id: s.id,
    name: s.name,
    free: !isStationBusyAt({
      stationId: s.id,
      startHHMM: params.startHHMM,
      durationMinutes: params.durationMinutes,
      visits: params.visits,
      excludeAppointmentId: params.excludeAppointmentId,
    }),
  }));
}

/** First HH:MM (15-min steps from `fromHHMM`) that fits on a station without overlap. */
export function firstFreeTimeOnStation(params: {
  stationId: string;
  durationMinutes: number;
  visits: readonly GroomingOverlapVisit[];
  excludeAppointmentId?: string | null;
  fromHHMM?: string | null;
  stepMinutes?: number;
}): string | null {
  const step = params.stepMinutes ?? 15;
  const duration = Math.max(1, params.durationMinutes);
  const from =
    parseTimeToMinutes(params.fromHHMM) ?? GROOMING_BOARD_START_MINUTES;
  const slots: number[] = [];
  for (
    let m = GROOMING_BOARD_START_MINUTES;
    m + duration <= GROOMING_BOARD_END_MINUTES;
    m += step
  ) {
    slots.push(m);
  }
  const ordered = [
    ...slots.filter((m) => m >= from),
    ...slots.filter((m) => m < from),
  ];
  for (const start of ordered) {
    if (
      findStationOverlaps(
        {
          id: params.excludeAppointmentId,
          stationId: params.stationId,
          startMinutes: start,
          durationMinutes: duration,
        },
        params.visits,
      ).length === 0
    ) {
      return minutesToHHMM(start);
    }
  }
  return null;
}

/**
 * Prefer the requested time on the first free station (sort order).
 * If every station is busy then, find the earliest free station+time from that start.
 */
export function suggestFreeStationAndTime(params: {
  stations: readonly { id: string; name: string }[];
  startHHMM: string;
  durationMinutes: number;
  visits: readonly GroomingOverlapVisit[];
  excludeAppointmentId?: string | null;
}): ScheduleSuggestion | null {
  if (params.stations.length === 0) return null;
  const start = parseTimeToMinutes(params.startHHMM);
  if (start == null) {
    const first = params.stations[0];
    return {
      stationId: first.id,
      stationName: first.name,
      timeHHMM: minutesToHHMM(GROOMING_BOARD_START_MINUTES),
      timeChanged: true,
    };
  }

  for (const s of params.stations) {
    if (
      !isStationBusyAt({
        stationId: s.id,
        startHHMM: params.startHHMM,
        durationMinutes: params.durationMinutes,
        visits: params.visits,
        excludeAppointmentId: params.excludeAppointmentId,
      })
    ) {
      return {
        stationId: s.id,
        stationName: s.name,
        timeHHMM: params.startHHMM.slice(0, 5),
        timeChanged: false,
      };
    }
  }

  let best: ScheduleSuggestion | null = null;
  let bestMin = Number.POSITIVE_INFINITY;
  for (const s of params.stations) {
    const free = firstFreeTimeOnStation({
      stationId: s.id,
      durationMinutes: params.durationMinutes,
      visits: params.visits,
      excludeAppointmentId: params.excludeAppointmentId,
      fromHHMM: params.startHHMM,
    });
    if (!free) continue;
    const freeMin = parseTimeToMinutes(free);
    if (freeMin == null) continue;
    // Prefer times at/after requested start; wrap-around times rank after.
    const rank = freeMin >= start ? freeMin : freeMin + 24 * 60;
    if (rank < bestMin) {
      bestMin = rank;
      best = {
        stationId: s.id,
        stationName: s.name,
        timeHHMM: free,
        timeChanged: free.slice(0, 5) !== params.startHHMM.slice(0, 5),
      };
    }
  }
  return best;
}

export function formatSuggestionLabel(suggestion: ScheduleSuggestion): string {
  const time = formatMinutes12(parseTimeToMinutes(suggestion.timeHHMM) ?? 0);
  if (suggestion.timeChanged) {
    return `${suggestion.stationName} at ${time}`;
  }
  return `${suggestion.stationName} (free at ${time})`;
}
