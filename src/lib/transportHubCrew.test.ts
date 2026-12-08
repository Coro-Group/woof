import { describe, expect, it } from "vitest";
import { crewFromHub } from "../../api/_lib/transportHub.js";

describe("crewFromHub", () => {
  it("keeps our dogs, by pet id, with the van and crew AE drafted", () => {
    const out = crewFromHub({
      drafted: { pickup: true },
      stops: [
        {
          clientRef: "woof:pet:p1",
          ref: null,
          direction: "pickup",
          van: "Van 2",
          trip: 2,
          status: "published",
          vehicle: "A 1 · Toyota Hiace",
          driver: { name: "Ali", phone: " +971 50 111 2222 " },
          handler: { name: "Sara", phone: "" },
        },
        { clientRef: "petz:pet:w1", direction: "pickup", van: "Van 1" },
        { clientRef: "woof:pet:p2", direction: "sideways" },
      ],
    });
    expect(out).toEqual({
      available: true,
      drafted: { pickup: true, dropoff: false },
      stops: [
        {
          petId: "p1",
          ref: null,
          direction: "pickup",
          van: "Van 2",
          trip: 2,
          status: "published",
          vehicle: "A 1 · Toyota Hiace",
          driver: { name: "Ali", phone: "+971 50 111 2222" },
          handler: { name: "Sara", phone: null },
        },
      ],
    });
  });

  it("copes with an empty answer", () => {
    expect(crewFromHub(null)).toEqual({ available: true, drafted: { pickup: false, dropoff: false }, stops: [] });
  });
});
