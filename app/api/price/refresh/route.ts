import * as Sentry from "@sentry/nextjs";
import { apiError, apiOk } from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/api/sameOrigin";
import { withAuthAndRateLimit } from "@/lib/api/withAuthAndRateLimit";
import {
  MANUAL_REFRESH_COOLDOWN_MS,
  MANUAL_REFRESH_REUSE_MS,
  MANUAL_REFRESH_USER_DAILY_LIMIT,
  PRICE_FETCH_LOCK_MS,
  PROVIDER_FAILURE_BACKOFF_MS,
} from "@/lib/constants/staleness";
import {
  getLatestFetchAttempt,
  recordFetchAttempt,
} from "@/lib/db/queries/priceFetchAttempts";
import {
  releasePriceFetchLock,
  tryAcquirePriceFetchLock,
} from "@/lib/db/queries/priceFetchLock";
import {
  claimManualRefresh,
  getManualRefreshUsage,
} from "@/lib/db/queries/manualPriceRefreshes";
import {
  getLatestSnapshot,
  insertSnapshot,
} from "@/lib/db/queries/priceSnapshots";
import { userHasTransactions } from "@/lib/db/queries/transactions";
import { t } from "@/lib/i18n/dictionary";
import { isInFailureBackoff } from "@/lib/price/fetchLog";
import {
  manualRefreshGate,
  type ManualRefreshGate,
} from "@/lib/price/manualRefresh";
import { isMarketOpen } from "@/lib/price/marketHours";
import {
  PRICE_PROVIDERS,
  fetchFromProviders,
} from "@/lib/price/providers";

// A 429 whose Retry-After tells the client when to try again. The client
// (lib/price/requestPriceRefresh.ts) turns it into the button's lock and
// shows `message`.
function retryLaterResponse(
  code: string,
  message: string,
  retryAt: number,
): Response {
  const res = apiError(code, message, 429);
  const retryAfter = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
  res.headers.set("Retry-After", String(retryAfter));
  return res;
}

function blockedResponse(
  gate: Exclude<ManualRefreshGate, { kind: "allowed" }>,
): Response {
  switch (gate.kind) {
    case "cooldown":
      return retryLaterResponse(
        "COOLDOWN",
        t.refresh.youRefreshedRecently,
        gate.endsAt,
      );
    case "userDailyLimit":
      return retryLaterResponse(
        "DAILY_LIMIT",
        t.refresh.userDailyLimit(MANUAL_REFRESH_USER_DAILY_LIMIT),
        gate.endsAt,
      );
    case "globalDailyLimit":
      return retryLaterResponse(
        "GLOBAL_DAILY_LIMIT",
        t.refresh.globalDailyLimit,
        gate.endsAt,
      );
  }
}

// Manual price refresh — bypasses getPrice()'s 30-minute freshness window
// for a user who wants a current price now. See CONTEXT.md "manual refresh
// limits". In order:
//   - only devices with at least one logged transaction may refresh, and
//     not while the market is closed;
//   - a snapshot under MANUAL_REFRESH_REUSE_MS old (anyone's) is returned
//     as is: no provider call, and it doesn't count toward any limit;
//   - per device: one refresh per MANUAL_REFRESH_COOLDOWN_MS, and
//     MANUAL_REFRESH_USER_DAILY_LIMIT a day; for everyone together,
//     MANUAL_REFRESH_GLOBAL_DAILY_LIMIT a day (automatic updates exempt);
//   - the failure backoff: no request for a while after one failed;
//   - the shared price-fetch lock, so only one request fetches at a time
//     across every server instance;
//   - `withAuthAndRateLimit`'s per-device request window, against bursts.
export const POST = withAuthAndRateLimit(async (request, { userId }) => {
  const crossOrigin = assertSameOrigin(request);
  if (crossOrigin) return crossOrigin;

  // The dashboard hides the button for these devices; this is the
  // server-side half, so a direct POST can't trigger a fetch either.
  if (!(await userHasTransactions(userId))) {
    return apiError(
      "NO_TRANSACTIONS",
      "Log a transaction first to refresh the price",
      403,
    );
  }

  // The spot market is closed on weekends — a provider would only echo
  // Friday's close, so don't make a request for it. The dashboard already
  // disables the button in this state; this guards a tab left open across
  // the weekend boundary.
  if (!isMarketOpen()) {
    return apiError("MARKET_CLOSED", t.refresh.marketClosed, 409);
  }

  const now = new Date();
  let holder: string | null = null;

  try {
    // Someone (any user, or a page load) fetched within the last minute:
    // that price is as current as a new call would be.
    const latest = await getLatestSnapshot();
    if (
      latest &&
      now.getTime() - latest.capturedAt.getTime() < MANUAL_REFRESH_REUSE_MS
    ) {
      const gate = manualRefreshGate(
        await getManualRefreshUsage(userId, now),
        now.getTime(),
      );
      return apiOk({
        ...latest,
        cooldownEndsAt: gate.kind === "allowed" ? null : gate.endsAt,
      });
    }

    const gate = manualRefreshGate(
      await getManualRefreshUsage(userId, now),
      now.getTime(),
    );
    if (gate.kind !== "allowed") {
      return blockedResponse(gate);
    }

    // The last provider request failed (provider down, fallback quota
    // gone) — don't make another one yet. Retry-After is approximate: the
    // full window.
    if (await isInFailureBackoff(getLatestFetchAttempt, now)) {
      return retryLaterResponse(
        "COOLDOWN",
        t.refresh.couldntRefresh,
        Date.now() + PROVIDER_FAILURE_BACKOFF_MS,
      );
    }

    // Another request (a page load or another user's refresh) is fetching
    // right now; its price lands in a moment. If the lock itself can't be
    // read, carry on: claimManualRefresh still enforces the limits.
    const candidate = crypto.randomUUID();
    try {
      if (await tryAcquirePriceFetchLock(candidate, PRICE_FETCH_LOCK_MS)) {
        holder = candidate;
      } else {
        return retryLaterResponse(
          "COOLDOWN",
          t.refresh.inProgress,
          Date.now() + 10_000,
        );
      }
    } catch {
      holder = null;
    }

    // Records the refresh only if every limit still allows it, in one
    // statement. Losing here means a parallel request from this device
    // claimed first: report whatever limit now applies.
    if (!(await claimManualRefresh(userId, now))) {
      const after = manualRefreshGate(
        await getManualRefreshUsage(userId, now),
        now.getTime(),
      );
      return blockedResponse(
        after.kind === "allowed"
          ? { kind: "cooldown", endsAt: now.getTime() + MANUAL_REFRESH_COOLDOWN_MS }
          : after,
      );
    }

    let price;
    try {
      price = await fetchFromProviders(
        PRICE_PROVIDERS,
        "manual",
        recordFetchAttempt,
      );
    } catch (error) {
      // Every provider failing is worth an alert: gold-api.com is down and
      // goldapi.io is too (or its quota is gone, or its key isn't set).
      Sentry.captureException(error);
      return apiError(
        "PROVIDER_ERROR",
        "Couldn't reach the price provider — try again shortly",
        502,
      );
    }

    const inserted = await insertSnapshot(price, { manual: true });
    return apiOk({
      ...inserted,
      cooldownEndsAt: now.getTime() + MANUAL_REFRESH_COOLDOWN_MS,
    });
  } catch (error) {
    // A database failure reading or recording the limits, or storing the
    // price. The client shows the message; the cached price stays up.
    Sentry.captureException(error);
    return apiError("REFRESH_UNAVAILABLE", t.refresh.couldntRefresh, 503);
  } finally {
    if (holder) {
      await releasePriceFetchLock(holder).catch(() => undefined);
    }
  }
});
