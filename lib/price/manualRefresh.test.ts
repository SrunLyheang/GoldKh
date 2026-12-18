import { describe, expect, it } from "vitest";
import {
  MANUAL_REFRESH_COOLDOWN_MS,
  MANUAL_REFRESH_GLOBAL_DAILY_LIMIT,
  MANUAL_REFRESH_USER_DAILY_LIMIT,
} from "@/lib/constants/staleness";
import { manualRefreshGate } from "./manualRefresh";

// Tuesday 2026-12-08 09:00 UTC = 16:00 Phnom Penh. Midnight Phnom Penh is
// 17:00 UTC.
const NOW = Date.parse("2026-12-08T09:00:00Z");
const MIDNIGHT = Date.parse("2026-12-08T17:00:00Z");

const usage = (over: Partial<Parameters<typeof manualRefreshGate>[0]> = {}) => ({
  lastRequestedAt: undefined,
  userCountToday: 0,
  globalCountToday: 0,
  ...over,
});

describe("manualRefreshGate", () => {
  it("allows a device that has never refreshed", () => {
    expect(manualRefreshGate(usage(), NOW)).toEqual({ kind: "allowed" });
  });

  it("holds a 5-minute cooldown after this device's last refresh", () => {
    const last = new Date(NOW - 60_000);
    expect(manualRefreshGate(usage({ lastRequestedAt: last }), NOW)).toEqual({
      kind: "cooldown",
      endsAt: last.getTime() + MANUAL_REFRESH_COOLDOWN_MS,
    });
  });

  it("lifts the cooldown exactly 5 minutes after", () => {
    const last = new Date(NOW - MANUAL_REFRESH_COOLDOWN_MS);
    expect(manualRefreshGate(usage({ lastRequestedAt: last }), NOW)).toEqual({
      kind: "allowed",
    });
  });

  it("blocks this device until midnight after 25 refreshes today", () => {
    expect(
      manualRefreshGate(
        usage({ userCountToday: MANUAL_REFRESH_USER_DAILY_LIMIT }),
        NOW
      )
    ).toEqual({ kind: "userDailyLimit", endsAt: MIDNIGHT });
  });

  it("still allows the 25th refresh", () => {
    expect(
      manualRefreshGate(
        usage({ userCountToday: MANUAL_REFRESH_USER_DAILY_LIMIT - 1 }),
        NOW
      ).kind
    ).toBe("allowed");
  });

  it("blocks everyone until midnight after 100 refreshes today", () => {
    expect(
      manualRefreshGate(
        usage({ globalCountToday: MANUAL_REFRESH_GLOBAL_DAILY_LIMIT }),
        NOW
      )
    ).toEqual({ kind: "globalDailyLimit", endsAt: MIDNIGHT });
  });

  it("reports a daily limit over a cooldown, since it lasts longer", () => {
    const gate = manualRefreshGate(
      usage({
        lastRequestedAt: new Date(NOW - 1_000),
        userCountToday: MANUAL_REFRESH_USER_DAILY_LIMIT,
      }),
      NOW
    );
    expect(gate.kind).toBe("userDailyLimit");
  });
});
