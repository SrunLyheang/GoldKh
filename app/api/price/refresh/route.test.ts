import { beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("@/lib/price/marketHours", () => ({
  isMarketOpen: isMarketOpenMock,
}));

// priceFreshness is a pure function of the snapshot's capturedAt — not
// mocked. Tests drive the cooldown branch by choosing capturedAt.
import { POST } from "./route";

function post(init?: RequestInit) {
  return POST(
    new Request("http://localhost/api/price/refresh", {
      method: "POST",
      ...init,
    }),
  );
}

function expectNoProviderCall() {
  expect(fetchGoldApiComPriceMock).not.toHaveBeenCalled();
  expect(fetchGoldapiPriceMock).not.toHaveBeenCalled();
}

describe("POST /api/price/refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isMarketOpenMock.mockReturnValue(true);
    isRateLimitedMock.mockResolvedValue(false);
    deviceIdMock.mockResolvedValue("dev_123");
    userHasTransactionsMock.mockResolvedValue(true);
    getLatestFetchAttemptMock.mockResolvedValue(undefined);
    recordFetchAttemptMock.mockResolvedValue(undefined);
  });

  it("returns 403 NO_TRANSACTIONS for a device that has logged no transactions", async () => {
    userHasTransactionsMock.mockResolvedValue(false);

    const res = await post();
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("NO_TRANSACTIONS");
    expect(userHasTransactionsMock).toHaveBeenCalledWith("dev_123");
    expectNoProviderCall();
  });

  it("returns 429 without calling the provider while backing off from a failed request", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
    getLatestFetchAttemptMock.mockResolvedValue({
      ok: false,
      attemptedAt: new Date(Date.now() - 10 * 60 * 1000),
    });

    const res = await post();
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error.code).toBe("COOLDOWN");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expectNoProviderCall();
  });

  it("holds the cooldown for an hour after the newest snapshot", async () => {
    getLatestSnapshotMock.mockResolvedValue({
      capturedAt: new Date(Date.now() - 59 * 60 * 1000),
    });

    const res = await post();

    expect(res.status).toBe(429);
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

  it("returns 429 RATE_LIMITED when the per-user window is exceeded", async () => {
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

  it("allows a same-origin request", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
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

    const res = await post({ headers: { origin: "http://localhost" } });

    expect(res.status).toBe(200);
  });

  it("returns 429 with a Retry-After header when the newest snapshot is still within the cooldown", async () => {
    getLatestSnapshotMock.mockResolvedValue({ capturedAt: new Date() });

    const res = await post();
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error.code).toBe("COOLDOWN");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expectNoProviderCall();
  });

  it("serializes overlapping refreshes across different users so only one provider request proceeds", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
    fetchGoldApiComPriceMock.mockImplementation(
      async () =>
        await new Promise((resolve) =>
          setTimeout(() => {
            resolve({
              pricePerTroyOz: "2500.0000",
              source: "gold-api.com",
            });
          }, 25),
        ),
    );
    insertSnapshotMock.mockResolvedValue({
      id: "snap_1",
      pricePerTroyOz: "2500.0000",
      source: "gold-api.com",
      capturedAt: new Date(),
    });

    deviceIdMock.mockResolvedValueOnce("dev_001");
    deviceIdMock.mockResolvedValueOnce("dev_002");

    const [first, second] = await Promise.all([
      post({ headers: { origin: "http://localhost" } }),
      post({ headers: { origin: "http://localhost" } }),
    ]);

    expect(fetchGoldApiComPriceMock).toHaveBeenCalledTimes(1);
    expect(insertSnapshotMock).toHaveBeenCalledTimes(1);
    expect([first.status, second.status]).toContain(200);
    expect([first.status, second.status]).toContain(429);
  });

  it("fetches, inserts a manual snapshot, and returns it with cooldownEndsAt when the cooldown has passed", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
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

    const res = await post();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(insertSnapshotMock).toHaveBeenCalledWith(
      { pricePerTroyOz: "2500.0000", source: "gold-api.com" },
      { manual: true },
    );
    expect(body.data.id).toBe("snap_1");
    expect(typeof body.data.cooldownEndsAt).toBe("number");
    expect(recordFetchAttemptMock).toHaveBeenCalledWith({
      kind: "manual",
      source: "gold-api.com",
      ok: true,
    });
    // The paid fallback is never touched when the free provider answers.
    expect(fetchGoldapiPriceMock).not.toHaveBeenCalled();
  });

  it("falls back to goldapi.io when gold-api.com fails, logging both requests", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
    fetchGoldApiComPriceMock.mockRejectedValue(
      new Error("gold-api.com responded with status 503"),
    );
    fetchGoldapiPriceMock.mockResolvedValue({
      pricePerTroyOz: "2501.0000",
      source: "goldapi.io",
    });
    insertSnapshotMock.mockResolvedValue({
      id: "snap_2",
      pricePerTroyOz: "2501.0000",
      source: "goldapi.io",
      capturedAt: new Date(),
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

  it("returns 502 and reports to Sentry when every provider throws", async () => {
    getLatestSnapshotMock.mockResolvedValue(undefined);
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
    expect(recordFetchAttemptMock).toHaveBeenCalledWith({
      kind: "manual",
      source: "gold-api.com",
      ok: false,
      error: "network error",
    });
    expect(recordFetchAttemptMock).toHaveBeenCalledWith({
      kind: "manual",
      source: "goldapi.io",
      ok: false,
      error: "GOLDAPI_IO_API_KEY is not set",
    });
  });
});
