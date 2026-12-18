import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  MANUAL_REFRESH_COOLDOWN_MS,
  MANUAL_REFRESH_GLOBAL_DAILY_LIMIT,
  MANUAL_REFRESH_USER_DAILY_LIMIT,
} from "@/lib/constants/staleness";
import type { ManualRefreshUsage } from "@/lib/price/manualRefresh";
import { phnomPenhDay } from "@/lib/price/schedule";

// Backs the manual-refresh limits — see CONTEXT.md "manual refresh limits"
// and lib/price/manualRefresh.ts for the rules in plain code.

interface RawUsageRow {
  lastRequestedAt: string | Date | null;
  userCountToday: number | string;
  globalCountToday: number | string;
}

// This device's last manual refresh, and today's counts (Phnom Penh day)
// for this device and for everyone. One round trip.
export async function getManualRefreshUsage(
  userId: string,
  now: Date = new Date()
): Promise<ManualRefreshUsage> {
  const dayStart = phnomPenhDay(now).start;
  const result = await db.execute(sql`
    SELECT
      (SELECT max(requested_at) FROM manual_price_refreshes
        WHERE user_id = ${userId}) AS "lastRequestedAt",
      (SELECT count(*) FROM manual_price_refreshes
        WHERE user_id = ${userId} AND requested_at >= ${dayStart}) AS "userCountToday",
      (SELECT count(*) FROM manual_price_refreshes
        WHERE requested_at >= ${dayStart}) AS "globalCountToday"
  `);
  const row = result.rows[0] as unknown as RawUsageRow;
  return {
    lastRequestedAt: row.lastRequestedAt
      ? new Date(row.lastRequestedAt)
      : undefined,
    userCountToday: Number(row.userCountToday),
    globalCountToday: Number(row.globalCountToday),
  };
}

// Records a manual refresh for `userId` only if every limit still allows it:
// no refresh by this device in the last MANUAL_REFRESH_COOLDOWN_MS, under
// the device's and everyone's daily caps. One conditional insert, so the
// database decides (CONTEXT.md invariant 9). The route calls it while
// holding the price-fetch lock, which serializes claims; without the lock,
// two concurrent claims could each see the other's row missing.
// True when the refresh was recorded and may go ahead.
export async function claimManualRefresh(
  userId: string,
  now: Date = new Date()
): Promise<boolean> {
  const dayStart = phnomPenhDay(now).start;
  const cooldownStart = new Date(now.getTime() - MANUAL_REFRESH_COOLDOWN_MS);
  const result = await db.execute(sql`
    INSERT INTO manual_price_refreshes (user_id, requested_at)
    SELECT ${userId}, ${now}
    WHERE NOT EXISTS (
        SELECT 1 FROM manual_price_refreshes
        WHERE user_id = ${userId} AND requested_at > ${cooldownStart}
      )
      AND (
        SELECT count(*) FROM manual_price_refreshes
        WHERE user_id = ${userId} AND requested_at >= ${dayStart}
      ) < ${MANUAL_REFRESH_USER_DAILY_LIMIT}
      AND (
        SELECT count(*) FROM manual_price_refreshes
        WHERE requested_at >= ${dayStart}
      ) < ${MANUAL_REFRESH_GLOBAL_DAILY_LIMIT}
    RETURNING id
  `);
  return result.rows.length > 0;
}
