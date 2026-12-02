import { useRef, useState } from "react";
import { CheckCircle2, CircleDashed } from "lucide-react";
import type { HubCrewPerson, HubCrewStop } from "@/hooks/useTransport";
import { TONE } from "@/components/transport/status";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

function CrewLine({ role, person }: { role: string; person: HubCrewPerson | null }) {
  if (!person) return <p className="text-muted-foreground">No {role.toLowerCase()} set</p>;
  return (
    <p>
      <span className="text-muted-foreground">{role}:</span> <span className="font-medium">{person.name}</span>
      {person.phone && (
        <>
          {" · "}
          <a className="underline tabular-nums" href={`tel:${person.phone.replace(/\s+/g, "")}`}>
            {person.phone}
          </a>
        </>
      )}
    </p>
  );
}

/** One van per leg: a dog on the same van twice (regular + one-off) is shown once. */
function distinctVans(stops: HubCrewStop[]): HubCrewStop[] {
  const seen = new Set<string>();
  return stops.filter((s) => {
    const key = `${s.van}|${s.trip}|${s.driver?.name}|${s.handler?.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * AE's Schedule check (ScheduleDayView AssignmentCheck), fed by the hub's op "crew": once
 * the Desk has drafted this direction, a green check that names the van, driver and
 * handler with their phones (on hover, or a tap on a tablet), or a dashed ring when the
 * draft left this dog out.
 */
export function CrewCheck({ petName, stops }: { petName: string; stops: HubCrewStop[] | undefined }) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!stops?.length) {
    return (
      <span className="shrink-0" title="Not on a drafted van" data-testid="transport-stop-crew-missing">
        <CircleDashed className={`h-3.5 w-3.5 ${TONE.warn.text}`} aria-label="Not on a drafted van" />
      </span>
    );
  }
  const vans = distinctVans(stops);
  const hold = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const release = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="shrink-0"
          aria-label={`${petName}'s van and driver`}
          onMouseEnter={hold}
          onMouseLeave={release}
          // A click or tap always opens it: the hover (a tap fires one too) has already
          // opened it, so Radix's own toggle would shut it again at once. Clicking away
          // or Escape still closes it.
          onClick={(e) => {
            e.preventDefault();
            hold();
          }}
          data-testid="transport-stop-crew"
        >
          <CheckCircle2 className={`h-3.5 w-3.5 ${TONE.good.text}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 p-3 text-sm space-y-3"
        onMouseEnter={hold}
        onMouseLeave={release}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {vans.map((a, i) => (
          <div key={i} className="space-y-1">
            <div className="flex items-center gap-2">
              <p className="font-medium">
                {a.van ?? "Van"}
                {a.trip > 1 && <span className="text-muted-foreground"> · trip {a.trip}</span>}
              </p>
              <Badge variant="outline" className="ml-auto">
                {a.status === "draft" ? "Draft" : "Published"}
              </Badge>
            </div>
            {a.vehicle && <p className="text-xs text-muted-foreground">{a.vehicle}</p>}
            <CrewLine role="Driver" person={a.driver} />
            <CrewLine role="Handler" person={a.handler} />
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
