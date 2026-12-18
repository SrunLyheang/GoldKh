import { z } from "zod";
import type { NormalizedPrice } from "./goldapi";

export const GOLD_API_COM_SOURCE = "gold-api.com";

// Free and keyless: no auth header, up to 6 requests/second, commercial use
// allowed (gold-api.com/terms, checked 2026-12-18). Data is "as is", with no
// accuracy guarantee, which is why goldapi.io stays behind it as a fallback.
const GOLD_API_COM_URL = "https://api.gold-api.com/price/XAU";

// A free service with no uptime promise. This runs during a page load (the
// first one after the daily boundary), so a hung request must not hold the
// page: give up and let the next provider, or the cache, answer.
const REQUEST_TIMEOUT_MS = 8_000;

// symbol and currency are pinned as well as price: the stored price is USD
// per troy ounce of gold, and a response for another asset or currency
// must fail here, not land in the cache as a plausible-looking number.
const responseSchema = z.object({
  symbol: z.literal("XAU"),
  currency: z.literal("USD"),
  price: z.number().positive(),
});

export async function fetchGoldApiComPrice(): Promise<NormalizedPrice> {
  const res = await fetch(GOLD_API_COM_URL, {
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`gold-api.com responded with status ${res.status}`);
  }

  const body: unknown = await res.json();
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("gold-api.com response failed validation");
  }

  return {
    pricePerTroyOz: parsed.data.price.toFixed(4),
    source: GOLD_API_COM_SOURCE,
  };
}
