import {
  discountFlatFromPercent,
  discountReasonWithMode,
  type InvoiceDiscountMode,
} from "@/lib/invoiceAdjustmentDiscount";

/** Emirates Pets Club (EPC) holder discount — always 15% of eligible subtotal before VAT. */
export const EPC_DISCOUNT_PCT = 15;
export const EPC_DISCOUNT_LABEL = "EPC discount";

/** Canonical invoice / adjustment reason: "EPC discount 15%" */
export function epcDiscountReason(pct: number = EPC_DISCOUNT_PCT): string {
  return `${EPC_DISCOUNT_LABEL} ${pct}%`;
}

export function isEpcDiscountReason(reason: string | null | undefined): boolean {
  if (!reason?.trim()) return false;
  return /\bepc\b/i.test(reason);
}

/** AED amount for EPC: 15% of eligible subtotal (before VAT). */
export function computeEpcDiscountAmount(subtotal: number): number {
  return discountFlatFromPercent(subtotal, EPC_DISCOUNT_PCT);
}

/**
 * When the reason is EPC, always treat the entry as 15% of subtotal —
 * never a flat AED 15 — and keep the canonical reason label.
 */
export function resolveEpcAdjustment(input: {
  reason: string;
  mode: InvoiceDiscountMode;
  enteredValue: number;
  subtotal: number;
}): { mode: InvoiceDiscountMode; value: number; amountAed: number; reason: string } {
  if (!isEpcDiscountReason(input.reason)) {
    return {
      mode: input.mode,
      value: input.enteredValue,
      amountAed: 0,
      reason: discountReasonWithMode(input.reason, input.mode, input.enteredValue),
    };
  }
  const amountAed = computeEpcDiscountAmount(input.subtotal);
  return {
    mode: "percent",
    value: EPC_DISCOUNT_PCT,
    amountAed,
    reason: epcDiscountReason(EPC_DISCOUNT_PCT),
  };
}
