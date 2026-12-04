# Implementation Plan — Realized P&L, Portfolio Analytics, Observability

Worktree: `/Users/arjun/Programming/Launch Financial/.worktrees/realized-pnl-analytics-observability` (branch `realized-pnl-analytics-observability`, base `main` @ db2bab7). All relative paths below are inside this worktree. Never stage `backend/.env`.

## Decisions (grounded in the code)

- **Cost-basis default = AVERAGE**, with FIFO also supported. Average matches the existing `Holding.avgCost` model (`backend/src/services/trading.ts` recomputes a weighted average on each BUY) so a realized-gain number stays consistent with what the Portfolio page already shows as unrealized. FIFO is offered via `?method=fifo` for tax literacy. The service exposes `method: "average" | "fifo"` and defaults to `average`.
- **No schema change.** Realized P&L is derived purely from the `Transaction` ledger. BUY/SELL rows carry `symbol`, `quantity`, `price`, and signed `amount` (confirmed in `backend/src/services/trading.ts` — both write these fields). A SELL is matched against prior BUY lots per account+symbol. `prisma/schema.prisma` is untouched; no migration is required.
- **Logger = in-house minimal JSON logger (no new dependency).** The backend has no logging dep today and the need is small (info/warn/error + one request-logging middleware). A ~40-line `backend/src/lib/logger.ts` emitting single-line JSON (`{level,time,msg,...fields}`) to stdout/stderr keeps the dependency manifest unchanged, keeps the sandbox `npm ci`/no-install-scripts path simple, and is trivially testable. Level gated by `LOG_LEVEL` (default `info`). Pino would add a dependency and transport config for no real gain at this size.
- **Readiness probe shape** (see Part 3 below) stays backward-compatible: it always includes a top-level `status` string.
- **N+1 fix in scope where touched.** Analytics batches all holding quotes through `getQuotes` (one concurrent batch, dedup'd) instead of per-holding `getQuote`. `getAccountSummary`/`getNetWorth` are NOT refactored (out of scope, and changing them risks the 49 green tests); the new analytics path simply avoids the pattern from the start.
- **Eulerpool dividend projection is optional and null-safe.** `fundamentals.getDividends` returns `null` when Eulerpool is unconfigured (confirmed in `backend/src/services/fundamentals.ts` via `isConfigured()`), so the analytics response omits the dividend section rather than failing.
- **Wash-sale flag: left out.** It balloons scope (needs loss-sale detection joined to within-30-day buys across lots) for an informational-only note. Noted here as a deliberate omission.

## Endpoints

New router `backend/src/routes/reports.ts`, mounted at `/api/reports` in `backend/src/index.ts` (keeps `accounts.ts` focused; mirrors existing router-per-domain structure). All routes `requireAuth`, authz-scoped by `req.userId`.

- `GET /api/reports/realized-pnl` — query `?accountId=&year=&method=average|fifo`. Returns `{ method, totalRealizedPL, byYear, bySymbol, events }`.
- `GET /api/reports/realized-pnl.csv` — query `?year=&accountId=&method=`. Returns `text/csv` of realized events.
- `GET /api/reports/analytics` — query `?benchmark=SPY&range=1M|3M|1Y|...`. Returns allocation, concentration, day change, equity-curve-vs-benchmark, and optional dividend projection.

## Part 1 — Realized P&L + tax-lot tracking

Service `backend/src/services/realizedPnl.ts`:
- `computeRealizedPnl(userId, { accountId?, year?, method })` loads the user's accounts (authz via `prisma.account.findMany({ where: { userId } })`, optionally filtered by `accountId`), then the BUY/SELL transactions for those accounts ordered by `createdAt asc`.
- Walk per `(accountId, symbol)`. AVERAGE: maintain running `qty` and `avgCost`; each BUY updates the weighted average (same formula as `trading.ts`); each SELL emits one event using the current average as cost basis, then reduces qty. FIFO: maintain a lot queue of `{qty, price}`; each SELL consumes lots oldest-first, possibly spanning multiple lots and partial lots, emitting one event whose cost basis is the sum of consumed lot costs.
- Each event: `{ accountId, symbol, date, quantity, proceeds, costBasis, realizedPL, realizedPLPercent, method }`. Use the existing money/epsilon conventions: `money(n)=Math.round(n*100)/100`, treat residual qty `<= 1e-9` as zero. Proceeds come from SELL `quantity * price` (the ledger `amount` is already proceeds for SELL, but recompute from qty*price for method-independence).
- Defensive edge cases: a SELL with no/insufficient prior BUY lots records cost basis only for the matched quantity and carries the unmatched quantity as `costBasis` contribution 0 (so realizedPL = proceeds for the orphan portion) — do not throw. Fractional shares supported throughout.
- Aggregations: `totalRealizedPL` (sum), `byYear` (map keyed by calendar year of `date`), `bySymbol` (per-symbol totals with proceeds/costBasis/realizedPL).
- CSV helper: produce header + one row per event (symbol, date, quantity, proceeds, costBasis, realizedPL, realizedPLPercent). Quote/escape string fields.

Files: `backend/src/services/realizedPnl.ts`, `backend/src/routes/reports.ts`, `backend/src/index.ts` (mount).
Verify: `npm test --workspace backend` — new `realizedPnl.test.ts` passes; `npm run typecheck`/`build --workspace backend` clean.

Frontend — Reports section on `PortfolioPage.tsx` (keeps nav clean; realized P&L belongs next to unrealized):
- Add types to `frontend/src/api/types.ts`: `RealizedEvent`, `RealizedPnlReport`.
- Fetch `/reports/realized-pnl` (user-wide default). Render a "Realized P/L" card beside the existing "Unrealized P/L" card so the distinction is explicit; a per-year breakdown; a per-symbol table (reuse the existing `table`/`card`/`gainClass` patterns); a "Download CSV" button that hits `/reports/realized-pnl.csv` with the selected year (anchor download with the auth token — fetch blob then object URL, since the API needs the `Authorization` header via `api` client).
- Loading and empty states (new users have no SELLs → show "No realized gains yet").

Files: `frontend/src/pages/PortfolioPage.tsx`, `frontend/src/api/types.ts`.
Verify: `npm run build --workspace frontend` succeeds (tsc + vite).

## Part 2 — Portfolio analytics

Service `backend/src/services/analytics.ts`:
- `computePortfolioAnalytics(userId, { benchmark, range })`.
- Load all holdings across the user's accounts; aggregate quantity per symbol across accounts. **Batch** quotes: `getQuotes(uniqueSymbols)` once (confirmed `getQuotes` dedups and omits unresolvable symbols). Resolve assetType per symbol via `getSymbolMeta` (fallback `fallbackMeta`); the quote also carries `type`.
- Allocation: market value per symbol = qty * price; group by `assetType` (STOCK/ETF/CRYPTO) and by symbol; weights as % of total invested value. Holdings whose quote didn't resolve fall back to `avgCost` (same degradation as `getAccountSummary`).
- Concentration: largest-position %, top-5 %, Herfindahl index (sum of squared weights, 0–1) with a plain-language interpretation string (e.g. "Concentrated — one position is >40% of your portfolio").
- Day change: sum of `quote.change * qty` across resolved holdings, plus a % vs prior total.
- Performance vs benchmark: reuse `getNetWorthHistory(userId, days)` for the portfolio curve; fetch `getHistory(benchmark, days)` for the benchmark. Normalize both to start=100 index over the overlapping range. Degrade gracefully: if benchmark history is empty (`getHistory` returns `[]`), return the portfolio curve with `benchmark: null`.
- Optional dividend projection: only when `fundamentals.getDividends(sym)` returns non-null for held symbols; sum trailing-12-month dividend per share * held qty. Omit the section entirely when Eulerpool is unconfigured (getter returns null).
- Never throw on provider gaps — wrap provider calls, default to empty/last-known.

Files: `backend/src/services/analytics.ts`, `backend/src/routes/reports.ts` (add route), `backend/src/index.ts` (already mounted).
Verify: `npm test --workspace backend` — new `analytics.test.ts` passes.

Frontend — new Analytics page `frontend/src/pages/AnalyticsPage.tsx` with a nav entry:
- Add route `/analytics` in `frontend/src/App.tsx` and a nav link (label "Analytics", icon "🧭") in `frontend/src/components/Layout.tsx` `links`.
- Allocation donut/bar via Recharts (follow `NetWorthChart.tsx` import/style pattern and the CSS tokens `--gain`/`--loss`/`--accent`). Concentration callout card with the interpretation string. Equity-curve-vs-benchmark line chart (portfolio vs SPY, indexed to 100); hide the benchmark line when `benchmark` is null.
- Empty state for users with no holdings.
- Types in `frontend/src/api/types.ts`: `PortfolioAnalytics` and nested shapes.

Files: `frontend/src/pages/AnalyticsPage.tsx`, `frontend/src/App.tsx`, `frontend/src/components/Layout.tsx`, `frontend/src/api/types.ts`.
Verify: `npm run build --workspace frontend` succeeds.

## Part 3 — Observability

- `backend/src/lib/logger.ts`: `logger.info/warn/error(msg, fields?)` emitting single-line JSON with `level`, `time` (ISO), `msg`, and spread fields. Level filtered by `config.logLevel` (new `LOG_LEVEL`, default `info`). Add `logLevel` to `backend/src/lib/config.ts`.
- Replace backend `console.*` with `logger.*` in runtime code: `backend/src/index.ts`, `backend/src/services/quoteCache.ts`, `backend/src/services/orderEngine.ts`, `backend/src/services/email.ts`, `backend/src/services/coach.ts`. Leave `backend/src/seed.ts` (CLI script) and `backend/src/lib/validateEnv.ts` (runs before logger config is meaningful; keep as-is) on console — note this choice. `console.error(e)` in the central error handler → `logger.error`.
- Request-logging middleware `backend/src/middleware/requestLogger.ts`: assign/propagate a request id (`crypto.randomUUID()`, or incoming `x-request-id`), log one line on response `finish` with method, path, status, duration ms, request id. Mount early in `index.ts` (after `express.json()`, before routers). Keep it quiet: single structured line per request.
- Central error handler: 5xx path logs via `logger.error({ err, status })` and still returns the fixed `{ error: "Internal server error" }` (M1 preserved); 4xx behavior unchanged.
- Readiness probe — upgrade `GET /api/health` in `index.ts`:
  - Healthy (200): `{ status: "ok", service: "launch-financial-api", time, checks: { db: true, quoteEngine: boolean, orderEngine: boolean }, providers: { finnhub: boolean, twelvedata: boolean, eulerpool: boolean } }`.
  - Unhealthy (503): same shape with `status: "error"` and `checks.db: false` (plus a `detail` string) when the DB check fails.
  - DB check: `await prisma.$queryRaw\`SELECT 1\`` in a try/catch.
  - Engine state: export cheap status getters `isQuoteCacheRunning()` from `quoteCache.ts` and `isOrderEngineRunning()` from `orderEngine.ts` (return the module-local `started` flag). Provider booleans from each service's `isConfigured()`.
- `.env.example`: add `LOG_LEVEL="info"` and `ANALYTICS_BENCHMARK="SPY"` (default benchmark, read by config) with comments.

Files: `backend/src/lib/logger.ts`, `backend/src/middleware/requestLogger.ts`, `backend/src/lib/config.ts`, `backend/src/index.ts`, `backend/src/services/quoteCache.ts`, `backend/src/services/orderEngine.ts`, `backend/src/services/email.ts`, `backend/src/services/coach.ts`, `backend/.env.example`.
Verify: `npm test --workspace backend` (new `health`/`logger` tests pass); typecheck + build clean.

## Tests (Vitest, prisma + market-data mocked, deterministic)

Follow the `vi.mock("../lib/prisma")` / `vi.mock("./marketData")` / `vi.mock("./symbols")` pattern from `portfolio.test.ts` and `orders.test.ts` (`vi.hoisted` for hoisted mocks).

- `backend/src/services/realizedPnl.test.ts`: average-cost realized gain; FIFO across multiple lots; partial lot; SELL with no prior BUY (defensive); fractional shares; per-year and per-symbol aggregation; CSV row shape.
- `backend/src/services/analytics.test.ts`: allocation weights by assetType and symbol sum to 100%; concentration (largest %, top-5 %, Herfindahl) on a known set; batched `getQuotes` called once; graceful degrade when a quote is missing and when benchmark history is empty.
- `backend/src/routes/health.test.ts` (light): mock `prisma.$queryRaw` → 200 healthy; reject → 503 with `status: "error"`.
- Keep existing 49 (validateEnv 5, portfolio 5, trading 9, orders 30) green.

## Verification commands (run from worktree root)

1. `npx prisma generate --schema backend/prisma/schema.prisma`
2. `npm run typecheck --workspace backend` — no errors
3. `npm run build --workspace backend` — compiles
4. `npm run build --workspace frontend` — tsc + vite build succeed
5. `npm test --workspace backend` — 49 existing + new tests all pass

## Digest

- `backend/src/services/realizedPnl.ts` (new): `computeRealizedPnl(userId, opts)` + `toCsv(events)`. No existing block. Covered by `realizedPnl.test.ts`.
- `backend/src/services/analytics.ts` (new): `computePortfolioAnalytics(userId, opts)`. Batches `getQuotes` (marketData.ts:getQuotes dedups/omits), reuses `getNetWorthHistory` (portfolio.ts) + `getHistory` (marketData.ts) + `getDividends` (fundamentals.ts, null when unconfigured). Covered by `analytics.test.ts`.
- `backend/src/routes/reports.ts` (new): three `requireAuth` routes; `requireAuth`/`asyncHandler`/`AuthedRequest` imported from `middleware/authMiddleware` (same as `accounts.ts`). No existing block.
- `backend/src/index.ts`: add `import { reportsRouter }` + `app.use("/api/reports", reportsRouter)`; replace static `/api/health` handler (currently `res.json({ status:"ok", service, time })`) with the readiness probe; insert request-logger middleware after `app.use(express.json())`; swap `console.log`/`console.error` (lines ~117, 133, 140) for `logger.*`. Covered by `health.test.ts`.
- `backend/src/lib/logger.ts` (new): `logger.{info,warn,error}`. Covered by `logger.test.ts` (optional) / exercised by health test.
- `backend/src/middleware/requestLogger.ts` (new): express middleware logging on `res.on("finish")`.
- `backend/src/lib/config.ts`: add `logLevel: process.env.LOG_LEVEL || "info"` and `analyticsBenchmark: process.env.ANALYTICS_BENCHMARK || "SPY"` to the `config` object (no existing block changed).
- `backend/src/services/quoteCache.ts`: `console.log` at lines ~157/163 → `logger`; export `isQuoteCacheRunning()` returning the module `started` flag.
- `backend/src/services/orderEngine.ts`: `console.*` at lines ~81/98/134/175/188 → `logger`; export `isOrderEngineRunning()` returning `started`.
- `backend/src/services/email.ts`, `backend/src/services/coach.ts`: `console.*` → `logger.*` (no signature change).
- `backend/.env.example`: append `LOG_LEVEL` and `ANALYTICS_BENCHMARK` with comments.
- `frontend/src/api/types.ts`: add `RealizedEvent`, `RealizedPnlReport`, `PortfolioAnalytics` (+ nested). Append-only.
- `frontend/src/pages/PortfolioPage.tsx`: add Reports section (realized P/L card + per-year + per-symbol table + CSV download) below existing Holdings; reuse `formatMoney`/`formatPercent`/`gainClass`.
- `frontend/src/pages/AnalyticsPage.tsx` (new): allocation chart, concentration callout, equity-vs-benchmark chart, empty state.
- `frontend/src/App.tsx`: add `AnalyticsPage` import + `/analytics` protected route.
- `frontend/src/components/Layout.tsx`: add `{ to: "/analytics", label: "Analytics", icon: "🧭" }` to `links`.

Verified during exploration: build/test commands come from `.github/workflows/ci.yml` and workspace `package.json` scripts. Today's suite is 49 green (validateEnv 5, portfolio 5, trading 9, orders 30) per the task statement and matches the four `*.test.ts` files found. BUY/SELL ledger rows carry symbol/quantity/price (trading.ts). `getQuotes` batches and omits unresolvable symbols (marketData.ts). `prisma.$queryRaw` is available via `@prisma/client`. Engine `started` flags are module-local and need exported getters.
