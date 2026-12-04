import {
  getLatestFetchAttempt,
  recordFetchAttempt,
  type PriceFetchAttempt,
  type PriceFetchKind,
} from "@/lib/db/queries/priceFetchAttempts";
import {
  getLatestSnapshot,
  insertSnapshotIfNoneSince,
  type NewPriceSnapshot,
  type PriceSnapshot,
} from "@/lib/db/queries/priceSnapshots";
import { isInFailureBackoff, logFetchAttempt } from "./fetchLog";
import { GOLDAPI_SOURCE, fetchGoldapiPrice, type NormalizedPrice } from "./providers/goldapi";
import { isDailyUpdateDue, lastDailyBoundary } from "./schedule";

// Re-exported so freshness.ts and callers that only speak the price layer
// don't need to reach into lib/db/queries for the row shape.
export type { PriceSnapshot };

export interface PriceProvider {
  source: string;
  fetch: () => Promise<NormalizedPrice>;
}

const PROVIDERS: PriceProvider[] = [
  { source: GOLDAPI_SOURCE, fetch: fetchGoldapiPrice },
];

export interface GetPriceDeps {
  getLatestSnapshot: () => Promise<PriceSnapshot | undefined>;
  insertSnapshotIfNoneSince: (
    price: NewPriceSnapshot,
    since: Date
  ) => Promise<PriceSnapshot | undefined>;
  getLatestFetchAttempt: () => Promise<PriceFetchAttempt | undefined>;
  recordFetchAttempt: (attempt: {
    kind: PriceFetchKind;
    source: string;
    ok: boolean;
    error?: string;
  }) => Promise<void>;
  providers: PriceProvider[];
  now: () => Date;
}

const defaultDeps: GetPriceDeps = {
  getLatestSnapshot,
  insertSnapshotIfNoneSince,
  getLatestFetchAttempt,
  recordFetchAttempt,
  providers: PROVIDERS,
  now: () => new Date(),
};

// The cached price, refreshed at most once a day — see ./schedule.ts and
// CONTEXT.md "price freshness". Page loads never call a provider except for
// the first load after the daily 11:00 Phnom Penh boundary. Falls back to
// the last cached price on total provider failure (CONTEXT.md invariant 8 —
// "always a price"), and only throws when there is no cache at all.
export async function getPrice(
  deps: GetPriceDeps = defaultDeps
): Promise<PriceSnapshot> {
  const now = deps.now();

  // A transient failure reading the cache (Neon cold start, network blip —
  // ./db/retryingFetch already retries these at the transport layer) must
  // not take down the page. Treat it as "no cache": fall through to the
  // provider list below, and if that also fails with nothing cached, the
  // final throw stands.
  let latest: PriceSnapshot | undefined;
  try {
    latest = await deps.getLatestSnapshot();
  } catch {
    latest = undefined;
  }

  if (latest && !isDailyUpdateDue(latest.capturedAt, now)) {
    return latest;
  }

  // The daily update is due, but the last provider request failed recently
  // (quota gone, provider down): serve the cache rather than spend another
  // request on what will most likely fail again. With no cache at all we
  // still try — a first-ever price beats an empty dashboard.
  if (latest && (await isInFailureBackoff(deps.getLatestFetchAttempt, now))) {
    return latest;
  }

  const since = lastDailyBoundary(now);
  for (const provider of deps.providers) {
    let price: NormalizedPrice;
    try {
      price = await provider.fetch();
    } catch (error) {
      await logFetchAttempt(deps.recordFetchAttempt, {
        kind: "daily",
        source: provider.source,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    await logFetchAttempt(deps.recordFetchAttempt, {
      kind: "daily",
      source: provider.source,
      ok: true,
    });

    try {
      const inserted = await deps.insertSnapshotIfNoneSince(price, since);
      if (inserted) {
        return inserted;
      }
      // A concurrent request already wrote today's row.
      const refreshed = await deps.getLatestSnapshot();
      if (refreshed) {
        return refreshed;
      }
    } catch {
      continue;
    }
  }

  if (latest) {
    return latest;
  }

  throw new Error("All price providers failed and no cached price exists");
}
