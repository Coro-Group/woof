import { describe, expect, it } from "vitest";
import {
  cappedUnitsConsumed,
  isDaycarePackageExhaustedError,
  nextCreditStatus,
  packageHasRemainingDays,
  resolveDaycareCheckInPackageId,
  usableDaycarePackagesForPet,
  withDerivedDaysUsedFromLinkedSessions,
  DAYCARE_PACKAGE_EXHAUSTED_PREFIX,
} from "@/lib/syncDaycareCreditUnits";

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

  it("detects exhausted package errors", () => {
    expect(
      isDaycarePackageExhaustedError(
        new Error(`${DAYCARE_PACKAGE_EXHAUSTED_PREFIX} Package has no remaining days`),
      ),
    ).toBe(true);
    expect(isDaycarePackageExhaustedError(new Error("other"))).toBe(false);
  });

  it("derives days_used from linked session counts on read", () => {
    const pkgs = [
      { id: "a", total_days: 10, days_used: 3, units_remaining: 7 },
      { id: "b", total_days: 5, days_used: 1, units_remaining: 4 },
    ];
    const linked = new Map([
      ["a", 10],
      ["b", 2],
    ]);
    const derived = withDerivedDaysUsedFromLinkedSessions(pkgs, linked);
    expect(derived[0]).toMatchObject({ days_used: 10, units_remaining: 0 });
    expect(derived[1]).toMatchObject({ days_used: 2, units_remaining: 3 });
  });

  it("filters usable packages and resolves preferred → next → null", () => {
    const packages = [
      {
        id: "full",
        pet_id: "pet-1",
        total_days: 10,
        days_used: 10,
        is_bonus: false,
        is_shared_pool: false,
      },
      {
        id: "next",
        pet_id: "pet-1",
        total_days: 10,
        days_used: 2,
        is_bonus: false,
        is_shared_pool: false,
      },
      {
        id: "other-pet",
        pet_id: "pet-2",
        total_days: 10,
        days_used: 0,
        is_bonus: false,
        is_shared_pool: false,
      },
    ];

    expect(packageHasRemainingDays(10, 10)).toBe(false);
    expect(usableDaycarePackagesForPet(packages, "pet-1").map((p) => p.id)).toEqual(["next"]);

    expect(
      resolveDaycareCheckInPackageId({
        preferredPackageId: "full",
        packages,
        petId: "pet-1",
      }),
    ).toBe("next");

    expect(
      resolveDaycareCheckInPackageId({
        preferredPackageId: "next",
        packages,
        petId: "pet-1",
      }),
    ).toBe("next");

    expect(
      resolveDaycareCheckInPackageId({
        preferredPackageId: "next",
        packages,
        petId: "pet-1",
        excludePackageIds: ["next"],
      }),
    ).toBeNull();
  });
});
