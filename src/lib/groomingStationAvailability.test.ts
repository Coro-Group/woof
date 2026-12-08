import { describe, expect, it } from "vitest";
import {
  findStationOverlaps,
  firstFreeTimeOnStation,
  isStationBusyAt,
  rangesOverlapHalfOpen,
  stationAvailabilityForSlot,
  suggestFreeStationAndTime,
} from "@/lib/groomingStationAvailability";

const stations = [
  { id: "s1", name: "Station 1" },
  { id: "s2", name: "Station 2" },
];

const visits = [
  {
    id: "a1",
    station_id: "s1",
    appointment_time: "10:00:00",
    duration_minutes: 60,
    status: "new",
  },
  {
    id: "a2",
    station_id: "s2",
    appointment_time: "10:30:00",
    duration_minutes: 60,
    status: "new",
  },
  {
    id: "cancelled",
    station_id: "s1",
    appointment_time: "11:00:00",
    duration_minutes: 60,
    status: "cancelled",
  },
];

describe("groomingStationAvailability", () => {
  it("uses half-open overlap [start, end)", () => {
    expect(rangesOverlapHalfOpen(10 * 60, 11 * 60, 11 * 60, 12 * 60)).toBe(false);
    expect(rangesOverlapHalfOpen(10 * 60, 11 * 60, 10 * 60 + 30, 11 * 60 + 30)).toBe(true);
  });

  it("excludes the appointment itself and cancelled visits", () => {
    expect(
      findStationOverlaps(
        { id: "a1", stationId: "s1", startMinutes: 10 * 60, durationMinutes: 60 },
        visits,
      ),
    ).toHaveLength(0);
    expect(
      isStationBusyAt({
        stationId: "s1",
        startHHMM: "11:00",
        durationMinutes: 45,
        visits,
        excludeAppointmentId: "other",
      }),
    ).toBe(false);
  });

  it("marks stations free/busy for a slot", () => {
    const avail = stationAvailabilityForSlot({
      stations,
      startHHMM: "10:00",
      durationMinutes: 30,
      visits,
      excludeAppointmentId: "editing",
    });
    expect(avail.find((s) => s.id === "s1")?.free).toBe(false);
    // 10:00–10:30 touches Station 2's 10:30 start but does not overlap half-open.
    expect(avail.find((s) => s.id === "s2")?.free).toBe(true);
  });

  it("suggests the first free station at the requested time", () => {
    const suggestion = suggestFreeStationAndTime({
      stations,
      startHHMM: "10:00",
      durationMinutes: 30,
      visits,
      excludeAppointmentId: "editing",
    });
    expect(suggestion).toEqual({
      stationId: "s2",
      stationName: "Station 2",
      timeHHMM: "10:00",
      timeChanged: false,
    });
  });

  it("suggests the next free time when every station is busy", () => {
    const suggestion = suggestFreeStationAndTime({
      stations,
      startHHMM: "10:30",
      durationMinutes: 45,
      visits,
      excludeAppointmentId: "editing",
    });
    expect(suggestion?.stationId).toBe("s1");
    expect(suggestion?.timeHHMM).toBe("11:00");
    expect(suggestion?.timeChanged).toBe(true);
  });

  it("finds the first free slot on one station from the requested time", () => {
    expect(
      firstFreeTimeOnStation({
        stationId: "s1",
        durationMinutes: 60,
        visits,
        fromHHMM: "09:45",
      }),
    ).toBe("11:00");
    expect(
      firstFreeTimeOnStation({
        stationId: "s1",
        durationMinutes: 60,
        visits,
        fromHHMM: "08:00",
      }),
    ).toBe("08:00");
  });
});
