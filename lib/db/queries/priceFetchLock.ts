import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

// The single price-fetch lock row — see priceFetchLock in lib/db/schema.ts.
// Both statements are single and atomic, so the database decides who holds
// the lock across every server instance (CONTEXT.md invariant 9). An
// in-memory lock would only cover one Vercel instance.
const LOCK_ID = "price";

// Takes the lock for `holder` if nobody holds it or the holder's time ran
// out. True when this call got it. Time comes from the database's clock
// (now()), so instances with drifting clocks still agree.
export async function tryAcquirePriceFetchLock(
  holder: string,
  ttlMs: number
): Promise<boolean> {
  const result = await db.execute(sql`
    INSERT INTO price_fetch_lock (id, holder, expires_at)
    VALUES (${LOCK_ID}, ${holder}, now() + ${ttlMs} * interval '1 millisecond')
    ON CONFLICT (id) DO UPDATE
      SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
      WHERE price_fetch_lock.expires_at <= now()
    RETURNING holder
  `);
  return result.rows.length > 0;
}

// Releases the lock only if `holder` still holds it, so a request whose
// time ran out can't free a lock someone else has since taken.
export async function releasePriceFetchLock(holder: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM price_fetch_lock WHERE id = ${LOCK_ID} AND holder = ${holder}
  `);
}
