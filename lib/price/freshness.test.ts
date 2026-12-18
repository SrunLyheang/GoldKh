import { describe, expect, it } from "vitest";
import { STALE_AFTER_MS } from "@/lib/constants/staleness";
import { priceFreshness } from "./freshness";

// Tuesday 2023-11-14 22:13:20 UTC — the market is open.
const NOW = 1_700_000_000_000;
const at = (ageMs: number) => ({ capturedAt: new Date(NOW - ageMs) });

describe("priceFreshness", () => {
  it("treats a missing snapshot as stale", () => {
    expect(priceFreshness(undefined, NOW)).toEqual({ isStale: true });
  });

  it("a just-captured snapshot is fresh", () => {
    expect(priceFreshness(at(1_000), NOW).isStale).toBe(false);
  });

  it("is not stale at exactly 30 minutes old", () => {
    expect(priceFreshness(at(STALE_AFTER_MS), NOW).isStale).toBe(false);
  });

  it("is stale once older than 30 minutes", () => {
    expect(priceFreshness(at(STALE_AFTER_MS + 1), NOW).isStale).toBe(true);
  });

  it("defaults now to the current clock", () => {
    expect(priceFreshness({ capturedAt: new Date() }).isStale).toBe(false);
  });
});
