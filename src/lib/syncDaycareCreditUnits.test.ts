import { describe, expect, it } from "vitest";
import { cappedUnitsConsumed, nextCreditStatus } from "@/lib/syncDaycareCreditUnits";

describe("syncDaycareCreditUnits", () => {
  it("caps consumed at units_total", () => {
    expect(cappedUnitsConsumed(8, 10)).toBe(8);
    expect(cappedUnitsConsumed(12, 10)).toBe(10);
    expect(cappedUnitsConsumed(-1, 10)).toBe(0);
  });

  it("reactivates depleted credits when linked sessions drop", () => {
    expect(
      nextCreditStatus({ currentStatus: "depleted", unitsConsumed: 7, unitsTotal: 10 }),
    ).toBe("active");
    expect(
      nextCreditStatus({ currentStatus: "active", unitsConsumed: 10, unitsTotal: 10 }),
    ).toBe("depleted");
    expect(
      nextCreditStatus({ currentStatus: "revoked", unitsConsumed: 0, unitsTotal: 10 }),
    ).toBe("revoked");
  });
});
