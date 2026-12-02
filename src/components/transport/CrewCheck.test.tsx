import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CrewCheck } from "@/components/transport/CrewCheck";
import type { HubCrewStop } from "@/hooks/useTransport";

const stops = [
  {
    clientRef: "petz:pet:1",
    ref: null,
    direction: "pickup",
    van: "Petzania 5",
    trip: 1,
    status: "published",
    vehicle: "BB-10476 · Mazda CX-3",
    driver: { name: "Sam Driver", phone: "+971 55 000 0000" },
    handler: null,
  },
] as unknown as HubCrewStop[];

describe("CrewCheck", () => {
  it("stays open after a tap (hover then click), as on a tablet", () => {
    render(<CrewCheck petName="Storm" stops={stops} />);
    const button = screen.getByTestId("transport-stop-crew");
    fireEvent.mouseEnter(button);
    fireEvent.click(button);
    expect(screen.getByText("Sam Driver")).toBeTruthy();
    expect(screen.getByText("Published")).toBeTruthy();
  });

  it("opens on a click with no hover", () => {
    render(<CrewCheck petName="Storm" stops={stops} />);
    fireEvent.click(screen.getByTestId("transport-stop-crew"));
    expect(screen.getByText("Petzania 5")).toBeTruthy();
  });

  it("shows the dashed ring when the draft left the dog out", () => {
    render(<CrewCheck petName="Storm" stops={[]} />);
    expect(screen.getByTestId("transport-stop-crew-missing")).toBeTruthy();
  });
});
