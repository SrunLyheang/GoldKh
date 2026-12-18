import { DAILY_UPDATE_HOUR_UTC } from "@/lib/constants/staleness";

const DAY_MS = 24 * 60 * 60 * 1000;

// The daily price update — see CONTEXT.md "price freshness".
//
// The price is due for an automatic update once a day, at 11:00 Phnom Penh
// time (04:00 UTC, Cambodia has no daylight saving). It is not a timer: the
// first page load after that moment does the fetch, and every other load
// that day reads the cache (~26 provider requests/month). This was sized to
// goldapi.io's 100/month quota; gold-api.com is now primary, so it no
// longer binds — see lib/price/providers/index.ts.
//
// Which boundaries count:
//   - Monday–Friday 11:00: the market is trading, so a new price is due.
//   - Saturday 11:00: the one weekend catch-up. Friday's 11:00 fetch lands
//     before the weekly close (Friday 17:00 New York = Saturday 04:00–05:00
//     Phnom Penh), so this fetch picks up the actual closing price, which
//     then holds until Monday.
//   - Sunday 11:00: skipped — Saturday's price is already the close.
//
// Returns the most recent counting boundary at or before `now`. A snapshot
// captured before it is due for replacement; one captured at or after it
// is today's price.
export function lastDailyBoundary(now: Date = new Date()): Date {
  const todayBoundary = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    DAILY_UPDATE_HOUR_UTC
  );
  let boundary =
    now.getTime() >= todayBoundary ? todayBoundary : todayBoundary - DAY_MS;
  // Walk back over Sunday's boundary (UTC day 0 is the same calendar day
  // in Phnom Penh at 04:00 UTC = 11:00 ICT).
  if (new Date(boundary).getUTCDay() === 0) {
    boundary -= DAY_MS;
  }
  return new Date(boundary);
}

// True when the newest snapshot predates the last counting boundary, i.e.
// the automatic once-a-day update hasn't happened yet. No snapshot at all
// is always due — a first-ever price beats an empty dashboard.
export function isDailyUpdateDue(
  capturedAt: Date | undefined,
  now: Date = new Date()
): boolean {
  if (!capturedAt) return true;
  return capturedAt.getTime() < lastDailyBoundary(now).getTime();
}
