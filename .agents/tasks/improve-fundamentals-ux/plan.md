# Implementation Plan — Surface fundamentals inline + UX/a11y fixes

Frontend-only. No Prisma schema changes, no backend API contract changes, no new backend endpoint
(the row-level strategy below is designed to need none). Baseline verified green in the worktree:
`npm run build --workspace frontend` exit 0, `npm run build --workspace backend` exit 0,
`cd backend && npm run typecheck` exit 0, `npm test --workspace backend` → 70 passing. Run
`npx prisma generate --schema backend/prisma/schema.prisma` once before any backend build (install
scripts are skipped in this sandbox).

## Design decisions (made here, not left to the implementer)

- **Client fetch layer.** `client.ts` exposes a generic `api.get/post/...` wrapper, not per-capability
  methods. Reuse it. Add a tiny module-level cache so a symbol's fundamentals are fetched at most once
  per session and in-flight requests are deduped. This is the sole mechanism that prevents an N+1 burst.
- **Row-level N+1.** There is no batch fundamentals endpoint and the brief prefers a frontend-only
  solution. Rows (Portfolio/Watchlist/Market) therefore do **not** auto-fetch fundamentals. Each row
  gets an expandable disclosure that fetches that one symbol on demand, through the shared cache, with
  no polling. Expanding N rows costs at most N one-symbol calls total (deduped, cached), never a burst,
  and nothing fetches until the user asks. AssetPage already loads a single symbol, so its inline
  overview fetches eagerly (one call, cached). This satisfies "only fetch for visible rows / cache per
  symbol / gate behind a disclosure" without a backend change.
- **Analyst target vs price.** Compute `(target - price) / price * 100` and render as an upside/downside
  badge reusing the existing `gain`/`loss`/`flat` classes, shown only when both `analysts.priceTarget.target`
  and the live price are present.
- **Graceful degradation.** Every fundamentals surface renders nothing (or a subtle disclosure that, when
  opened with Eulerpool unconfigured, shows the existing "not available" copy) when data is null. No error
  box, no layout shift. Fundamentals fetch failures stay silent (treated as "unavailable"); only the
  user-facing market/portfolio data loads (U5 list below) get error affordances.
- **U5 scope.** Add error affordances only to swallowed loads of *primary user-facing data* that render a
  blank/zero on failure: DashboardPage (net-worth + history), AssetPage (quote + history), WatchlistPage,
  MarketPage (default watchlist+popular load), ActivityPage. Leave LearnPage/ReviewPage/CoachPage/OrdersPage
  as-is (they already have error/empty handling or are not blank-on-failure), and leave the fundamentals
  silent-catches as-is (null = unavailable is correct).
- **No styles.css rewrite.** Append new rules using existing tokens/classes only.

## Items

- [ ] 1. Add a shared fundamentals cache + hook and a reusable error affordance component.
      Create `fundamentalsCache.ts` with a module-level `Map<symbol, Promise/value>` that fetches
      `/market/profile`, `/market/fundamentals`, `/market/analysts` for a symbol (deduping in-flight calls,
      caching results including null) and a `useFundamentals(symbol, enabled)` hook that returns
      `{ profile, fundamentals, analysts, loading }` and only fetches when `enabled` is true. Create
      `LoadError.tsx` exporting a small `<LoadError onRetry? message? />` using the existing `.error-banner`
      styling (compact inline variant). These are consumed by items 2–5.
      Files: frontend/src/lib/fundamentalsCache.ts (new), frontend/src/hooks/useFundamentals.ts (new),
      frontend/src/components/LoadError.tsx (new), frontend/src/styles.css (append a compact `.load-error`
      inline variant + the shared focus-visible + fundamentals-badge/disclosure classes used later)
      Verify: `npm run build --workspace frontend` exit 0 (tsc --noEmit + vite build).

- [ ] 2. Surface fundamentals inline on AssetPage overview, keeping the existing detail tabs.
      In the Overview card, eagerly load the symbol's fundamentals via `useFundamentals(symbol, true)` and,
      when present, render a compact inline strip near the price: P/E (`metrics.peRatio`), market cap
      (`profile.marketCap`), dividend yield (`metrics.dividendYield`), analyst consensus
      (`analysts.grades.consensus`) and price target with an upside/downside % badge vs `quote.price`
      (reuse `gainClass`). Render nothing when all are null. Do not change the lazy capability tabs.
      Files: frontend/src/pages/AssetPage.tsx
      Verify: `npm run build --workspace frontend` exit 0; manual reasoning in summary that with Eulerpool
      unconfigured the strip renders nothing and the page is unchanged.

- [ ] 3. Add an expandable per-row fundamentals disclosure to holdings and quote rows.
      Add a small, keyboard-operable disclosure control (a real `<button>`) to each row in PortfolioPage
      holdings, WatchlistPage rows, and MarketPage `QuoteTable` rows. On expand, call `useFundamentals(symbol,
      expanded)` (one symbol, cached/deduped — no burst) and render a compact signal block (dividend yield,
      P/E, analyst target vs price badge), or nothing/the subtle "not available" line when null. Collapsed by
      default so nothing fetches until opened. Expand toggle must not trigger the row's navigate onClick
      (stop propagation like the existing star button).
      Files: frontend/src/pages/PortfolioPage.tsx, frontend/src/pages/WatchlistPage.tsx,
      frontend/src/pages/MarketPage.tsx
      Verify: `npm run build --workspace frontend` exit 0; reason in summary that expanding rows issues at
      most one cached call per symbol and nothing fetches until opened.

- [ ] 4. Replace swallowed fetch failures on primary data loads with inline error + retry.
      In DashboardPage (net-worth + net-worth history), AssetPage (quote + history), WatchlistPage,
      MarketPage (default watchlist+popular load), and ActivityPage, track an error flag per load and render
      `<LoadError onRetry={reload} />` in place of the silent blank when the fetch rejects; clear it on a
      successful load. Keep polling intervals intact (a transient failure shows the affordance, next tick can
      clear it). Distinct from empty states (empty = loaded-but-no-data).
      Files: frontend/src/pages/DashboardPage.tsx, frontend/src/pages/AssetPage.tsx,
      frontend/src/pages/WatchlistPage.tsx, frontend/src/pages/MarketPage.tsx, frontend/src/pages/ActivityPage.tsx
      Verify: `npm run build --workspace frontend` exit 0; reason in summary where each affordance appears on a
      failed load.

- [ ] 5. Make click targets keyboard-operable and add focus/aria/contrast fixes.
      Convert MarketPage/WatchlistPage/PortfolioPage clickable `<tr onClick>` rows and DashboardPage daily-lesson
      `<div onClick>` to keyboard-operable targets: add `role="button"`, `tabIndex={0}`, and an `onKeyDown`
      handler firing on Enter/Space (preventing default scroll on Space), plus an `aria-label`; the daily-lesson
      card already has an inner button, so make the card itself non-interactive-redundant or operable without
      double-activation. Add a global `:focus-visible` outline rule in styles.css (none exists today) for
      buttons, links, and `[role="button"]` using `--accent`. Verify icon-only controls have `aria-label`
      (star buttons already do). Bump clearly-failing muted text only if a token is below contrast — prefer no
      palette change; document any single adjustment.
      Files: frontend/src/pages/MarketPage.tsx, frontend/src/pages/WatchlistPage.tsx,
      frontend/src/pages/PortfolioPage.tsx, frontend/src/pages/DashboardPage.tsx, frontend/src/styles.css
      Verify: `npm run build --workspace frontend` exit 0; reason in summary that rows/cards are Tab-focusable
      and operable via Enter/Space with a visible focus ring.

- [ ] 6. Full verification pass.
      Run prisma generate, then the frontend build, backend typecheck, backend build, and backend tests; confirm
      all green and 70 backend tests still pass. Clean up any temp files.
      Files: (none — verification only)
      Verify: `npx prisma generate --schema backend/prisma/schema.prisma` then
      `npm run build --workspace frontend` (exit 0), `cd backend && npm run typecheck` (exit 0),
      `npm run build --workspace backend` (exit 0), `npm test --workspace backend` (70 passing).

## Digest

Build/test commands (verified green at baseline): `npx prisma generate --schema backend/prisma/schema.prisma`;
`npm run build --workspace frontend` (tsc --noEmit + vite build, exit 0); `npm run build --workspace backend`
(exit 0); `cd backend && npm run typecheck` (exit 0); `npm test --workspace backend` (70 passing, 7 files).

### New files
- `frontend/src/lib/fundamentalsCache.ts` — module-level `Map` cache + fetch of `/market/profile/:symbol`,
  `/market/fundamentals/:symbol`, `/market/analysts/:symbol` via `api.get` (shapes: `{profile}`,
  `{fundamentals}`, `{analysts}` from backend/src/routes/market.ts). Covered by the frontend build (type
  check); no unit test harness exists in frontend.
- `frontend/src/hooks/useFundamentals.ts` — `useFundamentals(symbol, enabled)` returning
  `{profile, fundamentals, analysts, loading}`. Pattern follows `hooks/useAccounts.ts`.
- `frontend/src/components/LoadError.tsx` — `<LoadError message? onRetry? />` reusing `.error-banner`.

### frontend/src/api/client.ts
- `export const api = { get, post, patch, del }` — generic wrapper, reused unchanged. `ApiError` exported.
  No change.

### frontend/src/api/types.ts
- `CompanyProfile` (marketCap), `Fundamentals.metrics` (`peRatio`, `dividendYield`), `AnalystData`
  (`priceTarget.target`, `grades.consensus`) — consumed, not modified.

### frontend/src/pages/AssetPage.tsx
- Overview block (`tab === "Overview"`, ~lines 160–193): add inline fundamentals strip + analyst target-vs-price
  badge; add error flags for the quote load (~line 45–55, `loadQuote`) and history load (~line 60–66).
  Keep the 5 capability tabs and their lazy loaders unchanged. No frontend test; covered by build.

### frontend/src/pages/PortfolioPage.tsx
- Holdings `<tbody>` rows (~lines 156–182): add per-row expandable disclosure + a11y on the `tr.clickable`
  `onClick={() => navigate(...)}` (~line 160). Covered by build.

### frontend/src/pages/WatchlistPage.tsx
- `load()` (~lines 13–19): add error flag + `<LoadError onRetry={load} />`. `tr.clickable` row
  (~line 66): a11y + disclosure. Covered by build.

### frontend/src/pages/MarketPage.tsx
- `QuoteTable` rows (`tr.clickable onClick={() => onOpen(...)}`, ~line 47): a11y + disclosure. Search-result
  rows (~line 191): a11y. Default load `Promise.all([...]).catch(() => {})` (~lines 94–105): error flag +
  `<LoadError onRetry={load} />`. Covered by build.

### frontend/src/pages/DashboardPage.tsx
- Net-worth load (~line 28) and history load (~lines 39–43): error flags + `<LoadError>`. Daily-lesson
  `<div ... onClick>` card (~lines 118–134): convert to keyboard-operable. Covered by build.

### frontend/src/pages/ActivityPage.tsx
- `Promise.all([...].catch(() => {}))` loads (~lines 26–36): error flag + `<LoadError onRetry>`. Covered by build.

### frontend/src/styles.css
- Append only (do not rewrite): a `:focus-visible` rule for `button, a, [role="button"]` (~2549 lines today;
  no focus-visible exists — `input:focus` at line 422 is the only focus rule), a compact `.load-error` inline
  variant alongside `.error-banner` (line ~565), and fundamentals badge/disclosure classes reusing
  `--accent`/`--gain`/`--loss`/`--text-dim`. Reuse `.card`, `.grid-3`, `.stat-label`, `.stat-value`, `.pill`,
  `.muted`, `.gain/.loss/.flat`. Covered by vite build (CSS bundles).

### Backend
- No changes. `backend/src/routes/market.ts` endpoints and the 70 tests stay untouched; run them in item 6 to
  confirm the frontend-only change did not disturb the baseline.
