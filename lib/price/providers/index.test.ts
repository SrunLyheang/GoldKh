import { describe, expect, it, vi } from "vitest";
import { GOLDAPI_SOURCE } from "./goldapi";
import { GOLD_API_COM_SOURCE } from "./goldApiCom";
import { PRICE_PROVIDERS, fetchFromProviders, type PriceProvider } from ".";

const price = (source: string) => ({ pricePerTroyOz: "2500.0000", source });

function provider(
  source: string,
  impl: () => Promise<ReturnType<typeof price>>
): PriceProvider {
  return { source, fetch: vi.fn(impl) };
}

describe("PRICE_PROVIDERS", () => {
  it("tries the keyless gold-api.com first and goldapi.io only as fallback", () => {
    expect(PRICE_PROVIDERS.map((p) => p.source)).toEqual([
      GOLD_API_COM_SOURCE,
      GOLDAPI_SOURCE,
    ]);
  });
});

describe("fetchFromProviders", () => {
  it("returns the first provider's price and never calls the next", async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const first = provider("a", async () => price("a"));
    const second = provider("b", async () => price("b"));

    await expect(
      fetchFromProviders([first, second], "manual", record)
    ).resolves.toEqual(price("a"));
    expect(second.fetch).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({ kind: "manual", source: "a", ok: true });
  });

  it("falls through a failing provider and logs both requests in order", async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const first = provider("a", async () => {
      throw new Error("a is down");
    });
    const second = provider("b", async () => price("b"));

    await expect(
      fetchFromProviders([first, second], "daily", record)
    ).resolves.toEqual(price("b"));
    expect(record.mock.calls.map(([attempt]) => attempt)).toEqual([
      { kind: "daily", source: "a", ok: false, error: "a is down" },
      { kind: "daily", source: "b", ok: true },
    ]);
  });

  it("throws with every provider's error when all of them fail", async () => {
    const record = vi.fn().mockResolvedValue(undefined);
    const first = provider("a", async () => {
      throw new Error("a is down");
    });
    const second = provider("b", async () => {
      throw new Error("b has no key");
    });

    await expect(
      fetchFromProviders([first, second], "manual", record)
    ).rejects.toThrow("All price providers failed: a is down; b has no key");
    expect(record).toHaveBeenCalledTimes(2);
  });

  // The usage log is best-effort: a failed write must not turn a good
  // price into an error.
  it("still returns the price when writing the usage log fails", async () => {
    const record = vi.fn().mockRejectedValue(new Error("db down"));
    const only = provider("a", async () => price("a"));

    await expect(
      fetchFromProviders([only], "manual", record)
    ).resolves.toEqual(price("a"));
  });
});
