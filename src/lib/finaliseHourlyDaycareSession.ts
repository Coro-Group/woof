import { supabase } from "@/integrations/supabase/client";
import { createServiceInvoice } from "@/lib/bookingUtils";
import { HOURLY_PLACEHOLDER_SERVICE_TYPE } from "@/lib/daycareHourlyDraftInvoice";
import {
  composeNotesWithHourlyInvoiced,
  isDuplicateHourlyInvoiceLine,
  parseHourlyDraftId,
  parseHourlyInvoicedId,
  sessionNotesHaveHourlyInvoice,
  upgradeHourlyDraftToInvoiced,
  BILLING_PATH_PREFIX,
} from "@/lib/daycareSessionMeta";
import { hourlyInvoiceLine, hourlyPlaceholderDescription } from "@/lib/hourlyDaycareEdit";
import { invoiceDueDateAtCheckIn } from "@/lib/invoiceDueDate";
import { recalculateInvoiceTotals } from "@/lib/invoiceRecalc";
import { roundAed } from "@/lib/money";

async function resolveHourlyDraftInvoiceId(
  sessionId: string,
  notes: string,
): Promise<string | null> {
  const fromNotes = parseHourlyDraftId(notes);
  if (fromNotes) return fromNotes;
  const { data, error } = await supabase
    .from("invoices")
    .select("id, status")
    .eq("service_id", sessionId)
    .eq("service_type", "daycare")
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw error;
  const rows = data ?? [];
  const open = rows.find((row) => row.status !== "voided" && row.status !== "cancelled" && row.status !== "consolidated");
  return open?.id ?? null;
}

function notesWithHourlyPath(notes: string | null | undefined): string {
  const lines = (notes ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const path = `${BILLING_PATH_PREFIX}hourly`;
  const index = lines.findIndex((line) => line.startsWith(BILLING_PATH_PREFIX));
  if (index >= 0) lines[index] = path;
  else lines.push(path);
  return lines.join("\n");
}

export async function finaliseHourlyDaycareSession(input: {
  sessionId: string;
  ownerId: string;
  petName: string;
  sessionDate: string;
  notes: string | null;
  hours: number;
  unitRate: number;
  checkInAt: string | null;
  checkOutAt: string | null;
}): Promise<{ invoiceId: string; alreadyBilled: boolean }> {
  const notes = notesWithHourlyPath(input.notes);
  const timeUpdate = {
    checked_in_at: input.checkInAt,
    checked_out_at: input.checkOutAt,
  };

  const invoicedId = parseHourlyInvoicedId(notes);
  if (invoicedId) {
    const { error } = await supabase
      .from("daycare_sessions")
      .update(timeUpdate)
      .eq("id", input.sessionId);
    if (error) throw error;
    return { invoiceId: invoicedId, alreadyBilled: true };
  }

  const line = hourlyInvoiceLine(input.petName, input.hours, input.unitRate);
  if (line.lineTotal <= 0) throw new Error("Enter billable hours");

  const draftInvoiceId = await resolveHourlyDraftInvoiceId(input.sessionId, notes);
  if (draftInvoiceId) {
    const { data: fresh, error: freshErr } = await supabase
      .from("daycare_sessions")
      .select("notes")
      .eq("id", input.sessionId)
      .maybeSingle();
    if (freshErr) throw freshErr;
    if (sessionNotesHaveHourlyInvoice(fresh?.notes, draftInvoiceId)) {
      return { invoiceId: draftInvoiceId, alreadyBilled: true };
    }

    const { error: delErr } = await supabase
      .from("invoice_line_items")
      .delete()
      .eq("invoice_id", draftInvoiceId)
      .eq("service_type", HOURLY_PLACEHOLDER_SERVICE_TYPE)
      .eq("description", hourlyPlaceholderDescription(input.petName));
    if (delErr) throw delErr;

    const { data: existingLines, error: linesErr } = await supabase
      .from("invoice_line_items")
      .select("sort_order, description, quantity, pricing_key, service_type")
      .eq("invoice_id", draftInvoiceId)
      .order("sort_order", { ascending: false });
    if (linesErr) throw linesErr;

    const alreadyCharged = (existingLines ?? []).some(
      (item) =>
        item.service_type === "daycare" &&
        (item.description ?? "").startsWith(`Daycare hourly — ${input.petName}`),
    );
    if (alreadyCharged) {
      const { error: sessionErr } = await supabase
        .from("daycare_sessions")
        .update({
          ...timeUpdate,
          notes: upgradeHourlyDraftToInvoiced(notes, draftInvoiceId),
          invoice_id: draftInvoiceId,
        })
        .eq("id", input.sessionId);
      if (sessionErr) throw sessionErr;
      return { invoiceId: draftInvoiceId, alreadyBilled: true };
    }

    const duplicate = isDuplicateHourlyInvoiceLine(
      (existingLines ?? []).map((item) => ({
        description: item.description,
        quantity: item.quantity,
        pricingKey: item.pricing_key,
      })),
      {
        description: line.description,
        quantity: line.quantity,
        pricingKey: line.pricingKey,
      },
    );
    if (!duplicate) {
      const maxSort = existingLines?.[0]?.sort_order ?? -1;
      const { error: insErr } = await supabase.from("invoice_line_items").insert({
        invoice_id: draftInvoiceId,
        description: line.description,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        total_price: line.lineTotal,
        line_total: line.lineTotal,
        pricing_key: line.pricingKey,
        service_type: line.serviceType,
        sort_order: (maxSort ?? -1) + 1,
      });
      if (insErr) throw insErr;
    }

    const { data: ownerRow } = await supabase
      .from("owners")
      .select("extra_discount_pct")
      .eq("id", input.ownerId)
      .maybeSingle();
    const ownerDiscountPct = ownerRow?.extra_discount_pct ?? 0;
    if (ownerDiscountPct > 0) {
      const { data: currentLines } = await supabase
        .from("invoice_line_items")
        .select("quantity, unit_price")
        .eq("invoice_id", draftInvoiceId);
      const linesSubtotal = (currentLines ?? []).reduce(
        (sum, item) => sum + item.unit_price * Math.max(1, item.quantity),
        0,
      );
      const discountAed = roundAed((linesSubtotal * ownerDiscountPct) / 100);
      if (discountAed > 0) {
        const { error: discErr } = await supabase
          .from("invoices")
          .update({ discount_pct: ownerDiscountPct, discount_amount: discountAed })
          .eq("id", draftInvoiceId);
        if (discErr) throw discErr;
      }
    }

    await recalculateInvoiceTotals(draftInvoiceId);
    const { data: invoiceRow, error: invoiceReadErr } = await supabase
      .from("invoices")
      .select("status")
      .eq("id", draftInvoiceId)
      .maybeSingle();
    if (invoiceReadErr) throw invoiceReadErr;
    if (invoiceRow?.status === "draft") {
      const { error: statusErr } = await supabase
        .from("invoices")
        .update({
          status: "outstanding",
          due_date: invoiceDueDateAtCheckIn(input.sessionDate),
        })
        .eq("id", draftInvoiceId);
      if (statusErr) throw statusErr;
    }

    const { error: sessionErr } = await supabase
      .from("daycare_sessions")
      .update({
        ...timeUpdate,
        notes: upgradeHourlyDraftToInvoiced(notes, draftInvoiceId),
        invoice_id: draftInvoiceId,
      })
      .eq("id", input.sessionId);
    if (sessionErr) throw sessionErr;
    return { invoiceId: draftInvoiceId, alreadyBilled: false };
  }

  const invoiceId = await createServiceInvoice({
    ownerId: input.ownerId,
    serviceType: "daycare",
    referenceId: input.sessionId,
    lineItems: [
      {
        description: line.description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        pricingKey: line.pricingKey,
        serviceType: line.serviceType,
      },
    ],
    invoiceStatus: "outstanding",
    checkInDate: input.sessionDate,
  });

  const { error: sessionErr } = await supabase
    .from("daycare_sessions")
    .update({
      ...timeUpdate,
      notes: composeNotesWithHourlyInvoiced(notes, invoiceId),
      invoice_id: invoiceId,
    })
    .eq("id", input.sessionId);
  if (sessionErr) throw sessionErr;
  return { invoiceId, alreadyBilled: false };
}

export async function saveDaycareSessionTimes(input: {
  sessionId: string;
  checkInAt: string | null;
  checkOutAt: string | null;
}): Promise<void> {
  const { error } = await supabase
    .from("daycare_sessions")
    .update({
      checked_in_at: input.checkInAt,
      checked_out_at: input.checkOutAt,
    })
    .eq("id", input.sessionId);
  if (error) throw error;
}
