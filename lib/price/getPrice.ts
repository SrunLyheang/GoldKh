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
import {
  releasePriceFetchLock,
  tryAcquirePriceFetchLock,
} from "@/lib/db/queries/priceFetchLock";
import { PRICE_FETCH_LOCK_MS } from "@/lib/constants/staleness";
import { isInFailureBackoff, logFetchAttempt } from "./fetchLog";
import {
  PRICE_PROVIDERS,
  type NormalizedPrice,
  type PriceProvider,
} from "./providers";
import { freshSince, isUpdateDue } from "./schedule";

// Re-exported so freshness.ts and callers that only speak the price layer
// don't need to reach into lib/db/queries for the row shape.
export type { PriceSnapshot, PriceProvider };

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
  tryAcquireLock: (holder: string, ttlMs: number) => Promise<boolean>;
  releaseLock: (holder: string) => Promise<void>;
  providers: PriceProvider[];
  now: () => Date;
}

const defaultDeps: GetPriceDeps = {
  getLatestSnapshot,
  insertSnapshotIfNoneSince,
  getLatestFetchAttempt,
  recordFetchAttempt,
  tryAcquireLock: tryAcquirePriceFetchLock,
  releaseLock: releasePriceFetchLock,
  providers: PRICE_PROVIDERS,
  now: () => new Date(),
};

// Whether this request should fetch: "acquired" (it holds the lock),
// "busy" (another request is already fetching), or "unavailable" (the lock
// itself couldn't be read, e.g. the table doesn't exist yet). The lock only
// saves duplicate provider calls; it must never be why the price stops
// updating, so "unavailable" is treated like "acquired" without a release.
async function takeFetchLock(
  deps: GetPriceDeps,
  holder: string
): Promise<"acquired" | "busy" | "unavailable"> {
  try {
    return (await deps.tryAcquireLock(holder, PRICE_FETCH_LOCK_MS))
      ? "acquired"
      : "busy";
  } catch {
    return "unavailable";
  }
}

// The cached price, refreshed when it goes stale — see ./schedule.ts and
// CONTEXT.md "price freshness". Every page load reads price_snapshots, the
// one cache shared by all users and servers. Only a load that finds the
// price stale (over 30 minutes old while the market is open) calls a
// provider, and only one such load at a time: the others serve the cached
// price. Falls back to the last cached price on total provider failure
// (CONTEXT.md invariant 8 — "always a price"), and only throws when there
// is no cache at all.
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

  if (latest && !isUpdateDue(latest.capturedAt, now)) {
    return latest;
  }

  // An update is due, but the last provider request failed recently
  // (provider down, fallback quota gone): serve the cache rather than spend another
  // request on what will most likely fail again. With no cache at all we
  // still try — a first-ever price beats an empty dashboard.
  if (latest && (await isInFailureBackoff(deps.getLatestFetchAttempt, now))) {
    return latest;
  }

  // Another request is already fetching: serve the cache now rather than
  // make a duplicate provider call. With no cache at all, fetch anyway.
  const holder = crypto.randomUUID();
  const lock = await takeFetchLock(deps, holder);
  if (lock === "busy" && latest) {
    return latest;
  }

  try {
    // The lock may have come free because another request just finished
    // fetching. Re-read so this one doesn't fetch the same price again.
    if (lock === "acquired") {
      const current = await deps.getLatestSnapshot().catch(() => latest);
      if (current && !isUpdateDue(current.capturedAt, now)) {
        return current;
      }
    }
    return await fetchAndStore(deps, latest, now);
  } finally {
    if (lock === "acquired") {
      // Best-effort: if this fails the lock simply expires.
      await deps.releaseLock(holder).catch(() => undefined);
    }
  }
}

async function fetchAndStore(
  deps: GetPriceDeps,
  latest: PriceSnapshot | undefined,
  now: Date
): Promise<PriceSnapshot> {
  const since = freshSince(now);
  for (const provider of deps.providers) {
    let price: NormalizedPrice;
    // "daily" is the log's name for an automatic (stale-price) request,
    // kept from when there was one a day; "manual" is the refresh button.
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
      // A concurrent request already wrote a fresh row.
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
