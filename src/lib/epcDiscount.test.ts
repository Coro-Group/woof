import { describe, expect, it } from "vitest";
import {
  EPC_DISCOUNT_PCT,
  computeEpcDiscountAmount,
  epcDiscountReason,
  isEpcDiscountReason,
  resolveEpcAdjustment,
} from "./epcDiscount";

describe("epcDiscount", () => {
  it("is always 15% of the eligible subtotal before VAT", () => {
    expect(EPC_DISCOUNT_PCT).toBe(15);
    expect(computeEpcDiscountAmount(100)).toBe(15);
    expect(computeEpcDiscountAmount(105)).toBe(15.75);
    expect(computeEpcDiscountAmount(73.5)).toBeCloseTo(11.03, 2);
    expect(computeEpcDiscountAmount(0)).toBe(0);
  });

  it("formats the reason as EPC discount 15%", () => {
    expect(epcDiscountReason()).toBe("EPC discount 15%");
  });

  it("detects EPC in adjustment reasons", () => {
    expect(isEpcDiscountReason("EPC discount 15%")).toBe(true);
    expect(isEpcDiscountReason("EPC holder")).toBe(true);
    expect(isEpcDiscountReason("Staff goodwill")).toBe(false);
  });

  it("forces percent mode when the reason is EPC even if flat 15 was entered", () => {
    const resolved = resolveEpcAdjustment({
      reason: "EPC discount",
      mode: "flat",
      enteredValue: 15,
      subtotal: 200,
    });
    expect(resolved.mode).toBe("percent");
    expect(resolved.value).toBe(15);
    expect(resolved.amountAed).toBe(30);
    expect(resolved.reason).toBe("EPC discount 15%");
  });
});
