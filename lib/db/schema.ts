import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// Prices are stored in one canonical unit — USD per troy ounce — per
// CONTEXT.md invariant 2. Unit and currency conversion happens at
// display time, in lib/calc.
export const priceSnapshots = pgTable("price_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  pricePerTroyOz: numeric("price_per_troy_oz", {
    precision: 12,
    scale: 4,
  }).notNull(),
  source: text("source").notNull(),
  // True only for a row inserted by the user-triggered manual refresh
  // route, never by getPrice()'s own stale-price update.
  isManual: boolean("is_manual").notNull().default(false),
  capturedAt: timestamp("captured_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const priceFetchKindEnum = pgEnum("price_fetch_kind", [
  "daily",
  "manual",
]);

// One row per request made to a price provider — successful or not. This
// is the usage log: `source` shows which provider answered, and the
// goldapi.io rows are what counts against its 100/month fallback quota.
// price_snapshots only records successes, so failed calls (which still
// count against a quota) would otherwise be invisible. Also backs the
// failure backoff — see
// PROVIDER_FAILURE_BACKOFF_MS in lib/constants/staleness.ts.
export const priceFetchAttempts = pgTable("price_fetch_attempts", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: priceFetchKindEnum("kind").notNull(),
  source: text("source").notNull(),
  ok: boolean("ok").notNull(),
  // The provider's error message on failure (status code, validation
  // failure). Never contains the API key.
  error: text("error"),
  attemptedAt: timestamp("attempted_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// One row per manual refresh that reached the price providers (POST
// /api/price/refresh) — a press answered by the cooldown, a daily cap or
// the 60-second reuse writes nothing. Backs the per-device cooldown and
// both daily caps; see CONTEXT.md "manual refresh limits". Inserted only by
// claimManualRefresh's conditional insert, so the database arbitrates the
// limits (CONTEXT.md invariant 9).
export const manualPriceRefreshes = pgTable(
  "manual_price_refreshes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("manual_price_refreshes_user_requested_idx").on(
      table.userId,
      table.requestedAt
    ),
    index("manual_price_refreshes_requested_idx").on(table.requestedAt),
  ]
);

// At most one row (id 'price'): which request is fetching a new price right
// now, and until when. Lets exactly one request across every server call
// the provider when the price goes stale; the rest serve the cached price.
// Taken and released with single atomic statements
// (lib/db/queries/priceFetchLock.ts).
export const priceFetchLock = pgTable("price_fetch_lock", {
  id: text("id").primaryKey(),
  holder: text("holder").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const transactionTypeEnum = pgEnum("transaction_type", [
  "buy",
  "sell",
]);

export const goldUnitEnum = pgEnum("gold_unit", ["chi", "damlung"]);

export const currencyEnum = pgEnum("currency", ["USD", "KHR"]);

// userId is always the anonymous device id from the httpOnly cookie
// proxy.ts sets — never accepted from the request body or query. See
// CONTEXT.md invariant 6.
export const transactions = pgTable("transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id").notNull(),
  type: transactionTypeEnum("type").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 4 }).notNull(),
  unit: goldUnitEnum("unit").notNull(),
  pricePerUnit: numeric("price_per_unit", {
    precision: 14,
    scale: 4,
  }).notNull(),
  currency: currencyEnum("currency").notNull().default("USD"),
  transactionDate: date("transaction_date").notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Fixed-window request counter backing rate limiting on the
// transaction-mutating routes — see CONTEXT.md "rate limiting". One row
// per (user, window); incremented via an atomic Postgres upsert
// (lib/db/queries/rateLimit.ts) so the database arbitrates concurrency
// (CONTEXT.md invariant 9), rather than a check-then-write in JS.
// windowStart is the app-clock window boundary,
// not a request timestamp — see RATE_LIMIT_WINDOW_MS.
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    userId: text("user_id").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.userId, table.windowStart] })]
);
