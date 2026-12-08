/** Physical grooming tables on the floor (calendar columns). */
export const GROOMING_STATION_COUNT = 2;

export const GROOMING_STATION_LABELS = ["Table 1", "Table 2"] as const;

export type GroomingStationNumber = 1 | 2;

export type GroomingStationChoice = GroomingStationNumber | "auto";

const META_PREFIXES = [
  "services:",
  "grooming date:",
  "discount:",
  "estimated pickup:",
  "station:",
  "moved:",
] as const;

/** Prior schedule-move audit lines kept in appointment notes. */
export function scheduleMoveHistoryFromNotes(notes: string | null | undefined): string[] {
  if (!notes) return [];
  return notes
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.toLowerCase().startsWith("moved:"));
}

/** One-line move audit: from → to, staff, time. */
export function formatScheduleMoveLine(params: {
  fromDate: string;
  fromTime: string | null | undefined;
  fromStation: string;
  toDate: string;
  toTime: string | null | undefined;
  toStation: string;
  staff: string;
  at?: Date;
}): string {
  const fmtTime = (t: string | null | undefined) => {
    if (!t?.trim()) return "unscheduled";
    const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
    if (!m) return t.trim();
    const h = Number(m[1]);
    const min = Number(m[2]);
    const suffix = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    return `${h12}:${String(min).padStart(2, "0")} ${suffix}`;
  };
  const when = params.at ?? new Date();
  const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")} ${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}`;
  const from = `${params.fromDate} ${fmtTime(params.fromTime)} ${params.fromStation}`;
  const to = `${params.toDate} ${fmtTime(params.toTime)} ${params.toStation}`;
  const staff = params.staff.trim() || "staff";
  return `Moved: ${from} → ${to} by ${staff} at ${stamp}`;
}

export function scheduleChanged(params: {
  fromDate: string;
  fromTime: string | null | undefined;
  fromStationId: string | null | undefined;
  toDate: string;
  toTime: string | null | undefined;
  toStationId: string | null | undefined;
}): boolean {
  const normTime = (t: string | null | undefined) => {
    if (!t?.trim()) return "";
    const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
    return m ? `${m[1].padStart(2, "0")}:${m[2]}` : t.trim();
  };
  return (
    params.fromDate !== params.toDate ||
    normTime(params.fromTime) !== normTime(params.toTime) ||
    (params.fromStationId ?? null) !== (params.toStationId ?? null)
  );
}

export function groomingStationLabel(station: GroomingStationNumber): string {
  return GROOMING_STATION_LABELS[station - 1];
}

export function groomingStationColumnKey(station: GroomingStationNumber): string {
  return `station:${station}`;
}

export function parseGroomingStationFromNotes(
  notes: string | null | undefined,
): GroomingStationNumber | null {
  if (!notes) return null;
  const line = notes
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.toLowerCase().startsWith("station:"));
  if (!line) return null;
  const raw = line.slice("station:".length).trim();
  if (raw === "1" || /^table\s*1$/i.test(raw)) return 1;
  if (raw === "2" || /^table\s*2$/i.test(raw)) return 2;
  return null;
}

export function formatGroomingStationMetaLine(station: GroomingStationNumber): string {
  return `Station: ${station}`;
}

export function parseGroomingMeta(notes: string | null | undefined): {
  services: string[];
  groomingDate: string | null;
  estimatedPickup: string | null;
  station: GroomingStationNumber | null;
} {
  if (!notes) {
    return { services: [], groomingDate: null, estimatedPickup: null, station: null };
  }
  const lines = notes
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const servicesLine = lines.find((l) => l.toLowerCase().startsWith("services:"));
  const groomingDateLine = lines.find((l) =>
    l.toLowerCase().startsWith("grooming date:"),
  );
  const estimatedPickupLine = lines.find((l) =>
    l.toLowerCase().startsWith("estimated pickup:"),
  );
  const services = servicesLine
    ? servicesLine
        .slice("services:".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const groomingDate = groomingDateLine
    ? groomingDateLine.slice("grooming date:".length).trim() || null
    : null;
  const estimatedPickup = estimatedPickupLine
    ? estimatedPickupLine.slice("estimated pickup:".length).trim() || null
    : null;
  return {
    services,
    groomingDate,
    estimatedPickup,
    station: parseGroomingStationFromNotes(notes),
  };
}

/** User-entered visit notes with system meta lines stripped. */
export function userVisitNotesFromStored(notes: string | null): string {
  if (!notes) return "";
  return notes
    .split("\n")
    .filter((l) => !META_PREFIXES.some((p) => l.toLowerCase().trimStart().startsWith(p)))
    .join("\n")
    .trim();
}
