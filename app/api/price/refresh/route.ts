import * as Sentry from "@sentry/nextjs";
import { apiError, apiOk } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/api/sameOrigin";
import { withAuthAndRateLimit } from "@/lib/api/withAuthAndRateLimit";
import { PROVIDER_FAILURE_BACKOFF_MS } from "@/lib/constants/staleness";
import {
  getLatestFetchAttempt,
  recordFetchAttempt,
} from "@/lib/db/queries/priceFetchAttempts";
import {
  getLatestSnapshot,
  insertSnapshot,
} from "@/lib/db/queries/priceSnapshots";
import { userHasTransactions } from "@/lib/db/queries/transactions";
import { priceFreshness } from "@/lib/price/freshness";
import { isInFailureBackoff, logFetchAttempt } from "@/lib/price/fetchLog";
import { isMarketOpen } from "@/lib/price/marketHours";
import {
  GOLDAPI_SOURCE,
  fetchGoldapiPrice,
} from "@/lib/price/providers/goldapi";

let globalRefreshLeaseOwner: string | null = null;

function getCooldownResponse(cooldownEndsAt: number): Response {
  const res = apiError(
    "COOLDOWN",
    "Price was refreshed recently — try again later",
    429,
  );
  const retryAfter = Math.max(
    1,
    Math.ceil((cooldownEndsAt - Date.now()) / 1000),
  );
  res.headers.set("Retry-After", String(retryAfter));
  return res;
}

function tryAcquireGlobalRefreshLease(userId: string): boolean {
  if (globalRefreshLeaseOwner !== null) {
    return false;
  }
  globalRefreshLeaseOwner = userId;
  return true;
}

function releaseGlobalRefreshLease(): void {
  globalRefreshLeaseOwner = null;
}

// Deliberately bypasses getPrice()'s staleness cache — this route exists for
// a user who wants a current price now.
//
// Layers protecting goldapi.io's 100/month quota:
//   - only devices with at least one logged transaction may refresh;
//   - the global one-hour manual-refresh cooldown below (one shared feed);
//   - the failure backoff: no request for an hour after one failed;
//   - `withAuthAndRateLimit`'s per-user window, which caps how many
//     requests a single user can fire while the cooldown check and the
//     insert are still racing. Without it, N concurrent requests from one
//     tab all observe `cooldownEndsAt === null` at the boundary and all
//     hit the provider.
export const POST = withAuthAndRateLimit(async (request, { userId }) => {
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  // The dashboard hides the button for these devices; this is the
  // server-side half, so a direct POST can't spend the quota either.
  if (!(await userHasTransactions(userId))) {
    return apiError(
      "NO_TRANSACTIONS",
      "Log a transaction first to refresh the price",
      403,
    );
  }

  // The spot market is closed on weekends — goldapi.io would only echo
  // Friday's close, so don't spend a request on it. The dashboard already
  // disables the button in this state; this guards a tab left open across
  // the weekend boundary.
  if (!isMarketOpen()) {
    return apiError(
      "MARKET_CLOSED",
      "Market's closed — prices resume Monday",
      409,
    );
  }

  // Gate on the newest snapshot of any kind, so a manual refresh right after
  // a page load that already pulled a fresh price is a no-op.
  const { cooldownEndsAt } = priceFreshness(await getLatestSnapshot());
  if (cooldownEndsAt !== null) {
    return getCooldownResponse(cooldownEndsAt);
  }

  // The last provider request failed (quota gone, provider down) — don't
  // spend another one yet. Retry-After is approximate: the full window.
  if (await isInFailureBackoff(getLatestFetchAttempt, new Date())) {
    return getCooldownResponse(Date.now() + PROVIDER_FAILURE_BACKOFF_MS);
  }

  if (!tryAcquireGlobalRefreshLease(userId)) {
    return getCooldownResponse(Date.now() + 60_000);
  }

  try {
    let price;
    try {
      price = await fetchGoldapiPrice();
    } catch (error) {
      await logFetchAttempt(recordFetchAttempt, {
        kind: "manual",
        source: GOLDAPI_SOURCE,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    await logFetchAttempt(recordFetchAttempt, {
      kind: "manual",
      source: GOLDAPI_SOURCE,
      ok: true,
    });
    const inserted = await insertSnapshot(price, { manual: true });
    return apiOk({
      ...inserted,
      cooldownEndsAt: priceFreshness(inserted).cooldownEndsAt,
    });
  } catch (error) {
    // The provider failing is the one path here that is worth an alert —
    // it means the quota is exhausted or goldapi.io is down. Swallowing it
    // silently (as before) hid both.
    Sentry.captureException(error);
    return apiError(
      "PROVIDER_ERROR",
      "Couldn't reach the price provider — try again shortly",
      502,
    );
  } finally {
    releaseGlobalRefreshLease();
  }
});
