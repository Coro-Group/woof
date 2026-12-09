import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { finaliseHourlyDaycareSession, saveDaycareSessionTimes } from "@/lib/finaliseHourlyDaycareSession";
import {
  clockFromTimestamp,
  durationHoursFromClock,
  hourlyChargePreview,
  hourlyEditDecision,
  sessionTypeFromSession,
  timestampOnSessionDate,
  type DaycareSessionTypeChoice,
} from "@/lib/hourlyDaycareEdit";
import { composeNotesWithBillingPath } from "@/lib/daycareSessionMeta";
import { syncDaycareCreditUnitsFromSessions } from "@/lib/syncDaycareCreditUnits";
import { DAYCARE_HOURLY_UNIT_KEY } from "@/lib/servicePricing";
import { formatAed } from "@/lib/money";
import { vatLineLabel } from "@/lib/vatConfig";
import { toast } from "sonner";

export type EditableDaycareSession = {
  id: string;
  ownerId: string;
  petName: string;
  ownerName: string;
  sessionDate: string;
  notes: string | null;
  packageId: string | null;
  checkedInAt: string | null;
  checkedOutAt: string | null;
};

type EditDaycareSessionDialogProps = {
  session: EditableDaycareSession | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (invoiceId: string | null) => void;
};

function formatHourLabel(hours: number): string {
  return Number.isInteger(hours)
    ? String(hours)
    : hours.toLocaleString("en-AE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function EditDaycareSessionDialog({
  session,
  onOpenChange,
  onSaved,
}: EditDaycareSessionDialogProps) {
  const open = session != null;
  const [sessionType, setSessionType] = useState<DaycareSessionTypeChoice>("single");
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [hoursText, setHoursText] = useState("");
  const [hoursTouched, setHoursTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!session) return;
    setSessionType(sessionTypeFromSession(session.notes, session.packageId));
    setCheckIn(clockFromTimestamp(session.checkedInAt));
    setCheckOut(clockFromTimestamp(session.checkedOutAt));
    const fromTimes = durationHoursFromClock(
      clockFromTimestamp(session.checkedInAt),
      clockFromTimestamp(session.checkedOutAt),
    );
    setHoursText(fromTimes != null ? String(fromTimes) : "");
    setHoursTouched(false);
  }, [session]);

  const { data: unitRate = 0 } = useQuery({
    queryKey: ["pricing", "daycare_hourly_edit"],
    enabled: open && sessionType === "hourly",
    queryFn: async () => {
      const { data, error } = await supabase.rpc("resolve_woof_service_rate", {
        p_service_code: "daycare_hourly",
      });
      if (error) throw error;
      const fromRates = Number((data as { amount_aed: number }[] | null)?.[0]?.amount_aed ?? 0);
      if (fromRates > 0) return fromRates;
      const card = await supabase
        .from("pricing" as never)
        .select("amount_aed")
        .eq("key" as never, DAYCARE_HOURLY_UNIT_KEY as never)
        .maybeSingle();
      return Number((card.data as { amount_aed?: number } | null)?.amount_aed ?? 0);
    },
  });

  const computedHours = useMemo(() => {
    if (hoursTouched) {
      const parsed = Number(hoursText);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return durationHoursFromClock(checkIn, checkOut) ?? 0;
  }, [hoursTouched, hoursText, checkIn, checkOut]);

  const preview = useMemo(
    () => (sessionType === "hourly" ? hourlyChargePreview(computedHours, unitRate) : null),
    [sessionType, computedHours, unitRate],
  );

  const decision = session
    ? hourlyEditDecision({
        selectedType: sessionType,
        notes: session.notes,
        packageId: session.packageId,
      })
    : { action: "times_only" as const };

  const handleSave = async () => {
    if (!session || saving) return;
    const priorPackageId = session.packageId;
    const unlinkPackage =
      !!priorPackageId && sessionType !== "package" && sessionType !== "train";
    const willFinaliseHourly =
      sessionType === "hourly" && (decision.action === "finalise" || unlinkPackage);
    if (willFinaliseHourly && computedHours <= 0) {
      toast.error("Enter check-in and check-out, or a number of hours");
      return;
    }
    if (willFinaliseHourly && unitRate <= 0) {
      toast.error("Hourly daycare rate is not set");
      return;
    }
    setSaving(true);
    try {
      const checkInAt = checkIn ? timestampOnSessionDate(session.sessionDate, checkIn) : null;
      const checkOutAt = checkOut ? timestampOnSessionDate(session.sessionDate, checkOut) : null;

      let notesAfterUnlink = session.notes;
      if (unlinkPackage) {
        notesAfterUnlink =
          sessionType === "hourly" || sessionType === "single"
            ? composeNotesWithBillingPath(session.notes, sessionType)
            : session.notes;
        const { error: unlinkErr } = await supabase
          .from("daycare_sessions")
          .update({ package_id: null, notes: notesAfterUnlink })
          .eq("id", session.id);
        if (unlinkErr) throw unlinkErr;
        await syncDaycareCreditUnitsFromSessions(supabase, priorPackageId);
      }

      const shouldFinaliseHourly =
        sessionType === "hourly" &&
        (decision.action === "finalise" || unlinkPackage) &&
        computedHours > 0 &&
        unitRate > 0;

      if (shouldFinaliseHourly) {
        const result = await finaliseHourlyDaycareSession({
          sessionId: session.id,
          ownerId: session.ownerId,
          petName: session.petName,
          sessionDate: session.sessionDate,
          notes: notesAfterUnlink,
          hours: computedHours,
          unitRate,
          checkInAt,
          checkOutAt,
        });
        toast.success(
          result.alreadyBilled
            ? "Hourly session is already on an invoice"
            : "Hourly daycare added to the invoice",
        );
        onSaved?.(result.invoiceId);
      } else {
        await saveDaycareSessionTimes({
          sessionId: session.id,
          checkInAt,
          checkOutAt,
        });
        toast.success(
          unlinkPackage ? "Session updated and package day restored" : "Session times saved",
        );
        onSaved?.(null);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the session");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit daycare session</DialogTitle>
        </DialogHeader>
        {session && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {session.petName} — {session.ownerName}
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="daycare-edit-session-type">Session type</Label>
              <Select
                value={sessionType}
                onValueChange={(value) => setSessionType(value as DaycareSessionTypeChoice)}
              >
                <SelectTrigger id="daycare-edit-session-type" data-testid="daycare-edit-session-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="single">Single day</SelectItem>
                  <SelectItem value="package">Package</SelectItem>
                  <SelectItem value="hourly">Hourly</SelectItem>
                  {sessionTypeFromSession(session.notes, session.packageId) === "train" && (
                    <SelectItem value="train">Daycare &amp; Train</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="daycare-edit-check-in">Check-in</Label>
                <Input
                  id="daycare-edit-check-in"
                  type="time"
                  value={checkIn}
                  data-testid="daycare-edit-check-in"
                  onChange={(event) => {
                    setCheckIn(event.target.value);
                    setHoursTouched(false);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="daycare-edit-check-out">Check-out</Label>
                <Input
                  id="daycare-edit-check-out"
                  type="time"
                  value={checkOut}
                  data-testid="daycare-edit-check-out"
                  onChange={(event) => {
                    setCheckOut(event.target.value);
                    setHoursTouched(false);
                  }}
                />
              </div>
            </div>
            {sessionType === "hourly" && (
              <div className="space-y-3 rounded-md border p-3">
                <div className="space-y-1.5">
                  <Label htmlFor="daycare-edit-hours">Hours</Label>
                  <Input
                    id="daycare-edit-hours"
                    type="number"
                    min={0.5}
                    step={0.5}
                    inputMode="decimal"
                    value={hoursTouched ? hoursText : computedHours > 0 ? String(computedHours) : hoursText}
                    data-testid="daycare-edit-hours"
                    onChange={(event) => {
                      setHoursTouched(true);
                      setHoursText(event.target.value);
                    }}
                  />
                </div>
                {preview && preview.roundedHours > 0 && preview.unitRate > 0 ? (
                  <div className="space-y-1 text-sm">
                    <p className="text-muted-foreground">
                      {formatAed(preview.unitRate)} × {formatHourLabel(preview.roundedHours)} hr
                    </p>
                    <div className="flex justify-between">
                      <span>Net (ex VAT)</span>
                      <span className="tabular-nums">{formatAed(preview.netAed)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>{vatLineLabel()}</span>
                      <span className="tabular-nums">{formatAed(preview.vatAed)}</span>
                    </div>
                    <div className="flex justify-between font-medium">
                      <span>Total incl. VAT</span>
                      <span className="tabular-nums" data-testid="daycare-edit-hourly-total">
                        {formatAed(preview.grossAed)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Enter hours to see the hourly price.
                  </p>
                )}
                {decision.action === "times_only" && (
                  <p className="text-xs text-muted-foreground">
                    Saving updates the times. The existing charge stays as it is.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            data-testid="daycare-edit-session-save"
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {decision.action === "finalise" ? "Save and add to invoice" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
