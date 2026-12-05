import {
  isHourlyBillingDraft,
  isHourlyBillingInvoiced,
  parseDaycareBillingPath,
  type DaycareBillingPath,
} from "@/lib/daycareSessionMeta";
import { vatAmountFromGrossInclusive, netFromGrossInclusive } from "@/lib/vatConfig";
import {
  DAYCARE_HOURLY_UNIT_KEY,
  daycareHourlyInvoiceLineUnits,
  daycareHourlyPetSubtotal,
} from "@/lib/servicePricing";

export type DaycareSessionTypeChoice = "single" | "package" | "hourly" | "train";

/** Clock time HH:mm to minutes from midnight. */
export function clockToMinutes(clock: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** Same-day duration in hours. Returns null when check-out is not after check-in. */
export function durationHoursFromClock(checkIn: string, checkOut: string): number | null {
  const start = clockToMinutes(checkIn);
  const end = clockToMinutes(checkOut);
  if (start == null || end == null || end <= start) return null;
  return (end - start) / 60;
}

export function clockFromTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Local clock on the session date, stored as timestamptz. */
export function timestampOnSessionDate(sessionDate: string, clock: string): string | null {
  if (clockToMinutes(clock) == null) return null;
  const date = new Date(`${sessionDate.slice(0, 10)}T${clock}:00`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function sessionTypeFromSession(
  notes: string | null | undefined,
  packageId: string | null | undefined,
): DaycareSessionTypeChoice {
  const path = parseDaycareBillingPath(notes, packageId);
  if (path === "package") return "package";
  if (path === "hourly") return "hourly";
  if (path === "train") return "train";
  return "single";
}

export type HourlyEditDecision =
  | { action: "finalise" }
  | { action: "times_only" };

/**
 * Hourly save finalises a pending hourly session.
 * Single day, package, and train saves only store times.
 */
export function hourlyEditDecision(input: {
  selectedType: DaycareSessionTypeChoice;
  notes: string | null | undefined;
  packageId: string | null | undefined;
}): HourlyEditDecision {
  if (input.selectedType !== "hourly") return { action: "times_only" };
  if (input.packageId) return { action: "times_only" };
  const path: DaycareBillingPath | "package" = parseDaycareBillingPath(input.notes, input.packageId);
  if (path !== "hourly" && !isHourlyBillingDraft(input.notes)) return { action: "times_only" };
  if (isHourlyBillingInvoiced(input.notes)) return { action: "times_only" };
  return { action: "finalise" };
}

export function hourlyPlaceholderDescription(petName: string): string {
  return `Daycare hourly — ${petName} (hours pending)`;
}

export function hourlyChargePreview(hours: number, unitRate: number) {
  const priced = daycareHourlyPetSubtotal(hours, new Map([[DAYCARE_HOURLY_UNIT_KEY, unitRate]]));
  return {
    roundedHours: priced.roundedHours,
    unitRate: priced.unitRate,
    grossAed: priced.total,
    netAed: netFromGrossInclusive(priced.total),
    vatAed: vatAmountFromGrossInclusive(priced.total),
    pricingKey: priced.pricingKey,
  };
}

export function hourlyInvoiceLine(petName: string, hours: number, unitRate: number) {
  const priced = daycareHourlyPetSubtotal(hours, new Map([[DAYCARE_HOURLY_UNIT_KEY, unitRate]]));
  const units = daycareHourlyInvoiceLineUnits(priced.roundedHours, priced.unitRate);
  const hourLabel = Number.isInteger(units.roundedHours)
    ? String(units.roundedHours)
    : units.roundedHours.toLocaleString("en-AE", { minimumFractionDigits: 1, maximumFractionDigits: 3 });
  return {
    description: `Daycare hourly — ${petName} (${hourLabel} hr)`,
    quantity: units.quantity,
    unitPrice: units.unitPrice,
    lineTotal: units.lineTotal,
    pricingKey: priced.pricingKey,
    serviceType: "daycare" as const,
    roundedHours: units.roundedHours,
  };
}
