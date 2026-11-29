import { describe, expect, it } from "vitest";
import {
  isReusedCreate,
  normalizeClockTime,
  recentCreateCutoffIso,
  RECENT_CREATE_WINDOW_MS,
  sameIdSet,
  sameInvoiceLine,
} from "@/lib/recentCreate";

describe("recentCreate", () => {
  it("uses a 30 second window", () => {
    const now = Date.parse("2026-11-28T10:00:00.000Z");
    expect(RECENT_CREATE_WINDOW_MS).toBe(30_000);
    expect(recentCreateCutoffIso(now)).toBe("2026-11-28T09:59:30.000Z");
  });

  it("treats clock times with or without seconds as the same", () => {
    expect(normalizeClockTime("9:20")).toBe("09:20");
    expect(normalizeClockTime("09:20:00")).toBe("09:20");
    expect(normalizeClockTime(null)).toBe("");
  });

  it("recognises a row created before this request", () => {
    const started = Date.parse("2026-11-28T10:00:00.000Z");
    expect(isReusedCreate("2026-11-28T09:59:50.000Z", started)).toBe(true);
    expect(isReusedCreate("2026-11-28T10:00:00.100Z", started)).toBe(false);
  });

  it("matches the same pet ids regardless of order", () => {
    expect(sameIdSet(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameIdSet(["a"], ["a", "b"])).toBe(false);
  });

  it("matches an invoice line by description, quantity, price and service", () => {
    expect(sameInvoiceLine(
      {
        description: "Full groom — Cashew — 28 Nov 2026",
        quantity: 1,
        unit_price: 150,
        pricing_key: null,
        service_type: "grooming",
      },
      {
        description: "Full groom — Cashew — 28 Nov 2026",
        quantity: 1,
        unitPrice: 150,
        serviceType: "grooming",
      },
    )).toBe(true);
    expect(sameInvoiceLine(
      {
        description: "Full groom — Cashew — 28 Nov 2026",
        quantity: 1,
        unit_price: 150,
        service_type: "grooming",
      },
      {
        description: "Full groom — Mochi — 28 Nov 2026",
        quantity: 1,
        unitPrice: 150,
        serviceType: "grooming",
      },
    )).toBe(false);
  });
});
