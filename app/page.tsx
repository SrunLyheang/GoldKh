import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { Landing } from "@/components/landing/landing";
import { loadLandingQuote } from "@/lib/landing/loadQuote";

// "/" — the landing page: today's real spot price, set out like a gold
// shop's price board over its velvet tray. The page renders per request,
// but its price data is cached for 30 minutes (the price's own freshness
// window, lib/price/schedule.ts). This is the public, crawlable page: if
// every visit read the database, any bot or uptime checker hitting it more
// often than every 5 minutes would keep Neon's compute from ever scaling to
// zero, which is what used up the Free plan in Dec 2026.
export const dynamic = "force-dynamic";

const LANDING_QUOTE_REVALIDATE_SECONDS = 30 * 60;

// Thrown errors are never cached, so a "no price at all" result (empty
// cache, every provider down) is turned into one: the next visit tries
// again instead of showing "no price" for 30 minutes.
const getCachedLandingQuote = unstable_cache(
  async () => {
    const quote = await loadLandingQuote();
    if (!quote) throw new Error("No price available");
    return quote;
  },
  ["landing-quote"],
  { revalidate: LANDING_QUOTE_REVALIDATE_SECONDS }
);

export const metadata: Metadata = {
  title: "GoldKh — Track your gold in real time",
  description:
    "Today's gold price per damlung, chi and gram, and a free ledger for the gold you bought at the shop. See what it's worth and whether you're up or down. No sign-up. Not an exchange.",
};

export default async function Home() {
  const quote = await getCachedLandingQuote().catch(() => null);
  return <Landing quote={quote} year={new Date().getFullYear()} />;
}
