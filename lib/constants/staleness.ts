// Price freshness and manual-refresh limits — see CONTEXT.md "price
// freshness". gold-api.com (free, keyless, 6 requests/second) is the
// primary provider, so these are set for a fresh price, not for a quota.
// goldapi.io (100 requests/month) is only reached when gold-api.com fails.

// While the market is open, a price older than this is stale: the dashboard
// greys it out and the next page load fetches a new one (getPrice()). At
// most ~48 automatic requests on a trading day, and only when someone visits.
export const STALE_AFTER_MS = 30 * 60 * 1000;

// Minimum gap between one user's manual refreshes (POST
// /api/price/refresh). Per user, not global: each device has its own.
export const MANUAL_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

// Manual refreshes that reach a provider, per Phnom Penh calendar day.
// Automatic (stale-price) updates never count toward either cap.
export const MANUAL_REFRESH_USER_DAILY_LIMIT = 25;
export const MANUAL_REFRESH_GLOBAL_DAILY_LIMIT = 100;

// A manual refresh within this long of the newest snapshot (anyone's)
// returns that snapshot instead of calling a provider, and doesn't count
// toward either daily cap.
export const MANUAL_REFRESH_REUSE_MS = 60 * 1000;

// After a provider request fails (provider down, fallback quota gone), no
// further request — automatic or manual — is made for this long. Without
// it, every page load during an outage would retry and fail. Short, because
// a stale price turns grey after 30 minutes.
export const PROVIDER_FAILURE_BACKOFF_MS = 10 * 60 * 1000;

// How long one request may hold the price-fetch lock (price_fetch_lock)
// before another may take it over. Longer than a provider call can take
// (8s gold-api.com timeout, then the fallback), short enough that a request
// that died mid-fetch doesn't block updates for long.
export const PRICE_FETCH_LOCK_MS = 30 * 1000;

// Cambodia is UTC+7 with no daylight saving. The daily refresh caps reset
// at midnight Phnom Penh time.
export const PHNOM_PENH_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
