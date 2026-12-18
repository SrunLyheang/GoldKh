import type { PriceSnapshot } from "./getPrice";
import { isUpdateDue } from "./schedule";

// The derived view of a price snapshot's age — see CONTEXT.md, "price
// freshness". The dashboard reads it for its stale treatment, the landing
// page for its "as of" copy. The manual-refresh cooldown is per user and
// lives in ./manualRefresh.ts.
export interface PriceFreshness {
  // The newest price is older than the freshness window (30 minutes while
  // the market is open; from before the weekly close while it's shut — see
  // ./schedule.ts). The dashboard shows a stale treatment and getPrice()
  // tries the provider list again. Normally a stale price only shows when
  // that fetch failed.
  isStale: boolean;
}

export function priceFreshness(
  snapshot: Pick<PriceSnapshot, "capturedAt"> | undefined,
  now: number = Date.now()
): PriceFreshness {
  // No snapshot at all (empty price_snapshots) is stale, so getPrice()
  // falls through to a provider.
  return { isStale: isUpdateDue(snapshot?.capturedAt, new Date(now)) };
}
