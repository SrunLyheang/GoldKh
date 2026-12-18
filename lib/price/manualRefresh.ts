import {
  MANUAL_REFRESH_COOLDOWN_MS,
  MANUAL_REFRESH_GLOBAL_DAILY_LIMIT,
  MANUAL_REFRESH_USER_DAILY_LIMIT,
} from "@/lib/constants/staleness";
import { phnomPenhDay } from "./schedule";

// Whether a device may make a manual refresh that reaches a provider — see
// CONTEXT.md "manual refresh limits". Pure: the dashboard uses it to set up
// the button, and the refresh route uses it to decide its 429s. The route's
// conditional insert (claimManualRefresh) re-checks the same rules in SQL.

// One device's manual-refresh history, read from manual_price_refreshes.
// Counts are for the current Phnom Penh day.
export interface ManualRefreshUsage {
  lastRequestedAt: Date | undefined;
  userCountToday: number;
  globalCountToday: number;
}

export type ManualRefreshGate =
  | { kind: "allowed" }
  // This device refreshed less than MANUAL_REFRESH_COOLDOWN_MS ago.
  | { kind: "cooldown"; endsAt: number }
  // This device used its MANUAL_REFRESH_USER_DAILY_LIMIT for today.
  | { kind: "userDailyLimit"; endsAt: number }
  // Everyone together used MANUAL_REFRESH_GLOBAL_DAILY_LIMIT for today.
  | { kind: "globalDailyLimit"; endsAt: number };

export function manualRefreshGate(
  usage: ManualRefreshUsage,
  now: number = Date.now()
): ManualRefreshGate {
  const midnight = phnomPenhDay(new Date(now)).end.getTime();

  // The daily caps come first: they outlast any 5-minute cooldown, so
  // they're the more useful thing to tell the user.
  if (usage.globalCountToday >= MANUAL_REFRESH_GLOBAL_DAILY_LIMIT) {
    return { kind: "globalDailyLimit", endsAt: midnight };
  }
  if (usage.userCountToday >= MANUAL_REFRESH_USER_DAILY_LIMIT) {
    return { kind: "userDailyLimit", endsAt: midnight };
  }
  if (usage.lastRequestedAt) {
    const endsAt = usage.lastRequestedAt.getTime() + MANUAL_REFRESH_COOLDOWN_MS;
    if (now < endsAt) {
      return { kind: "cooldown", endsAt };
    }
  }
  return { kind: "allowed" };
}
