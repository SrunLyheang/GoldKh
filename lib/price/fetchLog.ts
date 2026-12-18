import { PROVIDER_FAILURE_BACKOFF_MS } from "@/lib/constants/staleness";
import type {
  PriceFetchAttempt,
  PriceFetchKind,
} from "@/lib/db/queries/priceFetchAttempts";

// Shared by getPrice() (automatic update) and POST /api/price/refresh (manual):
// both log every provider request and both honour the failure backoff.

export interface FetchAttemptInput {
  kind: PriceFetchKind;
  source: string;
  ok: boolean;
  error?: string;
}

// True while the newest provider request failed less than
// PROVIDER_FAILURE_BACKOFF_MS ago. A failed read of the log is treated as
// "not backing off" — the log must never be the reason there's no price.
export async function isInFailureBackoff(
  getLatest: () => Promise<PriceFetchAttempt | undefined>,
  now: Date
): Promise<boolean> {
  try {
    const attempt = await getLatest();
    return (
      attempt !== undefined &&
      !attempt.ok &&
      now.getTime() - attempt.attemptedAt.getTime() < PROVIDER_FAILURE_BACKOFF_MS
    );
  } catch {
    return false;
  }
}

// Logging is best-effort: a failed write to the usage log must not turn a
// good price into an error page.
export async function logFetchAttempt(
  record: (attempt: FetchAttemptInput) => Promise<void>,
  attempt: FetchAttemptInput
): Promise<void> {
  try {
    await record(attempt);
  } catch {
    // swallowed on purpose — see above
  }
}
