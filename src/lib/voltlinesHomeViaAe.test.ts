import { describe, expect, it } from "vitest";
import { vanSummary } from "../../api/transport-voltlines.js";

describe("vanSummary (a home moved through AE, 3 Dec 2026)", () => {
  it("says what moved on the vans", () => {
    expect(
      vanSummary([
        { refs: ["petz:pet:a"], basesMoved: 2, drafts: [{ outcome: "van_republished" }, { outcome: "draft_moved" }] },
      ]),
    ).toBe("2 weekly stops moved, 2 planned vans moved");
  });

  it("asks for dispatch when a van is on the road or could not be updated", () => {
    expect(vanSummary([{ basesMoved: 0, drafts: [{ outcome: "inform_driver" }, { outcome: "republish_failed" }] }])).toBe(
      "1 van is already on the road — dispatch will tell the driver, 1 van could not be updated — tell dispatch",
    );
  });

  it("is empty when nothing was planned", () => {
    expect(vanSummary([])).toBe("");
    expect(vanSummary([{ basesMoved: 0, drafts: [{ outcome: "ride_done" }] }])).toBe("");
  });
});
