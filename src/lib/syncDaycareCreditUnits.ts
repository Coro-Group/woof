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
