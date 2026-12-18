import {
  PHNOM_PENH_UTC_OFFSET_MS,
  STALE_AFTER_MS,
} from "@/lib/constants/staleness";
import { isMarketOpen } from "./marketHours";

const DAY_MS = 24 * 60 * 60 * 1000;

// When a new price is due — see CONTEXT.md "price freshness". It is not a
// timer: the first page load after the price goes stale fetches, and every
// other load reads the cache (price_snapshots).
//
//   - Market open: a price is fresh for STALE_AFTER_MS (30 minutes).
//   - Market closed (Friday 21:00 UTC to Sunday 22:00 UTC): the price can't
//     move, so a price captured after the weekly close stays fresh all
//     weekend. One captured before it is due once, to pick up the actual
//     closing price.

// The weekly close is Friday 17:00 New York: 21:00 UTC in summer (EDT),
// 22:00 UTC in winter (EST). isMarketOpen() calls the market shut from
// 21:00 all year (the conservative side for "may I fetch"); for "has the
// closing price settled" the conservative side is the later hour.
const CLOSE_SETTLED_HOUR_UTC = 22;

// The most recent moment the weekly closing price is certainly in (Friday
// 22:00 UTC) at or before `now`.
export function lastMarketClose(now: Date = new Date()): Date {
  let close = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    CLOSE_SETTLED_HOUR_UTC
  );
  while (new Date(close).getUTCDay() !== 5 || close > now.getTime()) {
    close -= DAY_MS;
  }
  return new Date(close);
}

// The oldest capture time that still counts as fresh at `now`. A snapshot
// captured at or after it needs no update. getPrice() also hands it to
// insertSnapshotIfNoneSince, so two page loads that both saw a stale price
// write only one new row.
export function freshSince(now: Date = new Date()): Date {
  if (isMarketOpen(now)) {
    return new Date(now.getTime() - STALE_AFTER_MS);
  }
  return lastMarketClose(now);
}

// True when the newest snapshot is too old and a provider should be asked.
// No snapshot at all is always due — a first-ever price beats an empty
// dashboard.
export function isUpdateDue(
  capturedAt: Date | undefined,
  now: Date = new Date()
): boolean {
  if (!capturedAt) return true;
  return capturedAt.getTime() < freshSince(now).getTime();
}

// Start of the Phnom Penh calendar day containing `now`, and when it ends.
// The daily manual-refresh caps count from dayStart and reset at dayEnd.
export function phnomPenhDay(now: Date): { start: Date; end: Date } {
  const offset = PHNOM_PENH_UTC_OFFSET_MS;
  const start = Math.floor((now.getTime() + offset) / DAY_MS) * DAY_MS - offset;
  return { start: new Date(start), end: new Date(start + DAY_MS) };
}
