# Implementation Plan — Order Management System (OMS)

Worktree: `/Users/arjun/Programming/Launch Financial/.worktrees/oms-build` (branch `oms-build`). All paths below are relative to this worktree. Never stage or commit `backend/.env`.

Baseline verified: `npx prisma generate --schema backend/prisma/schema.prisma` succeeds; `npm test --workspace backend` → 19 tests pass (validateEnv 5, portfolio 5, trading 9).

## Key decisions (made here so the implementer does not re-decide)

- **Enum-as-string columns** (the repo already stores `type`/`status`/`side` as plain `String`). The migration widens the *set of allowed values* in code, not a Postgres enum, so it is purely additive and safe to `migrate deploy` on a populated DB. No `CHECK` constraint is added (none exists today; adding one would reject nothing new but risks failing on legacy rows — omit it).
- **Buying-power at fill time, not reservation.** The existing `Account.cashBalance` model has no "reserved" column and `executeBuy` already does a hardened in-transaction conditional debit (the H5 guard). Adding a reservation ledger would touch cash math across transfer/portfolio/trading and is out of scope. Approach: a *soft* buying-power check at placement (reject obviously-unaffordable resting buys against current cash) and the existing *hard* in-transaction guard at fill (a buy that can no longer be afforded transitions the order to REJECTED, never overspends). Documented in `orders.ts`.
- **Fill-price model (simulation).** Discrete polled prices only; no intrabar path, no partial fills. LIMIT fills at the limit price (never worse than the user asked). STOP/TRAILING_STOP become market orders on trigger and fill at the current polled price. STOP_LIMIT arms at the stop then fills at its limit price. Documented in `orders.ts` and the README.
- **timeInForce** default `DAY`. DAY orders expire at end of the UTC trading day; GTC rest until filled/cancelled. Market-hours heuristic kept deliberately simple (UTC weekday + equity session window; crypto 24/7), documented in `orderEngine.ts`.
- **API shape:** keep `POST /api/trade/buy` and `/sell` (MARKET, unchanged) and `GET /api/trade/orders` (history). Add `POST /api/trade/orders` (place advanced/any order type), `GET /api/trade/orders/open` (PENDING), `POST /api/trade/orders/:id/cancel`. One router file, existing authz pattern (`account.userId` scoping).

- [ ] 1. Extend the Order model and add an additive migration.
      Add to `Order`: widen `type`/`status` value sets (in comments), nullable `limitPrice Float?`, `stopPrice Float?`, `trailAmount Float?`, `trailPercent Float?`, `trailWaterMark Float?`, `timeInForce String @default("DAY")`, `filledAt DateTime?`, `cancelledAt DateTime?`, `expiredAt DateTime?`, `rejectReason String?`, `updatedAt DateTime @updatedAt`, and `@@index([status])` + `@@index([status, symbol])`. Hand-write the migration SQL (all `ADD COLUMN ... NULL` / `DEFAULT`, two `CREATE INDEX`) under a new timestamped dir following the format in `backend/prisma/migrations/20260923022319_daily_challenge_log/migration.sql`. `updatedAt` needs a backfill default for existing rows (`ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`).
      Files: `backend/prisma/schema.prisma`, `backend/prisma/migrations/<ts>_oms_order_lifecycle/migration.sql`
      Verify: `npx prisma generate --schema backend/prisma/schema.prisma` succeeds; `npm run typecheck --workspace backend` exit 0 (existing `executeBuy`/`executeSell` order writes still compile; `updatedAt` is auto-managed so no code change needed).

- [ ] 2. Create the order service + pure trigger-evaluation function with unit tests.
      New `backend/src/services/orders.ts` exporting: a pure `evaluateTrigger(order, price)` returning `{ fill: boolean; fillPrice?: number; newWaterMark?: number }` for LIMIT/STOP/STOP_LIMIT/TRAILING_STOP (STOP_LIMIT arms via a stored flag or by comparing stop then limit); `placeOrder(input)` (Zod-validated per type, MARKET delegates to `executeBuy`/`executeSell`, advanced types create a PENDING row with a soft buying-power check for BUY); `fillOrder(order, price)` (calls the existing `executeBuy`/`executeSell` transactional path, then stamps `status=FILLED`/`filledPrice`/`filledAt`; on `TradeError` stamps `status=REJECTED`/`rejectReason`, never throws out of the engine); `cancelOrder(orderId, userId)` (PENDING-only, owner-scoped, sets CANCELLED); `expireDayOrders(now)` (PENDING DAY → EXPIRED). Reuse `TradeError` (400/404). Add `backend/src/services/orders.test.ts` mocking `./trading`, `../lib/prisma`, `./marketData` the way `trading.test.ts` does: exhaustive `evaluateTrigger` cases per type (buy/sell cross, trail water-mark update on rising+falling, no-fill, epsilon boundaries), `placeOrder` validation failures per type, a fill that REJECTS on insufficient funds, cancel authz, and `expireDayOrders`.
      Depends on: item 1 (new Order fields).
      Files: `backend/src/services/orders.ts`, `backend/src/services/orders.test.ts`
      Verify: `npm test --workspace backend` → 19 existing + new orders tests all pass.

- [ ] 3. Create the background execution engine.
      New `backend/src/services/orderEngine.ts` exporting `startOrderEngine()` mirroring `startQuoteCache()`: `setInterval` at `config.orderEngineIntervalMs`, a re-entrancy guard flag so ticks never overlap, per-tick load of PENDING orders grouped by symbol, one `getQuote`/`getPrice` per unique symbol (reuse warm cache), per-order `try/catch` calling `evaluateTrigger` then `fillOrder` or a water-mark `order.update`, and a simple documented UTC market-hours helper gating equity (non-crypto) evaluation + DAY-order expiry. Add `orderEngineIntervalMs` (default 5000) and a market-hours toggle to `backend/src/lib/config.ts`. Call `startOrderEngine()` in the `app.listen` callback in `backend/src/index.ts` next to `startQuoteCache()`. Document the per-process/in-memory caveat in comments.
      Depends on: item 2 (`evaluateTrigger`, `fillOrder`, `expireDayOrders`).
      Files: `backend/src/services/orderEngine.ts`, `backend/src/lib/config.ts`, `backend/src/index.ts`
      Verify: `npm run typecheck --workspace backend` exit 0; `npm run build --workspace backend` exit 0.

- [ ] 4. Add the OMS API endpoints.
      Extend `backend/src/routes/trade.ts`: `POST /orders` (Zod discriminated union on `type`, calls `placeOrder`, returns created order; MARKET still returns the fill result), `GET /orders/open` (PENDING across the user's accounts, same account-scoping as `GET /orders`), `POST /orders/:id/cancel` (owner-scoped via the order's account `userId`, calls `cancelOrder`). Keep `/buy`, `/sell`, `/orders` (history) unchanged. Map `TradeError` to its status like the existing handlers.
      Depends on: item 2 (service functions).
      Files: `backend/src/routes/trade.ts`
      Verify: `npm run typecheck --workspace backend` exit 0; `npm run build --workspace backend` exit 0; `npm test --workspace backend` still green.

- [ ] 5. Build the frontend order ticket, Open Orders view, and types.
      Add OMS types + client methods to `frontend/src/api/types.ts` (extend `Order` with the new nullable fields + `timeInForce`; add a `PlaceOrderInput` union) and the place/cancel/list calls use the existing `api` helper (no client.ts change needed). Rework `frontend/src/components/TradeTicket.tsx`: order-type selector (Market/Limit/Stop/Stop-Limit/Trailing), conditional limit/stop/trail inputs, TIF selector, client-side validation mirroring the server, a preview line, POST to `/trade/orders` for advanced types while keeping the one-click `/trade/buy|/sell` path for MARKET; surface the server error message on rejection. Add an Open Orders view: a new `frontend/src/pages/OrdersPage.tsx` (route in `App.tsx`, nav link in `components/Layout.tsx`) listing PENDING orders with type/params/status and a Cancel button; show order status in `ActivityPage.tsx` order history. Match existing design tokens/`styles.css` classes (`card`, `seg`, `field`, `btn`, `error-banner`).
      Depends on: item 4 (API contract).
      Files: `frontend/src/api/types.ts`, `frontend/src/components/TradeTicket.tsx`, `frontend/src/pages/OrdersPage.tsx`, `frontend/src/pages/ActivityPage.tsx`, `frontend/src/App.tsx`, `frontend/src/components/Layout.tsx`
      Verify: `npm run build --workspace frontend` exit 0 (runs `tsc --noEmit && vite build`).

- [ ] 6. Document env vars + simulation simplifications, final integration check.
      Add `ORDER_ENGINE_INTERVAL_MS` and the market-hours toggle to `backend/.env.example` with comments + defaults. Add an OMS section to `README.md` documenting order types, the DAY/GTC TIF default, and the simulation simplifications (discrete polled prices, no intrabar fills, no partial fills, simplified UTC market hours, per-process engine). Clean up any temp files.
      Depends on: items 3 and 5 (env var names and final shape known).
      Files: `backend/.env.example`, `README.md`
      Verify: full gate — `npx prisma generate --schema backend/prisma/schema.prisma`; `npm run typecheck --workspace backend` exit 0; `npm run build --workspace backend` exit 0; `npm run build --workspace frontend` exit 0; `npm test --workspace backend` all green (19 + new).

## Digest

- **`backend/prisma/schema.prisma`** — `model Order` (currently fields `id, accountId, account, symbol, side, type // MARKET, quantity, status // FILLED, REJECTED, filledPrice, createdAt`, `@@index([accountId])`). Add the nullable lifecycle fields, `timeInForce @default("DAY")`, `updatedAt @updatedAt`, and `@@index([status])`, `@@index([status, symbol])`. No test; covered by `prisma generate` + typecheck + build.
- **`backend/prisma/migrations/<ts>_oms_order_lifecycle/migration.sql`** — new file; `ALTER TABLE "Order" ADD COLUMN` (all nullable or defaulted) + `CREATE INDEX`. Format mirrors `20260923022319_daily_challenge_log/migration.sql`. Verified: additive-only.
- **`backend/src/services/trading.ts`** — `executeBuy`/`executeSell` (the H5 in-transaction conditional-debit/decrement path). NOT modified; reused by `orders.fillOrder`. Covered today by `trading.test.ts` (9 tests, passing).
- **`backend/src/services/orders.ts`** — new: `evaluateTrigger`, `placeOrder`, `fillOrder`, `cancelOrder`, `expireDayOrders`, `TradeError` re-use. Covered by new `orders.test.ts`.
- **`backend/src/services/orders.test.ts`** — new; mocks `./trading`, `../lib/prisma`, `./marketData`, `./symbols` following `trading.test.ts`. Run: `npm test --workspace backend`.
- **`backend/src/services/orderEngine.ts`** — new: `startOrderEngine()` loop, re-entrancy guard, UTC market-hours helper. Mirrors `quoteCache.startQuoteCache()`. Verified by typecheck + build (no DB/network in CI).
- **`backend/src/lib/config.ts`** — add `orderEngineIntervalMs` (default 5000) + market-hours toggle to the exported `config` object. Verified by typecheck.
- **`backend/src/index.ts`** — `app.listen` callback (currently calls `startQuoteCache()`); add `startOrderEngine()`. Verified by build.
- **`backend/src/routes/trade.ts`** — `tradeRouter` (currently `/buy`, `/sell`, `GET /orders`). Add `POST /orders`, `GET /orders/open`, `POST /orders/:id/cancel`. Verified by typecheck + build + existing tests stay green.
- **`frontend/src/api/types.ts`** — extend `Order` (lines ~61-71) + add `PlaceOrderInput`. Verified by frontend build (`tsc --noEmit`).
- **`frontend/src/components/TradeTicket.tsx`** — current one-click buy/sell form. Rework into the order ticket, keep the MARKET path. Verified by frontend build.
- **`frontend/src/pages/OrdersPage.tsx`** — new Open Orders page. Route added in `App.tsx`, link in `Layout.tsx` `links` array. Verified by frontend build.
- **`frontend/src/pages/ActivityPage.tsx`** — add order status column to history. Verified by frontend build.
- **`backend/.env.example`**, **`README.md`** — docs only. Verified by the final gate.
