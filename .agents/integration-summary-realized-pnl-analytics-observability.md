# Integration summary — realized-pnl-analytics-observability

**Merged HEAD:** `3552e69d4a0aa166895eb50c500f00e79560aa24`

Rebase of `realized-pnl-analytics-observability` onto `main` was a no-op (branch
already 3 commits ahead, no conflicts). The user's `main` checkout was
fast-forwarded cleanly to the branch head. `backend/.env` was never tracked or
committed (gitignored; only `.env.example` changed). No new code to re-verify —
each of the 3 merged commits recorded its own passing checks; the merge
introduced no new commit.

## Realized P&L (`backend/src/services/realizedPnl.ts`)
- Cost-basis methods: **average** and **fifo**. **Default = average** (any
  unknown `?method` value falls back to average).
- Computed purely from the Transaction ledger (BUY/SELL walked oldest-first per
  account+symbol; DEPOSIT/WITHDRAWAL skipped; no schema change). A SELL
  exceeding held lots matches only available qty and treats the orphan portion
  as cost basis 0 — never throws.
- **Worked example** — buy 10@$100, buy 10@$200, sell 15@$300 (proceeds =
  15×300 = $4,500):
  - **AVERAGE:** avg cost after both buys = (1000+2000)/20 = $150/sh. Cost basis
    = 15×150 = $2,250. Realized P&L = 4500 − 2250 = **+$2,250 (+100%)**.
  - **FIFO:** consume the 10-share lot @ $100 ($1,000) + 5 of the $200 lot
    ($1,000) = cost basis $2,000. Realized P&L = 4500 − 2000 = **+$2,500
    (+125%)**.
- Report shape: `{ method, totalRealizedPL, byYear{year:{realizedPL,proceeds,
  costBasis}}, bySymbol{symbol:{realizedPL,proceeds,costBasis,quantity}},
  events[] }`. `byYear` spans all events; `bySymbol`/`totalRealizedPL`/`events`
  honor the `?year` filter.

## CSV export (`toCsv`, RFC-4180 escaped)
- Header: `symbol,date,quantity,proceeds,costBasis,realizedPL,realizedPLPercent`
  — one row per realized (SELL) event. Served at
  `GET /api/reports/realized-pnl.csv` with `Content-Disposition: attachment;
  filename="realized-pnl-<year|all>.csv"`.

## Analytics (`backend/src/services/analytics.ts`)
- **Allocation:** `byAssetType` and `bySymbol`, each with `weight` (% of total
  market value) and `marketValue`. Quote-missing holdings fall back to blended
  avg cost.
- **Concentration:** `largestPositionPct`, `top5Pct`, `herfindahl` (0..1, sum of
  squared weight fractions), plus an `interpretation` string:
  - "Highly concentrated" — HHI ≥ 0.5 or largest ≥ 50%
  - "Moderately concentrated" — HHI ≥ 0.25 or largest ≥ 30%
  - "Well diversified" — otherwise
- **Performance (benchmark-vs-portfolio indexing):** portfolio equity curve and
  benchmark buy-and-hold, both indexed to 100 at the start of their overlapping
  date range; response includes `benchmarkSymbol`.
- **Eulerpool-dependent degradation:** dividend projection (trailing-12-month
  dividend/share × qty) is **omitted entirely** when Eulerpool resolves nothing;
  benchmark history unavailable ⇒ `benchmark: null` (portfolio curve still
  returned); missing quote ⇒ that holding's day-change contribution is skipped.
  No path throws on provider gaps. A single batched `getQuotes` call covers all
  holdings.

## Logger (`backend/src/lib/logger.ts`)
- **In-house, zero-dependency JSON logger** (not a dep like pino/winston). Emits
  one single-line JSON object per call to stdout (info/warn) / stderr (error),
  gated by `LOG_LEVEL` (error > warn > info).
- **Request log line** (`middleware/requestLogger.ts`) contains: `msg:"request"`,
  `method`, `path` (originalUrl), `status`, `durationMs`, `requestId` (from the
  incoming `x-request-id` header or a generated UUID, echoed back as the
  `x-request-id` response header).
- `seed.ts` and `validateEnv.ts` intentionally keep `console.*`.

## `GET /api/health` (`routes/health.ts`) — readiness probe
- **Healthy** (DB `SELECT 1` ok): **200**
  `{ status:"ok", service:"launch-financial-api", time, checks:{db:true,
  quoteEngine, orderEngine}, providers:{finnhub, twelvedata, eulerpool} }`.
- **Unhealthy** (DB unreachable): **503**
  `{ status:"error", ..., checks:{db:false,...}, providers,
  detail:"database unreachable" }` — raw DB error not leaked.

## New env vars (`backend/.env.example`)
- `ANALYTICS_BENCHMARK` — default benchmark symbol for the equity-curve
  comparison; default **"SPY"**.
- `LOG_LEVEL` — minimum JSON-logger level (`error|warn|info`); default
  **"info"**.
- `EULERPOOL_API_KEY` / `EULERPOOL_BASE_URL` also documented (base URL default
  `https://api.eulerpool.com/api/1`); blank key disables Eulerpool.

## New endpoints (`routes/reports.ts`, auth required)
- `GET /api/reports/realized-pnl?accountId=&year=&method=average|fifo` →
  RealizedPnlReport JSON.
- `GET /api/reports/realized-pnl.csv?...` → CSV download.
- `GET /api/reports/analytics?benchmark=&range=1W|1M|3M|1Y` → PortfolioAnalytics
  JSON.
- `GET /api/health` → readiness probe (above).

## New frontend views / nav
- New `AnalyticsPage` at route `/analytics`, added to `App.tsx` routing and to
  `Layout.tsx` nav ("Analytics", 🧭 icon, between Portfolio and Market).
- `PortfolioPage` extended (+168 lines) with realized-P&L UI (method toggle, CSV
  export). `api/types.ts` gained the analytics / realized-pnl types.

## Test coverage added
- `realizedPnl.test.ts` — average & FIFO paths, orphan sells, year filtering,
  CSV escaping.
- `analytics.test.ts` — allocation/concentration/HHI, benchmark-null and
  dividend-omitted degradation.
- `health.test.ts` — 200 vs 503 shapes.
- Branch commits recorded the full suite passing (e.g. 68 tests at the analytics
  commit).

## Out of scope (intentional)
- No wash-sale flagging, no short-term/long-term holding-period split, and no
  tax-lot schema change — realized P&L is derived entirely from the existing
  Transaction ledger.
- Eulerpool keys remain unset per the user's "table this / prompt me later"
  instruction, so dividend projections stay dormant until configured.
