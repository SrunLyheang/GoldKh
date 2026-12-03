# Improvement log

# Run 2026-12-03 - broad (autopilot)

## Setup

- Mode: `broad`, autopilot — every question below took the recommended
  answer and is marked `assumed`.
- Loops: 3 (assumed)
- Base branch: `main` @ `4c4fffe`. Work branch: `claude/awesome-franklin-00fryh`
  (the session's designated branch, freshly cut from `main`, used instead
  of a separate `improve/broad-*` branch). (assumed)
- Log: committed on the branch. (assumed)
- Main flows (assumed, from PRODUCT.md): (1) open dashboard → read price and
  position; (2) add / edit / delete a transaction; (3) CSV import / export;
  (4) Settings → recovery code / restore / delete data. Target user: a
  Cambodian gold holder checking in on a phone between shop visits.
- Dev server: not run — the only database is the real Neon one (`.env` not
  read). No smoke checks against it.
- Baseline: `npm run lint` clean; `npx tsc --noEmit` clean after
  `npx next typegen` (2 `LayoutProps` errors without it — generated types,
  not a real failure); `npm test` 67 files / 460 tests passing.

**Goal:** the highest-impact fixes across security, bugs, UX, tests and
quality. **Stop when** 3 loops are done or nothing medium-or-higher remains.

## Backlog

| # | Sev | Category | Where | Finding | Effort | Status |
|---|-----|----------|-------|---------|--------|--------|
| 1 | Medium | Security | `app/api/transactions/route.ts:17`, `app/api/transactions/[id]/route.ts:19,38` | `POST /api/transactions` and `PATCH`/`DELETE /api/transactions/[id]` skip `assertSameOrigin`, unlike every other mutating route. SameSite=Lax blocks most CSRF, but not same-site (sibling subdomain) origins; the guard is the documented defence. | S | done (Loop 1) |
| 2 | Medium | Bug | `components/dashboard/transaction-dialog.tsx:222-238` | `res.json()` sits inside the network try/catch: a non-JSON error page (e.g. a Vercel 504 on a Neon cold start) is reported as "No connection", and a 2xx with an unreadable body is rolled back and reported as failed even though the row was saved — inviting a duplicate re-entry. | S | done (Loop 2) |
| 3 | Medium | Tests | `lib/api/sameOrigin.ts` | The CSRF guard has no unit test of its own. | S | done (Loop 3) |
| 4 | Medium | Performance | `lib/db/schema.ts` / migrations | No index on `transactions.user_id` (every page load filters on it) or `price_snapshots.captured_at` (every load does `ORDER BY captured_at DESC LIMIT 1`). Both are sequential scans that grow with the tables. Schema change. | S | needs approval |
| 5 | Medium | Crash / UX | `app/dashboard/` | No `error.tsx`: a DB outage during `listTransactionsForUser` (or `getPrice` with an empty cache) shows Next's unstyled default error page. DESIGN.md says "never an error screen", so adding one is a design decision. | M | needs approval |
| 6 | Medium | Security / cost | `app/api/price/refresh/route.ts` | Per-device rate limit is bypassable by dropping the cookie (proxy mints a new id), and the global lease is per-instance memory. Concurrent requests from fresh cookies at the cooldown boundary can each hit goldapi.io (100/month quota). Proper fix needs a DB-arbitrated lease (schema change). | M | needs approval |
| 7 | Low | Ops | `lib/db/queries/rateLimit.ts` | `rate_limit_counters` is never pruned — one row per active device per 5-minute window, forever. | S | open |
| 8 | Low | Quality | `app/api/transactions/bulk/route.ts:32-50,84-102` | Both handlers re-implement the JSON parse + length cap instead of sharing `parseJsonBody`. | S | open |
| 9 | Low | Quality | `components/landing/gold-tray.tsx:172,349` | `fill="#000"` inside SVG filter masks — mask luminance, not a UI colour, so likely fine against DESIGN.md's no-hex rule; noted only. | – | open |

## Loop 1 - broad (security) - 2026-12-03

- Problem: `POST /api/transactions` (`app/api/transactions/route.ts:17`) and
  `PATCH`/`DELETE /api/transactions/[id]` (`app/api/transactions/[id]/route.ts`)
  never called `assertSameOrigin`, while every other mutating route did.
  Severity: Medium.
- Decisions: assumed: proceed as planned (autopilot).
- Fix: the three handlers now reject a mismatched `Origin` with 403
  `CROSS_ORIGIN` before parsing the body or touching the DB. Four tests added
  (cross-origin rejected on all three, same-origin POST still accepted).
- Why it matters / pattern to learn: with cookie-based identity the browser
  attaches the cookie to any request it makes, so the server must ask "did
  *my* page send this?". `SameSite=Lax` covers cross-*site* attackers, but a
  sibling subdomain counts as the same site; an `Origin` check closes that.
  A guard applied to "most" routes is a guard an attacker routes around —
  apply it to every state-changing route.
- Verified by: the 3 new rejection tests fail with the route changes stashed
  and pass with them; lint clean, `tsc` clean, 464/464 tests (baseline 460).

## Loop 2 - broad (bug) - 2026-12-03

- Problem: `components/dashboard/transaction-dialog.tsx:222-238` parsed the
  response body inside the same try/catch as `fetch`. A non-JSON error
  response (a platform 504 page during a Neon cold start) was reported as
  "No connection", and a 2xx whose body couldn't be read rolled back the
  optimistic row and reported failure although the row was saved — inviting
  a duplicate entry. Severity: Medium.
- Decisions: assumed: proceed as planned (autopilot); assumed: treat any
  2xx as saved (the success path never uses the body).
- Fix: only `fetch` sits in the network try/catch; the body is read after
  with `.catch(() => null)`, matching the other mutation sites
  (`dashboard-content.tsx`, `csv-dialog.tsx`). `"error" in body` became
  `body?.error`, which also stops a `TypeError` on a null body. Two tests.
- Why it matters / pattern to learn: "the request failed" and "the response
  was odd" are different facts — catch them separately. A network error
  means the server never saw the request, so retrying is safe; a 2xx means
  the write happened, so telling the user it failed causes the very
  duplicate the error message was meant to prevent.
- Verified by: both new tests failed before the fix and pass after; lint
  clean, `tsc` clean, 466/466 tests.

## Loop 3 - broad (tests) - 2026-12-03

- Problem: `lib/api/sameOrigin.ts` — the CSRF guard every mutating route
  depends on (and now all of them after Loop 1) — had no unit test; it was
  only exercised indirectly by one cross-origin case per route. Severity:
  Medium (untested security path).
- Decisions: assumed: proceed as planned (autopilot).
- Fix: `lib/api/sameOrigin.test.ts`, 7 cases: same origin passes, missing
  `Origin` passes (documented server-to-server allowance), and rejection of
  a cross-site origin (with the exact 403 body), a sibling subdomain, an
  http→https scheme mismatch, a different port, and the opaque `"null"`
  origin.
- Why it matters / pattern to learn: test a security check against the
  *near misses* — same host on another scheme, a subdomain, the literal
  `"null"` — not just an obviously evil domain. Those are exactly the cases
  a "simpler" rewrite (`endsWith(hostname)`, `if (!origin)`) would let
  through.
- Verified by: 7/7 pass; a hand-made weaker guard (hostname-suffix match)
  fails 3 of them, then the original was restored. Lint clean, `tsc` clean,
  473/473 tests.
