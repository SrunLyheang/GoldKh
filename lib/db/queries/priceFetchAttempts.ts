import { desc } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { priceFetchAttempts } from "@/lib/db/schema";

export type PriceFetchKind = "daily" | "manual";

export interface PriceFetchAttempt {
  ok: boolean;
  attemptedAt: Date;
}

// Newest provider request of any kind — the failure backoff reads this.
export async function getLatestFetchAttempt(): Promise<
  PriceFetchAttempt | undefined
> {
  const [row] = await db
    .select({
      ok: priceFetchAttempts.ok,
      attemptedAt: priceFetchAttempts.attemptedAt,
    })
    .from(priceFetchAttempts)
    .orderBy(desc(priceFetchAttempts.attemptedAt))
    .limit(1);
  return row;
}

export async function recordFetchAttempt(attempt: {
  kind: PriceFetchKind;
  source: string;
  ok: boolean;
  error?: string;
}): Promise<void> {
  await db.insert(priceFetchAttempts).values({
    kind: attempt.kind,
    source: attempt.source,
    ok: attempt.ok,
    error: attempt.error ?? null,
  });
}
