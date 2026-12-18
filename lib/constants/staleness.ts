// These were sized to goldapi.io's 100 requests/month when it was the only
// provider. gold-api.com (keyless) is now primary and goldapi.io only the
// fallback, so the budget no longer binds; the values are unchanged for
// now — see CONTEXT.md "price freshness".
//
// Automatic updates: once a day (lib/price/schedule.ts), ~26/month.
// Manual refreshes: at most one per MANUAL_REFRESH_COOLDOWN_MS, across all
// users, and only for devices that have logged a transaction.

// The daily automatic update is due from 11:00 Phnom Penh time (UTC+7,
// no daylight saving) = 04:00 UTC. The first page load after it fetches.
export const DAILY_UPDATE_HOUR_UTC = 4;

// Minimum gap between user-triggered manual refreshes (POST
// /api/price/refresh), enforced globally, not per-user — there's one
// shared price feed, so a global cooldown is what protects the providers
// (and goldapi.io's quota, if it is reached as the fallback). One hour caps manual use at ~23 requests/day in the worst case.
export const MANUAL_REFRESH_COOLDOWN_MS = 60 * 60 * 1000;

// After a provider request fails (provider down, fallback quota gone), no
// further request — automatic or manual — is made for this long. Without
// it, every page load while the quota is gone would retry and fail.
export const PROVIDER_FAILURE_BACKOFF_MS = 60 * 60 * 1000;
