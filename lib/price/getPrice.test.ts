import { describe, expect, it, vi } from "vitest";
import {
  getPrice,
  type GetPriceDeps,
  type PriceProvider,
  type PriceSnapshot,
} from "./getPrice";
import { PROVIDER_FAILURE_BACKOFF_MS } from "@/lib/constants/staleness";

// Tuesday 2026-12-08 16:00 Phnom Penh — today's 11:00 boundary has passed.
const NOW = new Date("2026-12-08T09:00:00Z");
const TODAY_AFTER_BOUNDARY = new Date("2026-12-08T05:00:00Z");
const YESTERDAY = new Date("2026-12-07T09:00:00Z");

function snapshot(overrides: Partial<PriceSnapshot> = {}): PriceSnapshot {
  return {
    id: "snap-1",
    pricePerTroyOz: "2000",
    source: "goldapi.io",
    capturedAt: TODAY_AFTER_BOUNDARY,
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
    providers: [],
    now: () => NOW,
    ...overrides,
  };
}

describe("getPrice", () => {
  it("serves today's snapshot without calling a provider", async () => {
    const today = snapshot();
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi.fn().mockResolvedValue(today),
      providers: [p],
    });

    expect(await getPrice(deps)).toBe(today);
    expect(p.fetch).not.toHaveBeenCalled();
  });

  it("does not refetch a price from earlier today, however old it is", async () => {
    // Captured right after 11:00, now 16:00 — five hours old, still today's.
    const p = ok();
    const deps = makeDeps({
      getLatestSnapshot: vi
        .fn()
        .mockResolvedValue(snapshot({ capturedAt: new Date("2026-12-08T04:00:01Z") })),
      providers: [p],
    });

    await getPrice(deps);
    expect(p.fetch).not.toHaveBeenCalled();
  });

  it("fetches once the daily update is due, inserting against today's boundary", async () => {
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
      new Date("2026-12-08T04:00:00Z")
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

  it("does not fetch on Sunday when Saturday already caught Friday's close", async () => {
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
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(wonByAnotherRequest),
      insertSnapshotIfNoneSince: vi.fn().mockResolvedValue(undefined),
      providers: [ok()],
    });

    expect(await getPrice(deps)).toBe(wonByAnotherRequest);
  });
});
