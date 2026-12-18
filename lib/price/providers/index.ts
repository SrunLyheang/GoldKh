import type { PriceFetchKind } from "@/lib/db/queries/priceFetchAttempts";
import { logFetchAttempt, type FetchAttemptInput } from "../fetchLog";
import { GOLDAPI_SOURCE, fetchGoldapiPrice, type NormalizedPrice } from "./goldapi";
import { GOLD_API_COM_SOURCE, fetchGoldApiComPrice } from "./goldApiCom";

export type { NormalizedPrice };

export interface PriceProvider {
  source: string;
  fetch: () => Promise<NormalizedPrice>;
}

// Tried in order; the first to answer wins. gold-api.com is free and keyless,
// so it takes every normal request. goldapi.io (100 requests/month, needs
// GOLDAPI_IO_API_KEY) is only reached when gold-api.com fails. Without the
// key it fails too, and that is logged like any other failed request.
export const PRICE_PROVIDERS: PriceProvider[] = [
  { source: GOLD_API_COM_SOURCE, fetch: fetchGoldApiComPrice },
  { source: GOLDAPI_SOURCE, fetch: fetchGoldapiPrice },
];

// Walks the providers in order for a manual refresh, logging every request
// (success or failure) to the usage log. Throws only when all of them fail,
// with each provider's error in the message so Sentry shows the whole chain.
//
// getPrice() keeps its own loop because it also writes the snapshot inside it.
export async function fetchFromProviders(
  providers: PriceProvider[],
  kind: PriceFetchKind,
  record: (attempt: FetchAttemptInput) => Promise<void>
): Promise<NormalizedPrice> {
  const errors: string[] = [];
  for (const provider of providers) {
    try {
      const price = await provider.fetch();
      await logFetchAttempt(record, { kind, source: provider.source, ok: true });
      return price;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(message);
      await logFetchAttempt(record, {
        kind,
        source: provider.source,
        ok: false,
        error: message,
      });
    }
  }
  throw new Error(`All price providers failed: ${errors.join("; ")}`);
}
