import { describe, expect, it } from "vitest";
import { priceFreshness } from "./freshness";
import { MANUAL_REFRESH_COOLDOWN_MS } from "@/lib/constants/staleness";

// Tuesday 2023-11-14 22:13:20 UTC — the day's 04:00 UTC (11:00 Phnom Penh)
// boundary is 18h13m20s earlier.
const NOW = 1_700_000_000_000;
const SINCE_BOUNDARY_MS = (18 * 3600 + 13 * 60 + 20) * 1000;
const at = (ageMs: number) => ({ capturedAt: new Date(NOW - ageMs) });

describe("priceFreshness", () => {
  it("treats a missing snapshot as stale with no cooldown", () => {
    expect(priceFreshness(undefined, NOW)).toEqual({
      isStale: true,
      cooldownActive: false,
      cooldownEndsAt: null,
    });
  });

  it("a just-captured snapshot is fresh and inside the cooldown", () => {
    const f = priceFreshness(at(1_000), NOW);
    expect(f.isStale).toBe(false);
    expect(f.cooldownActive).toBe(true);
    expect(f.cooldownEndsAt).toBe(NOW - 1_000 + MANUAL_REFRESH_COOLDOWN_MS);
  });

  it("clears the cooldown once the snapshot passes MANUAL_REFRESH_COOLDOWN_MS", () => {
    const f = priceFreshness(at(MANUAL_REFRESH_COOLDOWN_MS + 1), NOW);
    expect(f.cooldownActive).toBe(false);
    expect(f.cooldownEndsAt).toBeNull();
    expect(f.isStale).toBe(false); // still after today's daily boundary
  });

  it("is not stale when captured exactly at today's daily boundary", () => {
    expect(priceFreshness(at(SINCE_BOUNDARY_MS), NOW).isStale).toBe(false);
  });

  it("is stale when captured one ms before today's daily boundary", () => {
    expect(priceFreshness(at(SINCE_BOUNDARY_MS + 1), NOW).isStale).toBe(true);
  });

  it("is stale when captured days ago", () => {
    expect(priceFreshness(at(3 * 24 * 3600 * 1000), NOW).isStale).toBe(true);
  });

  it("defaults now to the current clock", () => {
    const f = priceFreshness({ capturedAt: new Date() });
    expect(f.isStale).toBe(false);
    expect(f.cooldownActive).toBe(true);
  });
});
