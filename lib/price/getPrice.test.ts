import { describe, expect, it, vi } from "vitest";
import {
  getPrice,
  type GetPriceDeps,
  type PriceProvider,
  type PriceSnapshot,
} from "./getPrice";
import {
  PRICE_FETCH_LOCK_MS,
  PROVIDER_FAILURE_BACKOFF_MS,
  STALE_AFTER_MS,
} from "@/lib/constants/staleness";

// Tuesday 2026-12-08 16:00 Phnom Penh — the market is open.
const NOW = new Date("2026-12-08T09:00:00Z");
const FRESH = new Date(NOW.getTime() - 10 * 60 * 1000);
const YESTERDAY = new Date("2026-12-07T09:00:00Z");

function snapshot(overrides: Partial<PriceSnapshot> = {}): PriceSnapshot {
  return {
    id: "snap-1",
    pricePerTroyOz: "2000",
    source: "goldapi.io",
    capturedAt: FRESH,
    ...overrides,
  };
}

function provider(
  impl: () => Promise<{ pricePerTroyOz: string; source: string }>,
  source = "goldapi.io"
): PriceProvider & { fetch: ReturnType<typeof vi.fn> } {
  return { source, fetch: vi.fn(impl) };
}

const ok = () => provider(async () => ({ pricePerTroyOz: "2100", source: "goldapi.io" }));
const down = () =>
  provider(async () => {
    throw new Error("goldapi.io responded with status 403");
  });

function makeDeps(overrides: Partial<GetPriceDeps> = {}): GetPriceDeps {
  return {
    getLatestSnapshot: vi.fn().mockResolvedValue(undefined),
    insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(snapshot()),
    getLatestFetchAttempt: vi.fn().mockResolvedValue(undefined),
    recordFetchAttempt: vi.fn().mockResolvedValue(undefined),
    tryAcquireLock: vi.fn().mockResolvedValue(true),
    releaseLock: vi.fn().mockResolvedValue(undefined),
    providers: [],
    now: () => NOW,
    ...overrides,
  };
}

describe("getPrice", () => {
  it("serves a fresh snapshot without calling a provider or taking the lock", async () => {
    const today = snapshot();
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(today),
      providers: [p],
    });

    expect(await getPrice(deps)).toBe(today);
    expect(p.fetch).not.toHaveBeenCalled();
    expect(deps.tryAcquireLock).not.toHaveBeenCalled();
  });

  it("does not refetch a price exactly 30 minutes old", async () => {
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(
        snapshot({ capturedAt: new Date(NOW.getTime() - STALE_AFTER_MS) })
      ),
      providers: [p],
    });

    await getPrice(deps);
    expect(p.fetch).not.toHaveBeenCalled();
  });

  it("fetches once the price is stale, inserting against the 30-minute window", async () => {
    const inserted = snapshot({ id: "snap-2", pricePerTroyOz: "2100" });
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(snapshot({ capturedAt: YESTERDAY })),
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(inserted),
      providers: [p],
    });

    expect(await getPrice(deps)).toBe(inserted);
    expect(p.fetch).toHaveBeenCalledOnce();
    expect(deps.insertSnapshotIfNoneSince).toHaveBeenCalledWith(
      { pricePerTroyOz: "2100", source: "goldapi.io" },
      new Date(NOW.getTime() - STALE_AFTER_MS)
    );
    expect(deps.recordFetchAttempt).toHaveBeenCalledWith({
      kind: "daily",
      source: "goldapi.io",
      ok: true,
    });
  });

  it("logs a failed request and falls back to the cache", async () => {
    const stale = snapshot({ capturedAt: YESTERDAY });
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(stale),
      providers: [down()],
    });

    expect(await getPrice(deps)).toBe(stale);
    expect(deps.recordFetchAttempt).toHaveBeenCalledWith({
      kind: "daily",
      source: "goldapi.io",
      ok: false,
      error: "goldapi.io responded with status 403",
    });
  });

  it("does not call a provider while backing off from a recent failure", async () => {
    const stale = snapshot({ capturedAt: YESTERDAY });
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(stale),
      getLatestFetchAttempt: vi.fn().mockResolvedValue({
        ok: false,
        attemptedAt: new Date(NOW.getTime() - PROVIDER_FAILURE_BACKOFF_MS + 1000),
      }),
      providers: [p],
    });

    expect(await getPrice(deps)).toBe(stale);
    expect(p.fetch).not.toHaveBeenCalled();
  });

  it("tries again once the backoff window has passed", async () => {
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(snapshot({ capturedAt: YESTERDAY })),
      getLatestFetchAttempt: vi.fn().mockResolvedValue({
        ok: false,
        attemptedAt: new Date(NOW.getTime() - PROVIDER_FAILURE_BACKOFF_MS),
      }),
      providers: [p],
    });

    await getPrice(deps);
    expect(p.fetch).toHaveBeenCalledOnce();
  });

  it("ignores the backoff when there is no cached price at all", async () => {
    const p = ok();
    const deps = makeDeps({
      getLatestFetchAttempt: vi.fn().mockResolvedValue({ ok: false, attemptedAt: NOW }),
      providers: [p],
    });

    await getPrice(deps);
    expect(p.fetch).toHaveBeenCalledOnce();
  });

  it("still returns the price when writing the usage log fails", async () => {
    const inserted = snapshot({ id: "snap-2" });
    const deps = makeDeps({
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(inserted),
      recordFetchAttempt: vi.fn().mockRejectedValue(new Error("db down")),
      providers: [ok()],
    });

    expect(await getPrice(deps)).toBe(inserted);
  });

  it("rotates to the next provider when the first one throws", async () => {
    const failing = down();
    const working = provider(async () => ({ pricePerTroyOz: "2100", source: "backup" }), "backup");
    const inserted = snapshot({ source: "backup" });
    const deps = makeDeps({
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(inserted),
      providers: [failing, working],
    });

    expect(await getPrice(deps)).toBe(inserted);
    expect(failing.fetch).toHaveBeenCalledOnce();
    expect(working.fetch).toHaveBeenCalledOnce();
  });

  it("throws when every provider fails and there is no cache at all", async () => {
    const deps = makeDeps({ providers: [down()] });
    await expect(getPrice(deps)).rejects.toThrow("All price providers failed");
  });

  it("falls through to the provider when the initial cache read throws", async () => {
    const inserted = snapshot({ id: "snap-after-read-failure" });
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi
        .fn()
        .mockRejectedValueOnce(new Error("Error connecting to database"))
        .mockResolvedValue(undefined),
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(inserted),
      providers: [p],
    });

    expect(await getPrice(deps)).toBe(inserted);
    expect(p.fetch).toHaveBeenCalledOnce();
  });

  it("throws when the initial cache read fails and every provider fails", async () => {
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockRejectedValue(new Error("Error connecting to database")),
      providers: [down()],
    });

    await expect(getPrice(deps)).rejects.toThrow("All price providers failed");
  });

  it("does not fetch on Sunday when the closing price is already in", async () => {
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi
        .fn()
        .mockResolvedValue(snapshot({ capturedAt: new Date("2026-12-12T05:00:00Z") })),
      providers: [p],
      now: () => new Date("2026-12-13T10:00:00Z"),
    });

    await getPrice(deps);
    expect(p.fetch).not.toHaveBeenCalled();
  });

  it("re-reads the latest snapshot when a concurrent insert wins the race", async () => {
    // insertSnapshotIfNoneSince returning undefined models the WHERE NOT
    // EXISTS conditional insert finding today's row already there.
    const wonByAnotherRequest = snapshot({ id: "snap-winner" });
    const deps = makeDeps({
      getLatestSnapshot: vi
        .fn()
        .mockResolvedValueOnce(undefined) // initial read
        .mockResolvedValueOnce(undefined) // re-check after taking the lock
        .mockResolvedValueOnce(wonByAnotherRequest),
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(undefined),
      providers: [ok()],
    });

    expect(await getPrice(deps)).toBe(wonByAnotherRequest);
  });

  describe("fetch lock (one provider call at a time)", () => {
    it("takes the lock before fetching and releases it after", async () => {
      const deps = makeDeps({
        getLatestSnapshot: vi.fn().mockResolvedValue(snapshot({ capturedAt: YESTERDAY })),
        providers: [ok()],
      });

      await getPrice(deps);
      expect(deps.tryAcquireLock).toHaveBeenCalledWith(
        expect.any(String),
        PRICE_FETCH_LOCK_MS
      );
      const holder = vi.mocked(deps.tryAcquireLock).mock.calls[0][0];
      expect(deps.releaseLock).toHaveBeenCalledWith(holder);
    });

    it("releases the lock even when every provider fails", async () => {
      const deps = makeDeps({
        getLatestSnapshot: vi.fn().mockResolvedValue(snapshot({ capturedAt: YESTERDAY })),
        providers: [down()],
      });

      await getPrice(deps);
      expect(deps.releaseLock).toHaveBeenCalledOnce();
    });

    it("serves the cached price without fetching while another request holds the lock", async () => {
      const stale = snapshot({ capturedAt: YESTERDAY });
      const p = ok();
      const deps = makeDeps({
        getLatestSnapshot: vi.fn().mockResolvedValue(stale),
        tryAcquireLock: vi.fn().mockResolvedValue(false),
        providers: [p],
      });

      expect(await getPrice(deps)).toBe(stale);
      expect(p.fetch).not.toHaveBeenCalled();
      expect(deps.releaseLock).not.toHaveBeenCalled();
    });

    it("fetches anyway when the lock is busy but there is no cached price", async () => {
      const p = ok();
      const deps = makeDeps({
        tryAcquireLock: vi.fn().mockResolvedValue(false),
        providers: [p],
      });

      await getPrice(deps);
      expect(p.fetch).toHaveBeenCalledOnce();
      expect(deps.releaseLock).not.toHaveBeenCalled();
    });

    // The lock only saves duplicate calls; if its table is missing or the
    // read fails, the price must still update.
    it("fetches without the lock when the lock can't be read", async () => {
      const p = ok();
      const deps = makeDeps({
        getLatestSnapshot: vi.fn().mockResolvedValue(snapshot({ capturedAt: YESTERDAY })),
        tryAcquireLock: vi.fn().mockRejectedValue(new Error('relation "price_fetch_lock" does not exist')),
        providers: [p],
      });

      await getPrice(deps);
      expect(p.fetch).toHaveBeenCalledOnce();
      expect(deps.releaseLock).not.toHaveBeenCalled();
    });

    it("skips the fetch when another request stored a fresh price just before the lock came free", async () => {
      const stale = snapshot({ capturedAt: YESTERDAY });
      const justStored = snapshot({ id: "snap-just-stored", capturedAt: NOW });
      const p = ok();
      const deps = makeDeps({
        getLatestSnapshot: vi
          .fn()
          .mockResolvedValueOnce(stale)
          .mockResolvedValueOnce(justStored),
        providers: [p],
      });

      expect(await getPrice(deps)).toBe(justStored);
      expect(p.fetch).not.toHaveBeenCalled();
      expect(deps.releaseLock).toHaveBeenCalledOnce();
    });
  });
});
