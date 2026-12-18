import { getDeviceId } from "@/lib/identity/server";
import { priceFromTroyOz } from "@/lib/calc/units";
import { buildDamlungPriceSeries } from "@/lib/calc/priceHistory";
import { listTransactionsForUser } from "@/lib/db/queries/transactions";
import { listRecentPriceSnapshots } from "@/lib/db/queries/priceSnapshots";
import { getManualRefreshUsage } from "@/lib/db/queries/manualPriceRefreshes";
import { MANUAL_REFRESH_USER_DAILY_LIMIT } from "@/lib/constants/staleness";
import { t } from "@/lib/i18n/dictionary";
import { getPrice } from "@/lib/price/getPrice";
import { priceFreshness } from "@/lib/price/freshness";
import {
  manualRefreshGate,
  type ManualRefreshGate,
} from "@/lib/price/manualRefresh";
import { isMarketOpen } from "@/lib/price/marketHours";
import { DashboardContent } from "@/components/dashboard/dashboard-content";

// This device's manual-refresh state for the button: locked until when, and
// what to say on click. A failed read leaves the button unlocked; the route
// enforces the limits itself either way.
async function loadRefreshGate(userId: string): Promise<ManualRefreshGate> {
  try {
    return manualRefreshGate(await getManualRefreshUsage(userId));
  } catch {
    return { kind: "allowed" };
  }
}

function refreshLockMessage(gate: ManualRefreshGate): string | null {
  switch (gate.kind) {
    case "userDailyLimit":
      return t.refresh.userDailyLimit(MANUAL_REFRESH_USER_DAILY_LIMIT);
    case "globalDailyLimit":
      return t.refresh.globalDailyLimit;
    default:
      // The plain cooldown uses the button's own "please wait N minutes".
      return null;
  }
}

export default async function DashboardPage() {
  // proxy.ts sets the device id before this renders, so userId is
  // non-null here in practice.
  const userId = await getDeviceId();
  if (!userId) return null;

  // getPrice() can append a new row to price_snapshots as a side effect when
  // the price is stale. listRecentPriceSnapshots() must run *after* it
  // resolves, or the chart is built from a snapshot list that's missing the
  // row getPrice() just wrote — the hero price updates but the graph doesn't
  // until the next refresh. Transactions have no such dependency.
  const [price, transactions, refreshGate] = await Promise.all([
    getPrice(),
    listTransactionsForUser(userId),
    loadRefreshGate(userId),
  ]);
  const recentSnapshots = await listRecentPriceSnapshots();

  // Stale treatment: normally only when getPrice()'s fetch just failed.
  const { isStale } = priceFreshness(price);
  // The refresh button's lock is this device's own: its 5-minute cooldown
  // or a daily cap — see lib/price/manualRefresh.ts.
  const refreshCooldownEndsAt =
    refreshGate.kind === "allowed" ? null : refreshGate.endsAt;
  const chartPoints = buildDamlungPriceSeries(recentSnapshots);
  // Weekends: the price holds Friday's close (getPrice() fetched it once
  // after the market shut). The UI switches to a "market closed" treatment.
  const marketOpen = isMarketOpen();

  return (
    <DashboardContent
      transactions={transactions}
      pricePerTroyOz={price.pricePerTroyOz}
      pricePerChi={priceFromTroyOz(price.pricePerTroyOz, "chi")}
      pricePerDamlung={priceFromTroyOz(price.pricePerTroyOz, "damlung")}
      capturedAt={price.capturedAt}
      isStale={isStale}
      chartPoints={chartPoints}
      refreshCooldownEndsAt={refreshCooldownEndsAt}
      refreshLockMessage={refreshLockMessage(refreshGate)}
      marketOpen={marketOpen}
    />
  );
}
