/** Window for treating a second identical create as the first one. */
export const RECENT_CREATE_WINDOW_MS = 30_000;

export function recentCreateCutoffIso(now = Date.now()): string {
  return new Date(now - RECENT_CREATE_WINDOW_MS).toISOString();
}

/** "9:20", "09:20:00" and "09:20" are the same clock time. */
export function normalizeClockTime(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const match = raw.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return raw;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

/**
 * True when the row was saved before this request started.
 * A 2s slack covers a server clock slightly behind the browser.
 */
export function isReusedCreate(createdAt: string, startedAtMs: number): boolean {
  const created = new Date(createdAt).getTime();
  if (Number.isNaN(created)) return false;
  return created + 2000 < startedAtMs;
}

export function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((id, index) => id === b[index]);
}

export function sameInvoiceLine(
  existing: {
    description: string;
    quantity: number;
    unit_price: number;
    pricing_key?: string | null;
    service_type?: string | null;
  },
  incoming: {
    description: string;
    quantity: number;
    unitPrice: number;
    pricingKey?: string | null;
    serviceType?: string | null;
  },
): boolean {
  return (
    existing.description === incoming.description &&
    Number(existing.quantity) === Number(incoming.quantity) &&
    Math.abs(Number(existing.unit_price) - Number(incoming.unitPrice)) < 0.009 &&
    (existing.pricing_key ?? null) === (incoming.pricingKey ?? null) &&
    (existing.service_type ?? null) === (incoming.serviceType ?? null)
  );
}

const recentResults = new Map<string, { at: number; promise: Promise<unknown> }>();

/**
 * Same-tab guard. A second identical call within 30 seconds receives the first
 * call's result instead of running again. A failed call is forgotten so a retry can proceed.
 */
function forgetRecentCall(key: string, promise: Promise<unknown>) {
  const current = recentResults.get(key);
  if (current?.promise === promise) recentResults.delete(key);
}

export function reuseRecentCall<T>(key: string, run: () => Promise<T>): Promise<T> {
  const hit = recentResults.get(key);
  if (hit && Date.now() - hit.at < RECENT_CREATE_WINDOW_MS) {
    return hit.promise as Promise<T>;
  }
  const at = Date.now();
  let promise!: Promise<T>;
  promise = run().then(
    (result) => {
      const failed =
        result != null &&
        typeof result === "object" &&
        "success" in result &&
        (result as { success?: boolean }).success === false;
      if (failed) forgetRecentCall(key, promise);
      return result;
    },
    (error: unknown) => {
      forgetRecentCall(key, promise);
      throw error;
    },
  );
  recentResults.set(key, { at, promise });
  return promise;
}
