# Launch Financial — Production-Readiness & UX/Design Review

_Read-only investigation. No code was changed. All findings cite the code as it stands at commit `55c8629` on `main`._

## 1. Summary of overall maturity

Launch Financial is a well-built, feature-complete hobby/portfolio project that is **close to a solid MVP but not yet safe to open to real (public) users**. The architecture is clean and consistent: per-user authorization is applied correctly everywhere, trades and funding run inside Prisma transactions, the market-data layer has a thoughtful multi-provider failover chain with 429 cooldowns, and the frontend already handles loading/empty/onboarding states far better than most projects at this stage. The gaps that block a public launch are concentrated in a few specific places: **no HTTP hardening (helmet, rate limiting, restricted CORS), a JWT secret that silently falls back to a hardcoded default, an error handler that echoes raw messages to clients, a concurrency window in the trade engine, and zero automated tests or CI.** None of these require re-architecting; they are bounded, well-understood fixes. The UX is mature for a solo build; the highest-leverage improvements are about surfacing the rich Eulerpool fundamentals data that currently lives behind one AssetPage and tightening a few feedback details. The SQLite-vs-Postgres concern raised in the brief is **not** a real risk (explained below).

---

## 2. Production-readiness findings

### HIGH — Blockers before real users

**H1. JWT secret falls back to a hardcoded default with no boot-time validation.**
`backend/src/lib/config.ts:7` — `jwtSecret: process.env.JWT_SECRET || "insecure-dev-secret"`. If `JWT_SECRET` is ever unset in production, every token is signed with a publicly-known string, so anyone can forge a valid token for any `userId` and take over any account. Nothing validates required env vars at startup (`backend/src/index.ts` starts listening unconditionally). Render's `render.yaml` does set `generateValue: true` for `JWT_SECRET`, which mitigates it on that one deploy path, but the code should fail fast if the secret is missing or equals the default in production rather than rely on the deploy config.
_Fix: validate required env (`JWT_SECRET`, `DATABASE_URL`) at boot and exit if missing/insecure in production._

**H2. No rate limiting on auth or trade endpoints.**
Confirmed by grep: no `helmet`, no `express-rate-limit`, no equivalent anywhere in `backend/` (deps or source). `backend/src/routes/auth.ts` `/login` can be brute-forced with unlimited password guesses; `/register` can be scripted to create unlimited accounts; `/api/trade/*` and `/api/market/*` have no throttle, so one abusive client can burn the free-tier Finnhub/Twelve Data quota for everyone. Only `/forgot-password` has app-level throttling (`MAX_ACTIVE_REQUESTS_PER_WINDOW`, `auth.ts:~250`) and OTP attempts are capped — good, but it's the exception.
_Fix: add `express-rate-limit` (strict limiter on `/api/auth/login`, `/register`, `/forgot-password`; a looser global limiter on `/api`)._

**H3. Open CORS.**
`backend/src/index.ts:17` — `app.use(cors())` allows any origin. Combined with tokens stored in `localStorage` (`frontend/src/api/client.ts`), any website can call the API with a victim's token if it can read it. Since the frontend is served same-origin in production, CORS can be locked to the known app origin (or disabled) with no functional loss.
_Fix: configure `cors({ origin: <app origin> })`, or drop CORS entirely in the single-service deploy._

**H4. No HTTP security headers (helmet).**
No `helmet` present (grep-confirmed). Missing HSTS, `X-Content-Type-Options`, frame-options, a Content-Security-Policy, etc. For an app that serves its own SPA and handles auth, this is a standard baseline.
_Fix: `app.use(helmet())` with a CSP suited to the SPA + Recharts._

**H5. Trade engine has a check-then-act concurrency window.**
`backend/src/services/trading.ts`. In `executeBuy`, the balance check (`cost > account.cashBalance`) and the read of `account.cashBalance` happen **before** `prisma.$transaction`, and inside the transaction the new balance is computed from that stale pre-read value (`money(account.cashBalance - cost)`) rather than re-reading inside the tx. `executeSell` has the same shape for the holding quantity. Two concurrent buys for the same account can both pass the pre-check and overspend, driving cash negative; concurrent sells can oversell a position. This is a realistic double-submit / double-tab scenario, not just a theoretical race.
_Fix: move the account/holding read and the sufficiency check **inside** the `$transaction`, and compute the new balance from the freshly-read row. Consider a conditional update guard (e.g. `updateMany` with a `cashBalance >= cost` where-clause) so an overspend affects 0 rows and can be rejected._

**H6. No automated tests and no CI.**
Grep found no `*.test.*` / `*.spec.*`, no `vitest`/`jest` config, no `.github/` workflows, and no `lint` script in any `package.json`. For money-movement logic (trade math, average-cost, net-worth reconstruction in `portfolio.ts`) this is the riskiest single gap after the auth items — there is no safety net for the exact code most likely to have subtle bugs.
_Fix: add a test runner (Vitest), unit-test `trading.ts` and `portfolio.getNetWorthHistory`, and wire a CI workflow that runs typecheck + tests on PRs._

### MEDIUM — Should fix, not strictly blocking

**M1. Error handler leaks internal messages.**
`backend/src/index.ts` central handler returns `e.message` to the client for all errors, including 500s. Prisma and runtime errors can carry schema/column/connection detail. 500s log server-side (good) but should return a generic message to the client.
_Fix: for `status >= 500`, respond with a fixed string; keep specific messages only for intentional 4xx (`TradeError`, validation)._

**M2. N+1 live-quote fetches in portfolio aggregation.**
`backend/src/services/portfolio.ts`: `getNetWorth` loops accounts → holdings and `await getQuote()` **sequentially** per holding; `getAccountSummary` does it per holding (concurrent per account) and `accounts.ts` `GET /` then runs `getAccountSummary` for every account. A user with several accounts and many positions triggers a burst of provider calls on every dashboard load. The warm cache (`quoteCache.ts`) only covers watchlisted symbols, so held-but-unwatchlisted symbols miss it and hit the on-demand path (15s TTL in `marketData.ts` softens repeats). On free tiers this both slows the dashboard and risks quota exhaustion.
_Fix: batch unique symbols across all accounts into one `getQuotes()` call and reuse the results; optionally keep held symbols warm too._

**M3. Logging and monitoring are console-only.**
15 `console.*` calls total; no structured logger, no request logging, no error aggregation (Sentry or similar). `/api/health` exists and is wired to Render's `healthCheckPath` (good), but it only returns a static `ok` — it does not check DB connectivity or provider state, so Render will consider a DB-down instance healthy.
_Fix: add a structured logger + request IDs; extend `/api/health` to ping the DB (and surface provider-key presence)._

**M4. Provider cooldown/quota state is per-process and in-memory.**
`backend/src/services/providerChain.ts` tracks 429 cooldowns in a module-level `Map`; `quoteCache.ts` and the fundamentals caches are in-memory too. On a multi-instance deploy (or a restart) this state is lost/unshared, so quota protection degrades. Fine for the current single-instance Render setup; note it before scaling out.

### LOW / already-handled — Data integrity & ops

**L1. SQLite-vs-Postgres drift is NOT a risk (brief concern resolved).**
`backend/prisma/schema.prisma` datasource is `postgresql`; `migration_lock.toml` says `postgresql`; the init migration uses Postgres types (`TIMESTAMP(3)`, `DOUBLE PRECISION`, `_pkey` constraints). The `backend/prisma/dev.db` SQLite file is a **stale local artifact**, is **gitignored** (`.gitignore`: `backend/prisma/*.db`), and is **not tracked** (`git ls-files` returns nothing). It does not ship in the Docker image (the Dockerfile copies `prisma/` from the build stage, but the app connects via `DATABASE_URL`, not the file). Recommendation: delete the local `dev.db` to avoid confusion, but there is no production impact.

**L2. Migration & deploy strategy is sound.** `docker-entrypoint.sh` runs `prisma migrate deploy` (non-destructive) + an idempotent seed on every boot; `directUrl` is configured for Neon. This is the right approach.

**L3. Money handling is consistent.** Cents are rounded via a shared `money()` helper in both `trading.ts` and `accounts.ts`; fractional quantities are allowed and rounded to 6dp in `portfolio.ts`; epsilon guards (`1e-9`) protect the float comparisons. Deposit/withdraw and reset-password both use `$transaction`. The remaining risk is the pre-transaction read window in H5, not the arithmetic.

**L4. Authz is correct throughout.** Every account/holding/transaction/order query is scoped by `userId` (e.g. `accounts.ts` `findFirst({ where: { id, userId }})`, `trading.getOwnedAccount`, `trade.ts` `/orders` filters to the user's account IDs). I could not find an IDOR path — a user cannot read or mutate another user's data by guessing an ID. This is a genuine strength; leave it alone.

**L5. Password & reset flow is well done.** bcrypt (cost 10), OTP stored as a bcrypt hash with TTL + attempt cap, generic responses that don't leak which emails exist, and all outstanding codes invalidated on success (`auth.ts`). Only caveat: OTP uses `Math.random()` (`generateOtp`) — not cryptographically strong; prefer `crypto.randomInt` for the code.

### Performance — frontend bundle

The brief notes Vite warned about chunks >500 kB. Recharts + React Router in a single entry bundle is the likely cause; there is no manual chunking or route-level code-splitting (`App.tsx` imports every page statically). _Fix (LOW): lazy-load routes with `React.lazy`/`Suspense` and/or configure `build.rollupOptions` manualChunks to split Recharts._

---

## 3. UX / design findings

The frontend is more polished than typical for a solo project. What's already strong (don't touch): a real responsive shell with a desktop sidebar and a mobile hamburger drawer that locks scroll and closes on route change (`components/Layout.tsx`, 12 `@media` blocks in `styles.css`); a design-token system (25 CSS custom properties) rather than fully ad-hoc styling; thoughtful **empty/onboarding states** (DashboardPage's "🚀 Get started → Open an account" card, RegisterPage's "you'll open your first account from Transfer" hint); inline **email validation with typo suggestions and a one-click "Use it"** (`RegisterPage.tsx` + `lib/email.ts`); loading states on essentially every data view; and lazy-loaded AssetPage capability tabs with graceful "unavailable" fallbacks.

### HIGH-leverage improvements

**U1. Surface the Eulerpool fundamentals far more widely.** The richest new data (profile, fundamentals, dividends, analyst targets/ratings — `services/fundamentals.ts`) is reachable only by opening one symbol's AssetPage and clicking into a tab. Bring it forward: show P/E, market cap, and analyst consensus inline on the Overview tab; add a dividend badge/yield on watchlist and portfolio rows; surface analyst price target next to the live price. This is the single biggest return on the work just completed. (See Feature section F1.)

**U2. Single global `styles.css` is 2,549 lines.** Styling is tokenized but monolithic and mixes component styles with inline `style={{}}` props scattered through pages (e.g. Layout, Dashboard). This is maintainable now but will get fragile. Not urgent; consider CSS modules or splitting per-area stylesheets as the app grows.

**U3. Accessibility is partial.** Positives: the mobile drawer has `role="dialog"`, `aria-label`, `aria-expanded`; form `<label>`s are used (22 found); watchlist star buttons have `aria-label`. Gaps: only 12 `aria-*` and 1 `role` across the whole frontend; clickable table rows (`MarketPage` `tr.clickable onClick`) and the Dashboard daily-lesson `div onClick` are not keyboard-focusable or operable; no visible skip-link; icon-only nav relies on emoji. _Fix: make row/card click targets real `<button>`/`<a>` or add `tabIndex`/`onKeyDown` + `role`, and audit color contrast on `muted` text._

**U4. Form feedback is inconsistent across pages.** RegisterPage has excellent live hints, but most other forms (Funding, Profile, Login) surface errors only via a server round-trip into an error banner. Standardize on inline field-level validation for the common cases (amount > balance, required fields).

### MEDIUM

**U5. Error states are mostly silent catches.** Many data loads do `.catch(() => {})` (e.g. DashboardPage net-worth, AssetPage quote/history). When a provider is down or quota is exhausted, the user sees a blank/zero value with no explanation rather than a "data temporarily unavailable" message. Add lightweight error affordances for the fetch failures users will actually hit on free tiers.

**U6. Navigation clarity.** Eight top-level nav items with emoji icons; "Transfer" (labeled 💸) is where you both open accounts and move money, which isn't obvious to a first-time user. The onboarding card routing to it helps; a one-line explainer on the Transfer page would close the loop.

---

## 4. Feature opportunities

Tied to data/infrastructure that already exists. Effort is rough.

**F1. (Small–Medium) Fully surface fundamentals.** As in U1 — inline P/E, market cap, dividend yield, analyst consensus/price target on Overview, portfolio, and watchlist rows. The backend endpoints (`/market/profile|fundamentals|dividends|analysts/:symbol`) and typed contracts already exist; this is mostly frontend wiring. Highest value for lowest cost.

**F2. (Medium) Realized P/L and a simple tax/transaction report.** The ledger (`Transaction`, `Order`) already records every buy/sell with price and quantity; `portfolio.ts` computes unrealized P/L but not realized. Compute realized gains on sells and offer a CSV export. Strong fit for a "teach investing" product (capital-gains literacy).

**F3. (Medium) Dividend simulation.** Dividend history is now available (`getDividends`). Simulate dividend payments into cash for held dividend stocks and show dividend income on the dashboard — directly teaches a concept the app currently only displays statically.

**F4. (Small) Price/target alerts & "near analyst target" nudges.** Watchlist symbols are already kept quote-warm (`quoteCache.ts`); analyst price targets are available. Add simple threshold alerts surfaced in-app. Lightweight because the warm loop already runs.

**F5. (Medium) Lean on the Coach more.** The Coach is grounded in the user's real holdings and trades (`services/coach.ts`). Add contextual entry points — e.g. an "Ask the Coach about this" button on AssetPage fundamentals or after a trade — rather than only the standalone Coach tab.

**F6. (Small) Harden `/api/health` into a real readiness probe** (listed under M3) doubles as an ops feature: expose DB + provider-key status for monitoring.

---

## 5. Already solid — leave alone

- **Per-user authorization** — scoped on every data route; no IDOR found (L4).
- **Transactional money movement + money() rounding** — correct arithmetic and epsilon guards; only the pre-tx read window (H5) needs attention.
- **Multi-provider market-data failover** — clean `runChain` with 429 cooldowns, crypto/stock-aware ordering, warm cache for watchlist symbols, on-demand TTL cache, and graceful cost-basis fallback when quotes are unavailable (`providerChain.ts`, `marketData.ts`, `quoteCache.ts`, `portfolio.ts`).
- **Fundamentals capability service** — stable typed contracts, per-symbol TTL caching, never leaks raw provider JSON, returns null (not errors) when Eulerpool is unconfigured (`fundamentals.ts`).
- **Password & OTP reset flow** — bcrypt, hashed OTP with TTL/attempt caps, no email enumeration (only swap `Math.random` for `crypto.randomInt`).
- **Deploy pipeline** — single-image Docker build, `migrate deploy` + idempotent seed on boot, health check wired to Render (L2).
- **Onboarding & empty states, inline email validation, responsive mobile drawer** — genuinely good; keep them.
- **Database setup** — Postgres throughout; the SQLite `dev.db` is a harmless untracked local artifact, not drift (L1).
