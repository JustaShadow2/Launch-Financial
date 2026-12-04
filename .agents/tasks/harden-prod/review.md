# Review — harden-prod (production hardening H1–H6, M1, LOW)

Range: `55c86294...d6d8d33` (single commit) in worktree `.worktrees/harden-prod`.
Verdict: **APPROVED** — no blockers.

## Verification evidence (recorded, not re-run)
From the commit message, run in-worktree after `npx prisma generate`:
- `npm run typecheck --workspace backend`: exit 0
- `npm run build --workspace backend`: exit 0
- `npm run build --workspace frontend`: exit 0 (pre-existing >500 kB chunk warning)
- `npm run test --workspace backend`: exit 0, 19 passed (3 files)
- Manual: dev boots with JWT warning + serves CSP/HSTS/nosniff/frameguard, allows localhost:5173; prod with insecure/missing env exits(1).

Required verification for this task is present and complete.

## Confirmations requested by the step

### H5 concurrency guard (trading.ts) — correct for the stated goal
`executeBuy`/`executeSell` now verify ownership up front, then re-read the
account/holding and run the sufficiency check **inside** `prisma.$transaction`
(`backend/src/services/trading.ts:58-69` buy, `:138-158` sell). Mutations use
conditional writes:
- Buy debit: `tx.account.updateMany({ where: { id, cashBalance: { gte: cost } } })`;
  `debited.count === 0` → `TradeError` "Insufficient funds" (`:89-99`).
- Sell full: `tx.holding.deleteMany({ where: { id, quantity: { gte: quantity-1e-9 } } })`;
  partial: `tx.holding.updateMany({ ... quantity: { gte: quantity-1e-9 } })`;
  0-count → `TradeError` "Not enough shares" (`:160-178`).

Prisma default isolation is Read Committed (`backend/src/lib/prisma.ts`, no
`isolationLevel` override). The `WHERE … gte` is re-evaluated against the latest
committed row at write time, so two concurrent same-direction trades cannot drive
cash negative or oversell: a buy only lowers cash, so the committed balance at
write time is ≤ the snapshot, and the guard rejects the second writer with
count 0. TradeError messages/status (400/404) and `money()` rounding + 1e-9
epsilon are preserved on the normal single-request path. This matches the
approved design exactly ("new balance computed from the freshly-read row, with a
conditional-update guard … 0-count treated as insufficient").

Observation (not a blocker, residual property of the approved design): the
conditional update writes an **absolute** balance computed from the in-transaction
snapshot rather than a relative decrement. The `gte` guard prevents negative cash
and oversell (the stated threat), but it does not make two concurrent buys of
*different* smaller costs fully serializable — a lost-update leaving the balance
higher than strictly correct is theoretically possible under Read Committed. The
task prescribed this precise guard and scoped the goal to "can no longer drive
cash negative or oversell," which holds. No change is authorized here.

### H1 env-validation production exit path — correct
`validateEnv()` runs before `app.listen` (`backend/src/index.ts:19`).
`checkEnv` (`backend/src/lib/validateEnv.ts:17-40`) returns errors only when
`NODE_ENV === "production"` and JWT_SECRET is missing/empty, equals the insecure
default `insecure-dev-secret`, or DATABASE_URL is missing/empty. On any error
`validateEnv` prints them and `process.exit(1)` (`:50-54`). In dev it keeps the
fallback and logs a warning when the insecure secret would be used (`:56-61`).
The checked insecure default string matches `config.jwtSecret`'s fallback
(`backend/src/lib/config.ts:7` → `"insecure-dev-secret"`). Token-signing logic
untouched. Unit tests cover all four branches.

### backend/.env not committed — confirmed
`git ls-files` shows only `backend/.env.example` tracked; no `backend/.env`.

## Other requirements spot-checked
- **H2**: `globalLimiter` on `/api` and `authLimiter` on `/api/auth/login`,
  `/register`, `/forgot-password` (`index.ts:84-94`), `skipSuccessfulRequests`
  on the auth limiter, env-configurable with safe defaults. The existing
  per-email forgot-password throttle (`MAX_ACTIVE_REQUESTS_PER_WINDOW`) and the
  per-token OTP attempt cap are left intact in `auth.ts`.
- **H3**: open `cors()` replaced with an allowlist from `CORS_ORIGIN`/`APP_ORIGIN`;
  no-Origin requests allowed (same-origin/server-to-server); dev always allows
  `http://localhost:5173`; prod single-service works with empty config.
- **H4**: helmet with SPA/Recharts-compatible CSP (`style-src 'unsafe-inline'`,
  `script-src 'self'`), `CSP_MODE=on|report-only|off`; HSTS/nosniff/frameguard
  always applied; `trust proxy` in prod. CSP rationale documented in code.
- **M1**: error handler returns fixed `"Internal server error"` for status ≥ 500
  while `console.error(e)` logs the full error; 4xx keep their specific message;
  status codes and `{ error }` response shape preserved (`index.ts:127-137`).
- **LOW**: `generateOtp` uses `crypto.randomInt(100000, 1000000)`; OTP
  hashing/TTL/attempt-cap unchanged (`auth.ts:253-256`).
- **H6**: Vitest added (backend dev dep) + `vitest.config.ts`; `test` scripts at
  root and backend; trading buy/sell (sufficient/insufficient, fractional,
  avg-cost, partial/full sell, both 0-row concurrency guards) and portfolio
  net-worth/P-L/history tests with Prisma + market-data mocked; tsconfig excludes
  `*.test.ts` from the build; CI workflow runs install, prisma generate,
  typecheck, backend+frontend build, backend tests. Mocked module exports match
  the real `marketData`/`symbols`/`portfolio` exports.
- **Constraints**: route contracts/response shapes unchanged; no frontend change;
  `backend/.env` untouched; every new env var documented in `.env.example` with
  defaults; scope limited to H1–H6 + M1.

## Findings
None (no blockers).
