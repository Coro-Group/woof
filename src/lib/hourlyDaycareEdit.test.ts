import { describe, expect, it } from "vitest";
import { vatAmountFromGrossInclusive } from "@/lib/vatConfig";
import {
  durationHoursFromClock,
  hourlyChargePreview,
  hourlyEditDecision,
  hourlyInvoiceLine,
  hourlyPlaceholderDescription,
} from "@/lib/hourlyDaycareEdit";

describe("hourly daycare edit", () => {
  it("measures hours between check-in and check-out", () => {
    expect(durationHoursFromClock("09:00", "12:30")).toBe(3.5);
    expect(durationHoursFromClock("14:00", "14:00")).toBeNull();
    expect(durationHoursFromClock("15:00", "09:00")).toBeNull();
  });

  it("prices hours with the 30-minute block and extracts VAT from the gross", () => {
    const preview = hourlyChargePreview(3.25, 10.5);
    expect(preview.roundedHours).toBe(3.5);
    expect(preview.grossAed).toBeCloseTo(36.75);
    expect(preview.vatAed).toBe(vatAmountFromGrossInclusive(preview.grossAed));
    expect(preview.pricingKey).toBe("daycare_hourly_single_day");
  });

  it("builds an invoice line in half-hour slots", () => {
    const line = hourlyInvoiceLine("Misha", 2, 10.5);
    expect(line.description).toBe("Daycare hourly — Misha (2 hr)");
    expect(line.quantity).toBe(4);
    expect(line.unitPrice).toBeCloseTo(5.25);
    expect(line.lineTotal).toBeCloseTo(21);
    expect(line.serviceType).toBe("daycare");
  });

  it("finalises a pending hourly draft and leaves single day and package alone", () => {
    expect(
      hourlyEditDecision({
        selectedType: "hourly",
        notes: "BILLING_PATH:hourly\nHOURLY_DRAFT:inv-1",
        packageId: null,
      }).action,
    ).toBe("finalise");
    expect(
      hourlyEditDecision({
        selectedType: "hourly",
        notes: "BILLING_PATH:hourly\nHOURLY_INVOICED:inv-1",
        packageId: null,
      }).action,
    ).toBe("times_only");
    expect(
      hourlyEditDecision({
        selectedType: "single",
        notes: "BILLING_PATH:hourly\nHOURLY_DRAFT:inv-1",
        packageId: null,
      }).action,
    ).toBe("times_only");
    expect(
      hourlyEditDecision({
        selectedType: "hourly",
        notes: "BILLING_PATH:single",
        packageId: "pkg-1",
      }).action,
    ).toBe("times_only");
    expect(hourlyPlaceholderDescription("Misha")).toBe("Daycare hourly — Misha (hours pending)");
  });
});
