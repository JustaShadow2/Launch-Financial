# harden-prod — final summary

**Merged HEAD: `d6d8d338feeb4e197113bd5a9df03e1b19939f4f`**
(main fast-forwarded from 55c8629 to the harden-prod commit.)

Rebase of harden-prod onto main was a clean no-op — the branch already sat
directly on main's HEAD, so there were no conflicts to resolve. `merge --ff-only`
on the user's checkout succeeded. `backend/.env` is gitignored and was never
staged or committed. No temp/`.orig`/`.rej` files were created or left behind.

## New env vars (for the Render deploy)
All documented in `backend/.env.example` with defaults:

- **CORS_ORIGIN** (alias APP_ORIGIN) — comma-separated browser origins allowed
  cross-origin. Default `""` (empty): correct for the single-service deploy
  where the SPA is served same-origin.
- **RATE_LIMIT_WINDOW_MS** — global limiter window. Default `900000` (15 min).
- **RATE_LIMIT_MAX** — global requests/window/IP. Default `300`.
- **AUTH_RATE_LIMIT_WINDOW_MS** — auth limiter window. Default `900000` (15 min).
- **AUTH_RATE_LIMIT_MAX** — failed auth attempts/window/IP. Default `10`.
- **CSP_MODE** — `on | report-only | off`. Default `on`.
- **JWT_SECRET** / **DATABASE_URL** — pre-existing but now enforced: in
  production, startup fails fast (exit 1) if JWT_SECRET is missing/empty/equal
  to the insecure dev default, or DATABASE_URL is missing/empty.

## Rate limits (H2)
- Global: **300 requests / 15 min / IP** across all of `/api`.
- Auth (login, register, forgot-password): **10 requests / 15 min / IP**,
  counting only failed attempts (`skipSuccessfulRequests`), so a successful
  login doesn't burn the budget. This is an additional network-level guard; the
  existing per-email forgot-password throttle and per-token OTP attempt cap stay
  intact.

## CORS / CSP policy (H3/H4)
- CORS: open `cors()` replaced with an allowlist from CORS_ORIGIN/APP_ORIGIN.
  No-Origin requests (same-origin/server-to-server) allowed; dev always allows
  `http://localhost:5173`; prod single-service works with empty config.
- CSP: helmet with an SPA/Recharts-compatible policy — `script-src 'self'`,
  `style-src 'unsafe-inline'`. HSTS, X-Content-Type-Options (nosniff), and
  frameguard are always applied regardless of CSP_MODE; `trust proxy` set in prod.
- **CSP caveat:** `style-src 'unsafe-inline'` is required because Recharts
  injects inline styles — it cannot be tightened to nonce/hash without breaking
  charts. Use `CSP_MODE=report-only` to observe violations before enforcing.

## Concurrency fix (H5)
`executeBuy`/`executeSell` now verify ownership up front, then re-read the
account/holding and run the sufficiency check **inside** `prisma.$transaction`,
with conditional writes that re-check the invariant at write time:
- Buy debit: `account.updateMany({ where: { id, cashBalance: { gte: cost } } })`;
  0-count → TradeError "Insufficient funds".
- Sell: `holding.deleteMany`/`updateMany({ where: { id, quantity: { gte: quantity - 1e-9 } } })`;
  0-count → "Not enough shares".

Under Prisma's default Read Committed isolation, the `gte` guard is re-evaluated
against the latest committed row, so two concurrent same-direction trades can no
longer drive cash negative or oversell — the second writer gets count 0 and is
rejected. TradeError messages, 400/404 status codes, `money()` rounding, and the
1e-9 epsilon are preserved on the normal path.

Residual (within approved scope): the write sets an absolute balance computed
from the in-transaction snapshot, not a relative decrement, so two concurrent
buys of *different* costs aren't fully serializable — a benign lost-update
leaving the balance higher than strictly correct is theoretically possible. The
negative-cash/oversell threat (the stated goal) is closed.

**Tests prove it:** trading tests exercise both 0-row concurrency guards (buy
insufficient-funds and sell not-enough-shares rejection via the conditional
write) alongside sufficient/insufficient, fractional, average-cost, and
partial/full-sell cases.

## Tests & CI (H6)
- **Vitest** added as a backend dev dep + `vitest.config.ts`; `test` scripts at
  root and backend; tsconfig excludes `*.test.ts` from the build.
- Coverage: trading buy/sell (sufficient/insufficient, fractional, avg-cost,
  partial/full sell, both concurrency guards) and portfolio net-worth/P&L/history,
  with Prisma + market-data mocked. 19 tests across 3 files, all passing
  (recorded in the commit; backend typecheck/build and frontend build also green).
- **CI** (`.github/workflows/ci.yml`): install → prisma generate → backend
  typecheck → backend + frontend build → backend tests.

## Also included
- **M1:** error handler returns a fixed "Internal server error" for status ≥ 500
  (full error still `console.error`'d); 4xx keep their specific messages;
  response shape unchanged.
- **LOW:** `generateOtp` now uses `crypto.randomInt`; OTP hashing/TTL/attempt-cap
  unchanged.

## Out of scope (intentional)
- No frontend changes.
- Route contracts and response shapes unchanged.
- The concurrency fix is scoped to preventing negative-cash/oversell, not full
  serializability (see residual above).
- Scope limited to H1–H6 + M1 + the LOW OTP item; `backend/.env` left untouched.
