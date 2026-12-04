# Implementation Plan — Eulerpool multi-provider integration

Worktree (all paths relative to it): `/Users/arjun/Programming/Launch Financial/.worktrees/eulerpool-integration`
Branch: `eulerpool-integration`. Monorepo with npm workspaces (`backend`, `frontend`).

Design decisions (made here, grounded in the code read):
- **Thin-client style**: `backend/src/services/eulerpool.ts` mirrors `finnhub.ts`/`twelvedata.ts` — raw `fetch` + `AbortController` 8s timeout, `isConfigured()` gated on `config.eulerpoolApiKey`, every fetcher returns `null`/`[]` on 401/429/5xx/parse failure. No `eulerpool` npm dep.
- **Defensive field mapping**: Eulerpool JSON field names are unverified. Every field access goes through tolerant helpers (try several plausible names, `parseFloat` guards) and is tagged `// VERIFY: confirm Eulerpool field name`. Guessing wrong must NOT break the build or the other providers.
- **Provider chain**: a new `backend/src/services/providerChain.ts` runs an ordered list of async provider functions, returning the first non-null result, with an in-memory per-provider 429 cooldown (configurable window, no persistence, no quota counting). The three hardcoded selection sites (`marketData.fetchLiveQuote`, `quoteCache.refreshOne`, `symbols.searchSymbols`) and `historyCache` are rewired through it. Eulerpool unconfigured ⇒ its step returns `null` ⇒ it is transparently skipped, preserving today's behavior.
- **Stable response contracts**: new-capability endpoints return typed interfaces defined in a new `backend/src/services/fundamentals.ts` (profile/fundamentals/dividends/analysts), never raw provider JSON. A simple in-memory TTL cache (same shape as `historyCache`) protects quota.
- **No DB/schema change**: new capability data is not persisted. The existing `Quote`/`Candle`/`SymbolMetaInfo` contracts are untouched. (Note: task text says "SQLite"; the repo actually uses Postgres/Neon — irrelevant here since no schema changes.)

Baseline verified today (deps installed via `npm install` at worktree root, then `npx prisma generate --schema backend/prisma/schema.prisma`):
- `npm run build --workspace backend` → exit 0 (tsc clean).
- `npm run build --workspace frontend` → exit 0 (tsc --noEmit + vite build clean).
The install scripts are blocked by the sandbox, so Prisma client must be generated explicitly before the backend build (`npx prisma generate --schema backend/prisma/schema.prisma`).

---

- [ ] 1. Add Eulerpool config keys. Add `eulerpoolApiKey` (`EULERPOOL_API_KEY`), `eulerpoolBaseUrl` (`EULERPOOL_BASE_URL`, default `https://api.eulerpool.com/api/1`), `providerCooldownMs` (`PROVIDER_COOLDOWN_MS`, default `60000`), and `fundamentalsCacheMs` (`FUNDAMENTALS_CACHE_MS`, default `3600000`) to the exported `config` object.
      Files: backend/src/lib/config.ts; backend/.env.example (document each with a comment; note the real .env is user-managed — do NOT touch backend/.env).
      Verify: `npx prisma generate --schema backend/prisma/schema.prisma && npm run build --workspace backend` → exit 0.

- [ ] 2. Add `toEulerpoolSymbol(symbol)` to symbols.ts — identity for US tickers; for crypto (`isCryptoSymbol`) produce the crypto identifier form, tagged `// VERIFY: confirm Eulerpool crypto identifier form` (guess bare ticker, e.g. `BTC`). Export it. Do not change existing exports or `searchSymbols` yet.
      Files: backend/src/services/symbols.ts.
      Verify: `npm run build --workspace backend` → exit 0.

- [ ] 3. Create the Eulerpool thin client `backend/src/services/eulerpool.ts`. Export `isConfigured()`; `fetchQuote(symbol) => {current, previousClose} | null`; `fetchCryptoQuote(symbol) => {price, previousClose} | null`; `fetchDailySeries(symbol, days) => {t,price}[] | null`; `searchSymbols(query) => SymbolMetaInfo[]`; and `fetchProfile`, `fetchFundamentals`, `fetchDividends`, `fetchAnalystData` returning the typed shapes from item 5 (or `null`). One shared `getJson(path)` helper: builds `${config.eulerpoolBaseUrl}${path}`, sets `Authorization: Bearer <key>`, 8s AbortController timeout, returns `null` on 401/429/5xx/non-ok/parse error. Tolerant field-mapping helpers (`pickNum`, `pickStr` trying several keys) with `// VERIFY:` tags at every assumed field. Endpoints per task: `/equity/quotes/{id}`, `/crypto/quotes/{id}`, `/equity/candles/{id}`, `/equity/search`, `/equity/profile/{id}`, `/equity/incomestatement|balancesheet|cashflowstatement|metrics/{id}`, `/equity/dividends/{id}`, `/equity/estimates|price-target|analyst-grades/{id}`. Uses `toEulerpoolSymbol`.
      Files: backend/src/services/eulerpool.ts.
      Verify: `npm run build --workspace backend` → exit 0.

- [ ] 4. Create the provider-chain helper `backend/src/services/providerChain.ts`. Export `runChain<T>(providers: {name: string; run: () => Promise<T | null>}[]) => Promise<T | null>` that calls each in order, skips providers in cooldown, returns the first non-null. Export `markRateLimited(name)` / `isInCooldown(name)` backed by an in-memory `Map<string, number>` using `config.providerCooldownMs`. The Eulerpool client calls `markRateLimited("eulerpool")` on a 429 (likewise Finnhub/TwelveData can be marked). No persistence, no quota counting.
      Files: backend/src/services/providerChain.ts.
      Verify: `npm run build --workspace backend` → exit 0.

- [ ] 5. Create `backend/src/services/fundamentals.ts` defining the stable typed interfaces (`CompanyProfile`, `Fundamentals` with statements + metrics, `DividendHistory`, `AnalystData`) and functions `getProfile/getFundamentals/getDividends/getAnalysts(symbol)` that call the Eulerpool client (Eulerpool-only), map into the typed shapes, and cache each in an in-memory TTL map keyed by symbol using `config.fundamentalsCacheMs` (same freshness pattern as historyCache.ts). Return `null`/empty when Eulerpool unconfigured.
      Files: backend/src/services/fundamentals.ts.
      Verify: `npm run build --workspace backend` → exit 0.

- [ ] 6. Rewire provider selection through the chain, keeping existing behavior when Eulerpool is absent. In `marketData.fetchLiveQuote`: stock/ETF quote = Finnhub → TwelveData → Eulerpool; crypto = TwelveData → Eulerpool. In `quoteCache.refreshOne`: same orders (preserve the warm-cache request spacing in `refreshAll`). In `historyCache.getRealHistory`: TwelveData → Eulerpool (and relax the `isConfigured()` early-return so Eulerpool-only history still works). In `symbols.searchSymbols`: Finnhub → Eulerpool (merge/dedupe, keep the 25-cap and crypto-inject behavior). Each provider step returns `null` when its `isConfigured()` is false so it is skipped.
      Files: backend/src/services/marketData.ts, backend/src/services/quoteCache.ts, backend/src/services/historyCache.ts, backend/src/services/symbols.ts.
      Verify: `npm run build --workspace backend` → exit 0; confirm `Quote`/`Candle`/`SymbolMetaInfo` shapes unchanged (no signature edits to the exported types).

- [ ] 7. Add the four authed capability endpoints to the market router: `GET /profile/:symbol`, `GET /fundamentals/:symbol`, `GET /dividends/:symbol`, `GET /analysts/:symbol`, each `asyncHandler`, calling the item-5 functions and returning `{ profile|fundamentals|dividends|analysts: <typed> | null }` (null/empty gracefully when Eulerpool unconfigured — 200 with empty payload, not an error). Mounted already via `index.ts` (`/api/market`).
      Files: backend/src/routes/market.ts.
      Verify: `npm run build --workspace backend` → exit 0.

- [ ] 8. Add frontend types + client methods. In types.ts add `CompanyProfile`, `Fundamentals`, `DividendHistory`, `AnalystData` mirroring the backend interfaces. (The generic `api.get` already covers calls; no client.ts change needed unless adding typed convenience wrappers — if added, follow the `api` object pattern.)
      Files: frontend/src/api/types.ts (and frontend/src/api/client.ts only if wrappers are added).
      Verify: `npm run build --workspace frontend` → exit 0.

- [ ] 9. Surface the new data in AssetPage. Add a `seg` tab strip (Overview / Profile / Fundamentals / Dividends / Analysts) under the existing price card. Each new tab lazy-loads its endpoint via `api.get` with loading/empty/unavailable states (reuse `.card`, `.muted`, `.empty`/`.empty-state`, `formatMoney`/`formatPercent`). When the payload is null/empty show a tasteful "Not available" card, never an error. Match existing card/grid conventions; do not alter the Overview price/chart/TradeTicket behavior.
      Files: frontend/src/pages/AssetPage.tsx (optionally small presentational components under frontend/src/components/ following PriceChart.tsx style).
      Verify: `npm run build --workspace frontend` → exit 0.

- [ ] 10. Final integration verification. Run both builds green; spot-check that with only Finnhub/TwelveData configured the chain still serves quote/history/search/crypto (Eulerpool step skipped), and that every unverified Eulerpool field assumption carries a `// VERIFY:` comment (`grep -rn "VERIFY:" backend/src` lists them for the user to fix once a key exists). No live Eulerpool call is possible (no key).
      Files: none (verification only).
      Verify: `npx prisma generate --schema backend/prisma/schema.prisma && npm run build --workspace backend` → exit 0; `npm run build --workspace frontend` → exit 0.

---

## Digest

Build/test commands (proven today): at worktree root `npm install`, then `npx prisma generate --schema backend/prisma/schema.prisma`, then `npm run build --workspace backend` (tsc, exit 0) and `npm run build --workspace frontend` (tsc --noEmit + vite build, exit 0). No test framework is configured in either workspace (`backend` scripts: dev/build/start/prisma:*/seed/typecheck; `frontend`: dev/build/preview/typecheck) — verification is the type-checked build. No lint script exists.

### backend/src/lib/config.ts
- Change: the exported `config = { ... }` object literal. Add `eulerpoolApiKey`, `eulerpoolBaseUrl`, `providerCooldownMs`, `fundamentalsCacheMs` alongside the existing `finnhubApiKey`/`twelveDataApiKey`/`*RefreshMs` entries.
- Covered by: backend build (config imported throughout).

### backend/.env.example
- Change: add `EULERPOOL_API_KEY=""`, `EULERPOOL_BASE_URL="https://api.eulerpool.com/api/1"`, `PROVIDER_COOLDOWN_MS=60000`, `FUNDAMENTALS_CACHE_MS=3600000` under the "Market data providers" block with comments. Never touch backend/.env.
- Covered by: n/a (not compiled); visual check.

### backend/src/services/symbols.ts
- Change: add exported `toEulerpoolSymbol(symbol: string): string` beside `toFinnhubSymbol`/`toTwelveDataSymbol`; later (item 6) rewrite the body of `searchSymbols(query)` to run Finnhub then Eulerpool via the chain while keeping its `SymbolMetaInfo[]` return, 25-cap, dedupe, and crypto-inject. Existing exports (`normalizeSymbol`, `isCryptoSymbol`, `getSymbolMeta`, `upsertSymbolMeta`, `fallbackMeta`, types) unchanged.
- Covered by: backend build; `resolveMeta` in marketData.ts and `/search` route exercise it.

### backend/src/services/eulerpool.ts (new)
- Block: `isConfigured`, shared `getJson(path)`, tolerant `pickNum`/`pickStr`, and `fetchQuote`, `fetchCryptoQuote`, `fetchDailySeries`, `searchSymbols`, `fetchProfile`, `fetchFundamentals`, `fetchDividends`, `fetchAnalystData`. Signatures match the task; mirrors finnhub.ts `fetchQuote` and twelvedata.ts `getJson`/`fetchDailySeries` patterns. All `// VERIFY:`-tagged on assumed fields.
- Covered by: backend build; used by chain + fundamentals service.

### backend/src/services/providerChain.ts (new)
- Block: `runChain<T>`, `markRateLimited`, `isInCooldown`, in-memory cooldown `Map`. Uses `config.providerCooldownMs`.
- Covered by: backend build; used by marketData/quoteCache/historyCache/symbols.

### backend/src/services/fundamentals.ts (new)
- Block: interfaces `CompanyProfile`, `Fundamentals`, `DividendHistory`, `AnalystData`; functions `getProfile/getFundamentals/getDividends/getAnalysts`; in-memory TTL cache using `config.fundamentalsCacheMs` (freshness check copied from historyCache.ts `fresh()`).
- Covered by: backend build; consumed by the four new routes.

### backend/src/services/marketData.ts
- Block: `async function fetchLiveQuote(symbol)` (currently Finnhub→TwelveData for stocks, TwelveData for crypto). Rewire to `runChain` with Finnhub→TwelveData→Eulerpool (stock/ETF) and TwelveData→Eulerpool (crypto). Exported `Quote`/`Candle` interfaces and all public functions unchanged.
- Covered by: backend build; `/quote`, `/quotes`, `/popular` routes.

### backend/src/services/quoteCache.ts
- Block: `async function refreshOne(symbol)` — rewire to the same chain orders; leave `refreshAll` spacing/`warmSet` logic intact.
- Covered by: backend build; background warm loop (not unit-tested).

### backend/src/services/historyCache.ts
- Block: `getRealHistory(symbol, days)` and the top `isConfigured` import — chain TwelveData→Eulerpool; relax the early `if (!isConfigured()) return null` so Eulerpool-only still serves. `CachedSeries`/`sliceDays` unchanged.
- Covered by: backend build; `getHistory` in marketData.ts, `/history` route.

### backend/src/routes/market.ts
- Block: append four `marketRouter.get(...)` handlers (`/profile/:symbol`, `/fundamentals/:symbol`, `/dividends/:symbol`, `/analysts/:symbol`), each `asyncHandler`, `normalizeSymbol(req.params.symbol)`, calling the fundamentals service. Existing routes (`/search`, `/quotes`, `/popular`, `/quote/:symbol`, `/history/:symbol`) unchanged. Router already mounted at `/api/market` in index.ts.
- Covered by: backend build.

### frontend/src/api/types.ts
- Block: add `CompanyProfile`, `Fundamentals`, `DividendHistory`, `AnalystData` interfaces mirroring backend. Existing types unchanged.
- Covered by: frontend build.

### frontend/src/api/client.ts
- Block: unchanged unless typed wrappers are added; if so, extend the exported `api` object following its `get/post/...` pattern.
- Covered by: frontend build.

### frontend/src/pages/AssetPage.tsx
- Block: the returned JSX — add a `seg` tab strip and per-tab sections fetching the four endpoints with loading/empty/"Not available" states using existing `.card`/`.muted`/`.empty` classes and `format.ts` helpers. Overview (price card + `PriceChart` + range `seg` + `TradeTicket`) preserved. `useParams`/polling `useEffect` for the base quote preserved.
- Covered by: frontend build (tsc + vite).

### Known gaps / assumptions
- Eulerpool JSON field names and the crypto identifier form are unverified (no key). All such spots carry `// VERIFY:` and fail safe to `null`; the other providers cover the core four operations regardless. The user supplies `EULERPOOL_API_KEY` in backend/.env after the build.
- `/equity/search` exact query-param name is a guess — tagged `// VERIFY:`.
- Task text says SQLite; repo is Postgres/Neon. No schema change is needed, so this does not affect the work.
