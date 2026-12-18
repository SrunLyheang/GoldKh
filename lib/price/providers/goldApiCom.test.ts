import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGoldApiComPrice, GOLD_API_COM_SOURCE } from "./goldApiCom";

// The response shape the live API returned on 2026-12-18.
const liveShape = {
  currency: "USD",
  currencySymbol: "$",
  exchangeRate: 1.0,
  name: "Gold",
  price: 3645.76001,
  symbol: "XAU",
  updatedAt: "2026-12-18T16:19:39Z",
  updatedAtReadable: "a few seconds ago",
};

function respondWith(body: unknown, status = 200) {
  global.fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

describe("fetchGoldApiComPrice", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("returns a normalized price on a valid response", async () => {
    respondWith(liveShape);

    await expect(fetchGoldApiComPrice()).resolves.toEqual({
      pricePerTroyOz: "3645.7600",
      source: GOLD_API_COM_SOURCE,
    });
  });

  it("sends no API key", async () => {
    respondWith(liveShape);

    await fetchGoldApiComPrice();

    const init = vi.mocked(global.fetch).mock.calls[0][1];
    expect(init?.headers).toBeUndefined();
  });

  it("throws on a non-2xx HTTP status", async () => {
    respondWith({ error: "too many requests" }, 429);

    await expect(fetchGoldApiComPrice()).rejects.toThrow("status 429");
  });

  it("throws on a 200 response with an error body instead of a price", async () => {
    respondWith({ error: "something went wrong" });

    await expect(fetchGoldApiComPrice()).rejects.toThrow(
      "response failed validation"
    );
  });

  it("throws when the price field is not a positive number", async () => {
    respondWith({ ...liveShape, price: 0 });

    await expect(fetchGoldApiComPrice()).rejects.toThrow(
      "response failed validation"
    );
  });

  // The cache holds USD per troy ounce of gold. A silver price or a
  // non-USD quote would look plausible and corrupt every valuation.
  it("throws when the response is for another asset", async () => {
    respondWith({ ...liveShape, symbol: "XAG", price: 31.2 });

    await expect(fetchGoldApiComPrice()).rejects.toThrow(
      "response failed validation"
    );
  });

  it("throws when the response is in another currency", async () => {
    respondWith({ ...liveShape, currency: "EUR" });

    await expect(fetchGoldApiComPrice()).rejects.toThrow(
      "response failed validation"
    );
  });

  it("propagates a network failure or timeout", async () => {
    global.fetch = vi
      .fn()
      .mockRejectedValue(new DOMException("timed out", "TimeoutError"));

    await expect(fetchGoldApiComPrice()).rejects.toThrow("timed out");
  });
});
