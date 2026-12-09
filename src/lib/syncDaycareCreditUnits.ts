import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Db = Pick<SupabaseClient<Database>, "from">;

export type SyncDaycareCreditUnitsResult = {
  creditId: string;
  linkedSessions: number;
  unitsConsumed: number;
  previousConsumed: number;
  status: string;
};

export const DAYCARE_PACKAGE_EXHAUSTED_PREFIX = "DAYCARE_PACKAGE_EXHAUSTED:";

export function isDaycarePackageExhaustedError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return message.includes(DAYCARE_PACKAGE_EXHAUSTED_PREFIX);
}

/** Cap consumed at units_total so the DB check constraint still holds. */
export function cappedUnitsConsumed(linkedSessions: number, unitsTotal: number): number {
  const linked = Math.max(0, Math.floor(linkedSessions));
  const total = Math.max(0, Math.floor(unitsTotal));
  return Math.min(linked, total);
}

export function nextCreditStatus(params: {
  currentStatus: string;
  unitsConsumed: number;
  unitsTotal: number;
}): string {
  if (params.currentStatus === "revoked") return "revoked";
  if (params.unitsConsumed >= params.unitsTotal) return "depleted";
  if (params.currentStatus === "depleted" || params.currentStatus === "active") return "active";
  return params.currentStatus;
}

export function packageHasRemainingDays(daysUsed: number, totalDays: number): boolean {
  return cappedUnitsConsumed(daysUsed, totalDays) < Math.max(0, Math.floor(totalDays));
}

export type DaycarePackageCapacity = {
  id: string;
  pet_id: string;
  total_days: number;
  days_used: number;
  is_bonus?: boolean | null;
  is_shared_pool?: boolean | null;
};

/**
 * Packages that still have capacity for this pet (shared pool or matching pet_id).
 * days_used must already be derived from linked session count when possible.
 */
export function usableDaycarePackagesForPet<T extends DaycarePackageCapacity>(
  packages: readonly T[],
  petId: string,
): T[] {
  return packages.filter((pkg) => {
    if (pkg.is_bonus) return false;
    if (!packageHasRemainingDays(pkg.days_used, pkg.total_days)) return false;
    if (pkg.is_shared_pool) return true;
    return pkg.pet_id === petId;
  });
}

/**
 * Preferred package if still usable; otherwise the next usable package for the pet;
 * otherwise null (caller should bill a normal day / hourly / train).
 */
export function resolveDaycareCheckInPackageId<T extends DaycarePackageCapacity>(params: {
  preferredPackageId: string | null | undefined;
  packages: readonly T[];
  petId: string;
  excludePackageIds?: ReadonlySet<string> | readonly string[];
}): string | null {
  const excluded = new Set(
    params.excludePackageIds instanceof Set
      ? params.excludePackageIds
      : (params.excludePackageIds ?? []),
  );
  const usable = usableDaycarePackagesForPet(params.packages, params.petId).filter(
    (pkg) => !excluded.has(pkg.id),
  );
  if (
    params.preferredPackageId &&
    usable.some((pkg) => pkg.id === params.preferredPackageId)
  ) {
    return params.preferredPackageId;
  }
  return usable[0]?.id ?? null;
}

/** Overlay days_used / units_remaining from linked session counts (read-side derive). */
export function withDerivedDaysUsedFromLinkedSessions<
  T extends { id: string; total_days: number; days_used: number; units_remaining: number },
>(packages: readonly T[], linkedCountByPackageId: ReadonlyMap<string, number>): T[] {
  return packages.map((pkg) => {
    const linked = linkedCountByPackageId.get(pkg.id);
    if (linked == null) return pkg;
    const days_used = cappedUnitsConsumed(linked, pkg.total_days);
    return {
      ...pkg,
      days_used,
      units_remaining: Math.max(0, pkg.total_days - days_used),
    };
  });
}

/**
 * Count daycare_sessions linked to each package_id.
 * Returns a map only for ids that appear in the input list (missing → 0).
 */
export async function countLinkedSessionsByPackageIds(
  db: Db,
  packageIds: readonly string[],
): Promise<Map<string, number>> {
  const unique = [...new Set(packageIds.filter(Boolean))];
  const counts = new Map<string, number>(unique.map((id) => [id, 0]));
  if (unique.length === 0) return counts;

  const { data, error } = await db
    .from("daycare_sessions")
    .select("package_id")
    .in("package_id", unique);
  if (error) throw error;

  for (const row of data ?? []) {
    const id = row.package_id;
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * Throws when the credit already has linked sessions >= units_total.
 * Call before inserting a session that would link package_id.
 */
export async function assertDaycarePackageHasCapacity(
  db: Db,
  packageId: string,
): Promise<void> {
  const { data: credit, error: creditErr } = await db
    .from("service_credits")
    .select("id, units_total, service_code, status")
    .eq("id", packageId)
    .maybeSingle();
  if (creditErr) throw creditErr;
  if (!credit) {
    throw new Error(`${DAYCARE_PACKAGE_EXHAUSTED_PREFIX} Package not found`);
  }
  if (
    credit.service_code !== "daycare_full_day" &&
    credit.service_code !== "daycare_hourly"
  ) {
    return;
  }
  if (credit.status === "revoked") {
    throw new Error(`${DAYCARE_PACKAGE_EXHAUSTED_PREFIX} Package is revoked`);
  }

  const { count, error: countErr } = await db
    .from("daycare_sessions")
    .select("id", { count: "exact", head: true })
    .eq("package_id", packageId);
  if (countErr) throw countErr;

  const linked = count ?? 0;
  if (linked >= credit.units_total) {
    throw new Error(
      `${DAYCARE_PACKAGE_EXHAUSTED_PREFIX} Package has no remaining days (${linked}/${credit.units_total})`,
    );
  }
}

/**
 * Set service_credits.units_consumed (UI days_used) from the count of
 * daycare_sessions currently linked via package_id. Call after any insert,
 * update, or delete that changes package_id.
 */
export async function syncDaycareCreditUnitsFromSessions(
  db: Db,
  creditId: string | null | undefined,
): Promise<SyncDaycareCreditUnitsResult | null> {
  if (!creditId) return null;

  const { data: credit, error: creditErr } = await db
    .from("service_credits")
    .select("id, units_total, units_consumed, status, service_code")
    .eq("id", creditId)
    .maybeSingle();
  if (creditErr) throw creditErr;
  if (!credit) return null;

  // Only daycare packages — grooming credits must not be rewritten from sessions.
  if (
    credit.service_code !== "daycare_full_day" &&
    credit.service_code !== "daycare_hourly"
  ) {
    return null;
  }

  const { count, error: countErr } = await db
    .from("daycare_sessions")
    .select("id", { count: "exact", head: true })
    .eq("package_id", creditId);
  if (countErr) throw countErr;

  const linkedSessions = count ?? 0;
  const unitsConsumed = cappedUnitsConsumed(linkedSessions, credit.units_total);
  const status = nextCreditStatus({
    currentStatus: credit.status,
    unitsConsumed,
    unitsTotal: credit.units_total,
  });

  if (unitsConsumed === credit.units_consumed && status === credit.status) {
    return {
      creditId,
      linkedSessions,
      unitsConsumed,
      previousConsumed: credit.units_consumed,
      status,
    };
  }

  const { error: updateErr } = await db
    .from("service_credits")
    .update({ units_consumed: unitsConsumed, status })
    .eq("id", creditId);
  if (updateErr) throw updateErr;

  return {
    creditId,
    linkedSessions,
    unitsConsumed,
    previousConsumed: credit.units_consumed,
    status,
  };
}

/** Sync each distinct credit id (skips nulls). */
export async function syncDaycareCreditUnitsForIds(
  db: Db,
  creditIds: readonly (string | null | undefined)[],
): Promise<SyncDaycareCreditUnitsResult[]> {
  const unique = [...new Set(creditIds.filter((id): id is string => !!id))];
  const results: SyncDaycareCreditUnitsResult[] = [];
  for (const id of unique) {
    const result = await syncDaycareCreditUnitsFromSessions(db, id);
    if (result) results.push(result);
  }
  return results;
}
