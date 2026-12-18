import { desc, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { priceSnapshots } from "@/lib/db/schema";

// One `price_snapshots` row, trimmed to the four columns the price layer and
// dashboard read (the raw row also has `isManual`, returned only by
// listRecentPriceSnapshots).
export interface PriceSnapshot {
  id: string;
  pricePerTroyOz: string;
  source: string;
  capturedAt: Date;
}

// Input for recording a new snapshot. Declared locally (not imported from
// `lib/price/providers`) to keep the dependency direction price → db.
export interface NewPriceSnapshot {
  pricePerTroyOz: string;
  source: string;
}

// Newest snapshot of any kind. Lets the refresh route and dashboard check
// price age without getPrice(), which can trigger a provider fetch.
export async function getLatestSnapshot(): Promise<PriceSnapshot | undefined> {
  const [latest] = await db
    .select()
    .from(priceSnapshots)
    .orderBy(desc(priceSnapshots.capturedAt))
    .limit(1);
  return latest;
}

interface RawSnapshotRow {
  id: string;
  pricePerTroyOz: string;
  source: string;
  capturedAt: string;
}

// Atomic conditional insert (not an advisory lock). WHERE NOT EXISTS makes
// this a no-op (returns undefined) if a concurrent request already wrote a
// row at or after `since` — the freshness boundary getPrice() is filling
// (see freshSince in lib/price/schedule.ts).
export async function insertSnapshotIfNoneSince(
  price: NewPriceSnapshot,
  since: Date
): Promise<PriceSnapshot | undefined> {
  const result = await db.execute(sql`
    INSERT INTO price_snapshots (price_per_troy_oz, source)
    SELECT ${price.pricePerTroyOz}, ${price.source}
    WHERE NOT EXISTS (
      SELECT 1 FROM price_snapshots
      WHERE captured_at >= ${since}
    )
    RETURNING id, price_per_troy_oz AS "pricePerTroyOz", source, captured_at AS "capturedAt"
  `);
  const row = result.rows[0] as unknown as RawSnapshotRow | undefined;
  if (!row) {
    return undefined;
  }
  return { ...row, capturedAt: new Date(row.capturedAt) };
}

// Unconditional insert, only for the manual-refresh route (it runs its own
// cooldown check first, so no guard is needed). Kept separate from
// insertSnapshotIfNoneSince so that atomic statement stays intact.
export async function insertSnapshot(
  price: NewPriceSnapshot,
  opts?: { manual?: boolean }
): Promise<PriceSnapshot> {
  const [row] = await db
    .insert(priceSnapshots)
    .values({
      pricePerTroyOz: price.pricePerTroyOz,
      source: price.source,
      isManual: opts?.manual ?? false,
    })
    .returning();
  return row;
}

interface RawHistoryRow extends RawSnapshotRow {
  isManual: boolean;
}

// Price history for the charts, insights and per-transaction spot price,
// oldest-first. price_snapshots gains a row about every 30 minutes while
// people use the app, so the history is thinned in SQL: the newest row per
// hour for the last 7 days (enough detail for the 1W chart), then the
// newest row per Phnom Penh calendar day before that. `limit` caps the
// number of points (newest kept), not raw rows.
export async function listRecentPriceSnapshots(limit = 600) {
  const result = await db.execute(sql`
    SELECT id, price_per_troy_oz AS "pricePerTroyOz", source,
           is_manual AS "isManual", captured_at AS "capturedAt"
    FROM (
      SELECT DISTINCT ON (bucket) *
      FROM (
        SELECT *,
          CASE WHEN captured_at >= now() - interval '7 days'
            THEN date_trunc('hour', captured_at)
            ELSE date_trunc('day', captured_at, 'Asia/Phnom_Penh')
          END AS bucket
        FROM price_snapshots
      ) bucketed
      ORDER BY bucket, captured_at DESC
    ) thinned
    ORDER BY captured_at DESC
    LIMIT ${limit}
  `);
  const rows = result.rows as unknown as RawHistoryRow[];
  return rows
    .map((row) => ({ ...row, capturedAt: new Date(row.capturedAt) }))
    .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
}

// Newest snapshot captured at or before `at` — the landing page's "since
// yesterday" and worked-example prices. Undefined when the table has no
// row that old.
export async function getSnapshotAtOrBefore(
  at: Date
): Promise<PriceSnapshot | undefined> {
  const [row] = await db
    .select()
    .from(priceSnapshots)
    .where(lte(priceSnapshots.capturedAt, at))
    .orderBy(desc(priceSnapshots.capturedAt))
    .limit(1);
  return row;
}
