# Context — GoldKh

The domain language and the load-bearing rules of the codebase. Source
comments point here instead of restating a rule five times. Product framing
lives in `PRODUCT.md`; visual/UI rules live in `DESIGN.md`.

---

## Glossary

- **Ledger entry** — the calc layer's view of one transaction: `type`
  (buy/sell), `quantity`, `unit` (chi/damlung), `pricePerUnit`, `currency`
  (USD/KHR). No id, date, or notes. See `lib/calc/ledgerEntry.ts`.
- **Position** — a user's current standing, derived from their whole
  transaction list on every load: holdings, weighted-average cost, market
  value, and unrealized + realized gain/loss, valued against the current
  spot price. Never stored.
- **Holdings** — `totalTroyOz` held and `averageCostPerTroyOz`, replayed
  forward over the ledger. See `lib/calc/holdings.ts`.
- **Weighted-average cost, not FIFO** — a sell reduces quantity and leaves
  the average cost per unit unchanged; proceeds don't touch the basis of
  what remains. Worked example: hold 10 chi at $300 average cost, sell 3,
  still hold 7 chi at $300 average cost. There is no per-lot / FIFO cost
  basis anywhere.
- **Snapshot** — one row in `price_snapshots`: a spot price (USD per troy
  ounce) with a capture timestamp. Append-only, shared across all users,
  written on dashboard load — no cron.
- **The price layer** — `lib/price/`. The only part of the app that talks
  to an external price provider. API keys are read only on the server.

## Invariants

1. **Derived, never stored.** Holdings, average cost, and gain/loss are
   recomputed from the ledger on every load, never persisted.
2. **One canonical price unit.** Prices are stored as USD per troy ounce;
   every other unit or currency is a display-time conversion in `lib/calc`.
3. **No floating point for money or quantities.** Decimal arithmetic
   throughout; every money/quantity DB column is `numeric`.
4. **KHR is skipped, not converted.** USD-denominated aggregates exclude
   KHR rows entirely rather than converting them. `classifyEntry` names
   this rule; per-row valuation blanks every USD figure for a KHR row.
5. **Gain/loss is against spot, not a retail premium.** The UI carries a
   disclaimer that local shop prices won't match; the math does not adjust.
6. **Server-owned identity.** There are no accounts. `proxy.ts` gives each
   browser an anonymous device id (128 random bits, httpOnly cookie) and
   every query for a user's data is scoped to it (`lib/identity/`). The id
   is a bearer secret — Settings shows it as a recovery code for opening
   the same ledger on another device. A user id from the request body or
   query is never trusted.
7. **The price layer is the only outbound.** Nothing else calls a provider.
8. **Always a price.** On total provider failure `getPrice()` falls back to
   the last cached snapshot; it only throws when there is no cache at all.
9. **The database arbitrates concurrency.** Rate-limit counters and the
   conditional snapshot insert use atomic Postgres upserts, not
   check-then-write in JS.
10. **No hardcoded hex.** UI colors come from CSS tokens (see `DESIGN.md`).

## Replay ordering

`computeHoldings` and `computeRealized` walk a running weighted average
**forward in time**. The stored/displayed ledger is newest-first, so it
must be sorted oldest-first (`toChronological`) before replay, or a sell
draws down an empty position at zero cost basis. `totalTroyOz` survives an
unsorted list (add/subtract commute); `averageCostPerTroyOz` does not.

## Price freshness

The price comes from gold-api.com (free, keyless, up to 6 requests/second),
with goldapi.io (100 requests/month) as the fallback when it fails — see
`lib/price/providers/index.ts`. Constants are in `lib/constants/staleness.ts`.

- **Cache** — `price_snapshots` in Neon is the one cache, shared by every user
  and every server instance. Every page load reads it; nothing else caches
  the price (no Next.js fetch cache on top, so there is one answer to "how
  old is the price").
- **Freshness window** (`lib/price/schedule.ts`) — while the market is open a
  price is fresh for `STALE_AFTER_MS` (30 minutes). Not a timer: the first
  page load after that calls the provider; every other load reads the cache.
  At most ~48 automatic requests on a trading day, and only with visitors.
  While the market is shut, a price captured after the weekly close (taken as
  Friday 22:00 UTC, the later of the summer and winter close) stays fresh all
  weekend; one from before it is due once, to pick up the closing price.
- **isStale** — the newest snapshot is outside the freshness window. The
  dashboard shows the grey stale treatment; `getPrice()` tries the provider
  list again. Normally a stale price only shows when that fetch failed.
- **Fetch lock** — `price_fetch_lock` (one row, `PRICE_FETCH_LOCK_MS`, 30 s)
  lets one request at a time call the provider. A page load that finds the
  price stale but the lock taken serves the cached price instead of making a
  duplicate call, and the holder re-reads the cache after taking the lock in
  case the previous holder just stored a fresh price. If the lock can't be
  read at all, the fetch goes ahead: the lock only saves duplicate calls and
  must never stop the price updating.
- **Failure backoff** — every provider request, success or failure, is a row
  in `price_fetch_attempts` (the usage log; its `daily` kind means automatic).
  If the newest one failed less than `PROVIDER_FAILURE_BACKOFF_MS` (10
  minutes) ago, neither an automatic update nor a manual refresh calls the
  provider; the cache is served.

## Manual refresh limits

`POST /api/price/refresh` fetches a current price on demand. Rules, in the
order the route checks them (`lib/price/manualRefresh.ts` has them as pure
code):

- **Eligibility** — only a device with at least one logged transaction
  (403 `NO_TRANSACTIONS` otherwise; the dashboard hides the button), and only
  while the market is open (409 `MARKET_CLOSED`).
- **Reuse** — a snapshot under `MANUAL_REFRESH_REUSE_MS` (60 s) old, whoever
  fetched it, is returned as is: no provider call, not counted.
- **Per-device cooldown** — one refresh per `MANUAL_REFRESH_COOLDOWN_MS`
  (5 minutes), per device, not global (429 `COOLDOWN`).
- **Daily caps** — `MANUAL_REFRESH_USER_DAILY_LIMIT` (25) per device and
  `MANUAL_REFRESH_GLOBAL_DAILY_LIMIT` (100) for everyone together, per Phnom
  Penh calendar day; both reset at midnight Phnom Penh (429 `DAILY_LIMIT` /
  `GLOBAL_DAILY_LIMIT`, `Retry-After` until midnight). Automatic updates never
  count.
- **What counts** — a refresh that reaches the providers, even if they fail.
  It is recorded in `manual_price_refreshes` by one conditional insert
  (`claimManualRefresh`) taken while holding the fetch lock, so the database
  arbitrates the limits (invariant 9).
- The failure backoff and the fetch lock apply here too (429 `COOLDOWN`,
  short `Retry-After` while another request is fetching).

## Market hours

Spot gold (XAU/USD) trades Sunday 22:00 UTC through Friday 21:00 UTC.
`isMarketOpen()` uses fixed UTC boundaries and deliberately does not track
US daylight-saving — worst case it reads one hour conservative in northern
winter. The freshness window already avoids weekend requests (beyond one
fetch after the close); `isMarketOpen()` gates the manual refresh and switches
the UI to a "market closed" treatment.

## Manual refresh outcome

`requestPriceRefresh()` (`lib/price/requestPriceRefresh.ts`) owns the whole
client-side conversation with `POST /api/price/refresh` and returns one of
four outcomes by `kind`: `refreshed`, `cooldown` (429, carries the deadline
as a `Retry-After` header in seconds), `error` (route-level failure), and
`offline` (dropped connection). No React in the module — the caller owns
all UI state, timers, and copy.

## Rate limiting

Transaction-mutating routes (`POST /api/transactions`, `PATCH`/`DELETE
/api/transactions/[id]`, bulk) are hard-blocked (429) at 20 requests per
5-minute window, keyed on the device id (`user_id`). No sign-up gate means these are
exposed to strangers, not just the developer. CSV import is capped at 200
rows per file, enforced server-side and mirrored in the import dialog.
