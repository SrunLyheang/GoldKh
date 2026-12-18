import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MANUAL_REFRESH_COOLDOWN_MS,
  MANUAL_REFRESH_GLOBAL_DAILY_LIMIT,
  MANUAL_REFRESH_REUSE_MS,
  MANUAL_REFRESH_USER_DAILY_LIMIT,
} from "@/lib/constants/staleness";

const {
  deviceIdMock,
  getLatestSnapshotMock,
  insertSnapshotMock,
  fetchGoldApiComPriceMock,
  fetchGoldapiPriceMock,
  isMarketOpenMock,
  isRateLimitedMock,
  captureExceptionMock,
  userHasTransactionsMock,
  getLatestFetchAttemptMock,
  recordFetchAttemptMock,
  tryAcquireLockMock,
  releaseLockMock,
  getUsageMock,
  claimMock,
} = vi.hoisted(() => ({
  userHasTransactionsMock: vi.fn(),
  getLatestFetchAttemptMock: vi.fn(),
  recordFetchAttemptMock: vi.fn(),
  deviceIdMock: vi.fn(),
  getLatestSnapshotMock: vi.fn(),
  insertSnapshotMock: vi.fn(),
  fetchGoldApiComPriceMock: vi.fn(),
  fetchGoldapiPriceMock: vi.fn(),
  isMarketOpenMock: vi.fn(),
  isRateLimitedMock: vi.fn(),
  captureExceptionMock: vi.fn(),
  tryAcquireLockMock: vi.fn(),
  releaseLockMock: vi.fn(),
  getUsageMock: vi.fn(),
  claimMock: vi.fn(),
}));

vi.mock("@/lib/identity/server", () => ({
  getDeviceId: deviceIdMock,
}));

vi.mock("@sentry/nextjs", () => ({
  captureException: captureExceptionMock,
}));

vi.mock("@/lib/api/rateLimit", () => ({
  isRateLimited: isRateLimitedMock,
}));

vi.mock("@/lib/db/queries/priceSnapshots", () => ({
  getLatestSnapshot: getLatestSnapshotMock,
  insertSnapshot: insertSnapshotMock,
}));

// Both provider modules are mocked; the provider list and fallback walk in
// @/lib/price/providers run for real, so these tests cover the order too.
vi.mock("@/lib/price/providers/goldApiCom", () => ({
  GOLD_API_COM_SOURCE: "gold-api.com",
  fetchGoldApiComPrice: fetchGoldApiComPriceMock,
}));

vi.mock("@/lib/price/providers/goldapi", () => ({
  GOLDAPI_SOURCE: "goldapi.io",
  fetchGoldapiPrice: fetchGoldapiPriceMock,
}));

vi.mock("@/lib/db/queries/transactions", () => ({
  userHasTransactions: userHasTransactionsMock,
}));

vi.mock("@/lib/db/queries/priceFetchAttempts", () => ({
  getLatestFetchAttempt: getLatestFetchAttemptMock,
  recordFetchAttempt: recordFetchAttemptMock,
}));

vi.mock("@/lib/db/queries/priceFetchLock", () => ({
  tryAcquirePriceFetchLock: tryAcquireLockMock,
  releasePriceFetchLock: releaseLockMock,
}));

vi.mock("@/lib/db/queries/manualPriceRefreshes", () => ({
  getManualRefreshUsage: getUsageMock,
  claimManualRefresh: claimMock,
}));

vi.mock("@/lib/price/marketHours", () => ({
  isMarketOpen: isMarketOpenMock,
}));

// manualRefreshGate is pure and not mocked: tests drive it through the
// usage the mocked query returns.
import { POST } from "./route";

const MIN = 60 * 1000;

function post(init?: RequestInit) {
  return POST(
    new Request("http://localhost/api/price/refresh", {
      method: "POST",
      ...init,
    }),
  );
}

function usage(over: Record<string, unknown> = {}) {
  return {
    lastRequestedAt: undefined,
    userCountToday: 0,
    globalCountToday: 0,
    ...over,
  };
}

function expectNoProviderCall() {
  expect(fetchGoldApiComPriceMock).not.toHaveBeenCalled();
  expect(fetchGoldapiPriceMock).not.toHaveBeenCalled();
}

const retryAfter = (res: Response) => Number(res.headers.get("Retry-After"));

describe("POST /api/price/refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isMarketOpenMock.mockReturnValue(true);
    isRateLimitedMock.mockResolvedValue(false);
    deviceIdMock.mockResolvedValue("dev_123");
    userHasTransactionsMock.mockResolvedValue(true);
    getLatestFetchAttemptMock.mockResolvedValue(undefined);
    recordFetchAttemptMock.mockResolvedValue(undefined);
    getLatestSnapshotMock.mockResolvedValue(undefined);
    getUsageMock.mockResolvedValue(usage());
    claimMock.mockResolvedValue(true);
    tryAcquireLockMock.mockResolvedValue(true);
    releaseLockMock.mockResolvedValue(undefined);
    fetchGoldApiComPriceMock.mockResolvedValue({
      pricePerTroyOz: "2500.0000",
      source: "gold-api.com",
    });
    insertSnapshotMock.mockResolvedValue({
      id: "snap_1",
      pricePerTroyOz: "2500.0000",
      source: "gold-api.com",
      capturedAt: new Date(),
    });
  });

  describe("guards before any limit", () => {
    it("returns 403 NO_TRANSACTIONS for a device that has logged no transactions", async () => {
      userHasTransactionsMock.mockResolvedValue(false);

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(403);
      expect(body.error.code).toBe("NO_TRANSACTIONS");
      expect(userHasTransactionsMock).toHaveBeenCalledWith("dev_123");
      expectNoProviderCall();
    });

    it("returns 409 MARKET_CLOSED without calling the provider when the market is closed", async () => {
      isMarketOpenMock.mockReturnValue(false);

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.error.code).toBe("MARKET_CLOSED");
      expectNoProviderCall();
    });

    it("returns 401 when there is no session", async () => {
      deviceIdMock.mockResolvedValue(null);

      const res = await post();

      expect(res.status).toBe(401);
      expectNoProviderCall();
    });

    it("returns 429 RATE_LIMITED when the per-device request window is exceeded", async () => {
      isRateLimitedMock.mockResolvedValue(true);

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("RATE_LIMITED");
      expectNoProviderCall();
    });

    it("rejects a cross-origin request with 403 before touching the provider", async () => {
      const res = await post({ headers: { origin: "https://evil.example" } });
      const body = await res.json();

      expect(res.status).toBe(403);
      expect(body.error.code).toBe("CROSS_ORIGIN");
      expectNoProviderCall();
    });
  });

  describe("a refresh that reaches the provider", () => {
    it("claims the refresh, fetches, stores a manual snapshot and returns a 5-minute cooldown", async () => {
      const before = Date.now();
      const res = await post({ headers: { origin: "http://localhost" } });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(claimMock).toHaveBeenCalledWith("dev_123", expect.any(Date));
      expect(insertSnapshotMock).toHaveBeenCalledWith(
        { pricePerTroyOz: "2500.0000", source: "gold-api.com" },
        { manual: true },
      );
      expect(body.data.id).toBe("snap_1");
      expect(body.data.cooldownEndsAt).toBeGreaterThanOrEqual(
        before + MANUAL_REFRESH_COOLDOWN_MS,
      );
      expect(recordFetchAttemptMock).toHaveBeenCalledWith({
        kind: "manual",
        source: "gold-api.com",
        ok: true,
      });
      // The paid fallback is never touched when the free provider answers.
      expect(fetchGoldapiPriceMock).not.toHaveBeenCalled();
    });

    it("holds the shared fetch lock while fetching and releases it after", async () => {
      await post();

      expect(tryAcquireLockMock).toHaveBeenCalledOnce();
      const holder = tryAcquireLockMock.mock.calls[0][0];
      expect(releaseLockMock).toHaveBeenCalledWith(holder);
    });

    it("falls back to goldapi.io when gold-api.com fails, logging both requests", async () => {
      fetchGoldApiComPriceMock.mockRejectedValue(
        new Error("gold-api.com responded with status 503"),
      );
      fetchGoldapiPriceMock.mockResolvedValue({
        pricePerTroyOz: "2501.0000",
        source: "goldapi.io",
      });

      const res = await post();

      expect(res.status).toBe(200);
      expect(insertSnapshotMock).toHaveBeenCalledWith(
        { pricePerTroyOz: "2501.0000", source: "goldapi.io" },
        { manual: true },
      );
      expect(recordFetchAttemptMock.mock.calls.map(([a]) => a)).toEqual([
        {
          kind: "manual",
          source: "gold-api.com",
          ok: false,
          error: "gold-api.com responded with status 503",
        },
        { kind: "manual", source: "goldapi.io", ok: true },
      ]);
      expect(captureExceptionMock).not.toHaveBeenCalled();
    });

    it("returns 502, reports to Sentry and releases the lock when every provider throws", async () => {
      fetchGoldApiComPriceMock.mockRejectedValue(new Error("network error"));
      fetchGoldapiPriceMock.mockRejectedValue(
        new Error("GOLDAPI_IO_API_KEY is not set"),
      );

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(502);
      expect(body.error.code).toBe("PROVIDER_ERROR");
      expect(insertSnapshotMock).not.toHaveBeenCalled();
      expect(captureExceptionMock).toHaveBeenCalledTimes(1);
      const reported = captureExceptionMock.mock.calls[0][0] as Error;
      expect(reported.message).toContain("network error");
      expect(reported.message).toContain("GOLDAPI_IO_API_KEY is not set");
      // It reached the providers, so it still counts toward the limits.
      expect(claimMock).toHaveBeenCalledOnce();
      expect(releaseLockMock).toHaveBeenCalledOnce();
    });
  });

  describe("reusing a just-fetched price", () => {
    it("returns a snapshot under a minute old without fetching or counting the refresh", async () => {
      const recent = {
        id: "snap_recent",
        pricePerTroyOz: "2499.0000",
        source: "gold-api.com",
        capturedAt: new Date(Date.now() - 30_000),
      };
      getLatestSnapshotMock.mockResolvedValue(recent);

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.data.id).toBe("snap_recent");
      expect(body.data.cooldownEndsAt).toBeNull();
      expectNoProviderCall();
      expect(claimMock).not.toHaveBeenCalled();
      expect(tryAcquireLockMock).not.toHaveBeenCalled();
    });

    it("keeps this device's own cooldown on a reused price", async () => {
      const last = new Date(Date.now() - 2 * MIN);
      getLatestSnapshotMock.mockResolvedValue({
        id: "snap_recent",
        pricePerTroyOz: "2499.0000",
        source: "gold-api.com",
        capturedAt: new Date(Date.now() - 10_000),
      });
      getUsageMock.mockResolvedValue(usage({ lastRequestedAt: last }));

      const body = await (await post()).json();

      expect(body.data.cooldownEndsAt).toBe(
        last.getTime() + MANUAL_REFRESH_COOLDOWN_MS,
      );
    });

    it("fetches again once the newest snapshot is older than the reuse window", async () => {
      getLatestSnapshotMock.mockResolvedValue({
        id: "snap_old",
        pricePerTroyOz: "2499.0000",
        source: "gold-api.com",
        capturedAt: new Date(Date.now() - MANUAL_REFRESH_REUSE_MS - 1_000),
      });

      const res = await post();

      expect(res.status).toBe(200);
      expect(fetchGoldApiComPriceMock).toHaveBeenCalledOnce();
    });
  });

  describe("limits", () => {
    it("holds a 5-minute cooldown for this device after its own refresh", async () => {
      getUsageMock.mockResolvedValue(
        usage({ lastRequestedAt: new Date(Date.now() - MIN) }),
      );

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("COOLDOWN");
      expect(retryAfter(res)).toBeGreaterThan(3 * 60);
      expect(retryAfter(res)).toBeLessThanOrEqual(4 * 60);
      expectNoProviderCall();
      expect(claimMock).not.toHaveBeenCalled();
    });

    it("does not lock this device because someone else refreshed a few minutes ago", async () => {
      getLatestSnapshotMock.mockResolvedValue({
        id: "snap_other_user",
        pricePerTroyOz: "2499.0000",
        source: "gold-api.com",
        capturedAt: new Date(Date.now() - 2 * MIN),
      });
      getUsageMock.mockResolvedValue(usage({ globalCountToday: 7 }));

      const res = await post();

      expect(res.status).toBe(200);
      expect(fetchGoldApiComPriceMock).toHaveBeenCalledOnce();
    });

    it("returns 429 DAILY_LIMIT until midnight after this device's 25 refreshes", async () => {
      getUsageMock.mockResolvedValue(
        usage({ userCountToday: MANUAL_REFRESH_USER_DAILY_LIMIT }),
      );

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("DAILY_LIMIT");
      expect(body.error.message).toContain(
        String(MANUAL_REFRESH_USER_DAILY_LIMIT),
      );
      expect(retryAfter(res)).toBeGreaterThan(0);
      expect(retryAfter(res)).toBeLessThanOrEqual(24 * 60 * 60);
      expectNoProviderCall();
    });

    it("returns 429 GLOBAL_DAILY_LIMIT after 100 refreshes across everyone", async () => {
      getUsageMock.mockResolvedValue(
        usage({ globalCountToday: MANUAL_REFRESH_GLOBAL_DAILY_LIMIT }),
      );

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("GLOBAL_DAILY_LIMIT");
      expectNoProviderCall();
    });

    it("returns 429 without calling the provider while backing off from a failed request", async () => {
      getLatestFetchAttemptMock.mockResolvedValue({
        ok: false,
        attemptedAt: new Date(Date.now() - 2 * MIN),
      });

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("COOLDOWN");
      expect(retryAfter(res)).toBeGreaterThan(0);
      expectNoProviderCall();
      expect(claimMock).not.toHaveBeenCalled();
    });

    it("reports the limit that applies when a parallel request claims first", async () => {
      claimMock.mockResolvedValue(false);
      getUsageMock
        .mockResolvedValueOnce(usage())
        .mockResolvedValueOnce(usage({ lastRequestedAt: new Date() }));

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("COOLDOWN");
      expectNoProviderCall();
      expect(releaseLockMock).toHaveBeenCalledOnce();
    });
  });

  describe("the shared fetch lock", () => {
    it("returns 429 without counting the refresh while another request is fetching", async () => {
      tryAcquireLockMock.mockResolvedValue(false);

      const res = await post();
      const body = await res.json();

      expect(res.status).toBe(429);
      expect(body.error.code).toBe("COOLDOWN");
      expect(retryAfter(res)).toBeLessThanOrEqual(10);
      expectNoProviderCall();
      expect(claimMock).not.toHaveBeenCalled();
      expect(releaseLockMock).not.toHaveBeenCalled();
    });

    it("still refreshes when the lock can't be read, without releasing it", async () => {
      tryAcquireLockMock.mockRejectedValue(new Error("lock table missing"));

      const res = await post();

      expect(res.status).toBe(200);
      expect(claimMock).toHaveBeenCalledOnce();
      expect(releaseLockMock).not.toHaveBeenCalled();
    });
  });

  it("returns 503 and reports to Sentry when the limits can't be read", async () => {
    getUsageMock.mockRejectedValue(
      new Error('relation "manual_price_refreshes" does not exist'),
    );

    const res = await post();
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error.code).toBe("REFRESH_UNAVAILABLE");
    expect(captureExceptionMock).toHaveBeenCalledOnce();
    expectNoProviderCall();
  });
});
