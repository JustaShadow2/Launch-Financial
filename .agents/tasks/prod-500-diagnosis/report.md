# Production 500 Diagnosis — Launch Financial

Read-only investigation. No code was changed. Build/test commands referenced below:
`npm test` (backend, Vitest) and `npm run build` (backend `tsc` + frontend Vite), per `README.md` and `backend/package.json`.

---

## 1. Summary / most-likely root cause

Two separate problems, one of which hides the other:

1. **The logger discards every Error (confirmed, High).** The central 5xx handler now logs
   `logger.error("unhandled error", { err: e, status })`, and the logger serializes with
   `JSON.stringify`. A JS `Error`'s `message`, `stack`, and `name` are **non-enumerable**, so
   `JSON.stringify(error)` returns `{}`. That is exactly the `"err":{}` you see. **This is a
   regression introduced by commit `3552e69` (observability)**, which replaced `console.error(e)`
   (prints full message + stack) with the structured logger call. The real cause of the 500s is
   being thrown away at the logging layer, so it cannot be read from production logs today.

2. **One (or more) authenticated `/api/*` handlers throw on Dashboard mount (the burst-of-4).**
   The SPA's landing route is `DashboardPage`, which fires ~5 parallel authed calls on mount
   (evidence in §3). The health probe stays green because it never touches those code paths — it
   only does `SELECT 1` + reads config/engine flags (`backend/src/routes/health.ts:33`). So the
   failure is in specific request handlers, consistent with your symptom.

**Honest limitation:** every service in the hot path (`marketData`, `portfolio`, `analytics`,
`fundamentals`, all provider clients) is defensively guarded and fails safe to `null`/`[]`
(evidence in §3). I could not find a throw that is *guaranteed* to fire, and I cannot confirm the
exact throwing line **because the logger erases the message/stack**. That is why fixing the logger
(§2) is step one: it is the only thing that will name the actual error. §3 ranks the candidate
paths by evidence so the fix is targeted the moment the real message appears.

The single highest-value action: **fix the logger to serialize Errors, redeploy, reload the page,
and read the now-populated `err.message` + `err.stack`.** That converts this from guesswork into a
one-line diagnosis.

---

## 2. The logger serialization bug (CONFIRMED) + fix

**Where:**
- `backend/src/lib/logger.ts:24` — `const line = JSON.stringify({ level, time, msg, ...fields });`
- `backend/src/index.ts:139` — `logger.error("unhandled error", { err: e, status });`

**Why `"err":{}`:** `JSON.stringify` only serializes **own enumerable** properties. On an `Error`
instance, `message`, `stack`, and `name` are non-enumerable (and `status`/`code` live on the error
object, not always enumerable depending on how they were attached). So the `err` field collapses to
`{}`. Confirmed by reading both files; confirmed as a regression by the diff of commit `3552e69`
(`console.error(e)` → `logger.error("unhandled error", { err: e, status })`).

**Fix (in the logger, so every call site benefits):** add an Error-aware replacer/normalizer inside
`emit` (or a small helper the error handler uses) that, when a field value is an `Error`, extracts
`name`, `message`, `stack`, and any own `status`/`code`. Minimal approach:

```ts
// in logger.ts, before JSON.stringify
function normalize(value: unknown): unknown {
  if (value instanceof Error) {
    const e = value as Error & { status?: number; code?: string | number };
    return { name: e.name, message: e.message, stack: e.stack, status: e.status, code: e.code };
  }
  return value;
}
// then build fields with each value passed through normalize(), e.g. a JSON.stringify replacer:
const line = JSON.stringify({ level, time, msg, ...fields }, (_k, v) =>
  v instanceof Error ? { name: v.name, message: v.message, stack: v.stack,
                          status: (v as any).status, code: (v as any).code } : v);
```

A `JSON.stringify` replacer is the lowest-risk option: it catches nested Errors too and changes no
call sites. **Verify:** add/extend a logger unit test asserting that logging `{ err: new Error("boom") }`
produces a line whose parsed `err.message === "boom"` and `err.stack` is a non-empty string; run
`npm test` in `backend/` and confirm it passes.

---

## 3. Ranked candidate throwing paths

**Dashboard mount fires these authed calls** (`frontend/src/pages/DashboardPage.tsx` +
`frontend/src/hooks/useAccounts.ts`), each a separate request, matching the burst-of-4/5:
- `GET /api/accounts` (via `useAccounts`, `useAccounts.ts:12`)
- `GET /api/accounts/net-worth` (`DashboardPage.tsx:31`)
- `GET /api/accounts/net-worth/history?range=…` (`DashboardPage.tsx:51`)
- `GET /api/learn/stats` (`DashboardPage.tsx:41`)
- `GET /api/learn/daily` (`DashboardPage.tsx:42`)

Every frontend call is wrapped in `.catch(...)`, so a 500 is swallowed in the UI but still logged
server-side — consistent with "app looks fine-ish but logs fill with 500s."

Note on the demo user: `backend/src/seed.ts` creates the demo user with **no accounts and no
holdings**. On that user the account/net-worth paths return empty results without calling any
provider, so they would not throw. If the burst reproduces while logged in as the demo user, the
holdings-dependent candidates below are unlikely and the learn/DB or middleware candidates move up.
This is worth confirming once logs are readable.

### Candidate A — `getSymbolMeta` (Prisma read) outside the try/catch in portfolio (rank: high if the user has holdings)
**Chain:** `GET /api/accounts` → `accountsRouter.get("/")` → `getAccountSummary` →
`backend/src/services/portfolio.ts:60` `const meta = (await getSymbolMeta(h.symbol)) ?? fallbackMeta(...)`.
`getQuote` is inside a `try/catch`, but **`getSymbolMeta` is not** — it runs before the try block.
`getSymbolMeta` does `prisma.symbolMeta.findUnique(...)` (`backend/src/services/symbols.ts:67`). If
that Prisma call rejects (pool exhaustion under the parallel burst, a transient Neon disconnect, or
a client/engine mismatch), the rejection escapes `getAccountSummary`, fails the `Promise.all` in the
route (`accounts.ts:28`), and becomes a 500. Same unguarded shape in `getNetWorthHistory`
(`portfolio.ts` — `prisma.account.findMany` / `prisma.transaction.findMany` are not wrapped).
**Why plausible:** Neon on free tier can drop idle connections; a burst of ~5 concurrent requests
each opening Prisma work right after cold boot is a classic trigger. **Why not certain:** health's
`SELECT 1` passing means the DB is reachable at probe time; a burst-only pool/timeout error wouldn't
show there.

### Candidate B — `getStats` / `getDailyLesson` throw a non-`LearnError` (rank: medium; fires for every user incl. demo)
**Chain:** `GET /api/learn/stats` → `learnRouter.get("/stats")` (`backend/src/routes/learn.ts:36`)
→ `getStats` (`backend/src/services/learning.ts:190`). The `/stats` and `/daily` routes do **not**
wrap the service call; only routes that can emit `LearnError` catch anything, and they rethrow
everything else (`learn.ts` — e.g. the `/lesson/:id` handler rethrows non-LearnError). `getStats`
calls `validateStreak` → `prisma.user.findUnique/update`, `getCompletedSet`, `countOverdue`. Any
Prisma rejection here becomes a 500. **Why plausible:** these two fire on *every* Dashboard mount,
including the demo user, so if the demo user reproduces the burst, this is the leading candidate.
**Why not certain:** these are ordinary reads that should succeed against a healthy DB; a
deterministic bug here would 500 the *same* count on every load, but your logs show 4 then 2.

### Candidate C — a quote/analytics provider path that throws instead of returning null (rank: lower)
The brief suspected Eulerpool-unconfigured or a provider payload throw. I read the whole chain and
**it is uniformly guarded**: `eulerpool.ts` `getJson` is wrapped in try/catch and returns `null`
(it never throws; `backend/src/services/eulerpool.ts:35`), `isConfigured()` short-circuits every
Eulerpool getter to `null` (`eulerpool.ts:28`, `fundamentals.ts` `cached()` returns `null` when not
configured), `runChain` only returns the first non-null and otherwise `null`
(`providerChain.ts:44`), `getQuotes` catches per-symbol (`marketData.ts` `getQuotes` try/catch),
`finnhub.ts`/`twelvedata.ts` both catch and return `null`, and `analytics.ts` wraps `getHistory`,
`getNetWorthHistory`, and `getDividends` in try/catch with graceful fallbacks. **Conclusion:** an
Eulerpool-unconfigured throw is *not* the cause on the code as written — the provider layer fails
safe. (Analytics is also not on the Dashboard; it's `AnalyticsPage`, `frontend/src/pages/AnalyticsPage.tsx:53`,
so it isn't part of the landing burst anyway.)

### Candidate D — middleware throwing before the handler (rank: lower, but check)
`app.set("trust proxy", 1)` (`index.ts:31`) + `express-rate-limit@8.7.5` (confirmed in
`package-lock.json`). v7/v8 run request-time validations around `trust proxy` / `X-Forwarded-For`;
by default these **warn** rather than throw, so this is unlikely to be the 500 — but on Render
(always behind a proxy, always sending `X-Forwarded-For`) it's worth ruling out once the real error
message is visible. If the logged `err.message`/`err.stack` points at `express-rate-limit`, this is
it. `express.json()` on a malformed body throws a 400 (handled as 4xx), not a 5xx, so JSON parsing
is not the cause.

**Why the ranking can't be collapsed to one answer today:** A, B, and D all surface as
`"unhandled error","err":{},"status":500` with no distinguishing detail *because of the logger bug*.
The burst count varying (4 then 2) hints at a non-deterministic/connection-timing cause (favors A),
but that is inference, not proof. The logger fix resolves the ambiguity immediately.

---

## 4. Concrete, minimal fix plan (per issue)

**Issue 1 — Logger erases Errors (do this first; unblocks everything else).**
- File: `backend/src/lib/logger.ts`. Add the Error-normalizing `JSON.stringify` replacer shown in §2
  so `err.message`, `err.stack`, `err.name`, `err.status`, `err.code` are emitted.
- Optional hardening: in `backend/src/index.ts:139`, log the extracted fields explicitly, e.g.
  `logger.error("unhandled error", { status, name: e.name, message: e.message, stack: e.stack })`,
  so the fix is robust even if the logger is swapped later. Keep the generic client response
  (`{ error: "Internal server error" }`) unchanged — do not leak internals to the client.
- No behavior change for users; logs only.

**Issue 2 — Guard the actual throwing handler(s)** (confirm which with the fixed logger before
editing; likely A or B):
- If Candidate A: move the `getSymbolMeta` call in `backend/src/services/portfolio.ts:60` inside the
  existing `try` (fall back to `fallbackMeta(h.symbol)` on failure), and wrap the `prisma.*`
  reads in `getNetWorthHistory` / `getNetWorth` so a transient DB hiccup degrades to cost-basis
  instead of 500. Consider a single shared `PrismaClient` with a small connection pool/timeout note
  for Neon free tier.
- If Candidate B: wrap the `getStats`/`getDailyLesson` service bodies (or the `/stats` and `/daily`
  route handlers in `backend/src/routes/learn.ts:36,46`) so a non-`LearnError` degrades gracefully
  rather than 500-ing a read-only dashboard widget.
- If Candidate D: review the `express-rate-limit` v8 config / `trust proxy` interaction per its
  validation message once it appears in the stack.
- General principle to apply wherever the real error points: on a read-only "display" endpoint hit
  during initial load, a provider/DB gap should degrade (null/empty/fallback), never 500 — this is
  already the pattern in `analytics.ts` and most of the codebase; the fix is to extend it to the one
  path that regressed from it.

Do not widen scope beyond the handler the logger names. The provider layer (Candidate C) needs no
change.

---

## 5. How to verify the fix

1. **Logger fix, locally:** run `npm test` in `backend/` with a unit test that logs
   `{ err: new Error("boom") }` and asserts the parsed line has `err.message === "boom"` and a
   non-empty `err.stack`. Confirm existing tests still pass (the observability commit noted 70
   passing). Run `npm run build` to confirm the type-level change compiles.
2. **In production after redeploy:** reload the page to trigger the burst. The error lines should now
   read `"err":{"name":"...","message":"<real message>","stack":"..."}` instead of `"err":{}`. Read
   `err.message` + the top frame of `err.stack` — that names the exact file/function (confirming A, B,
   or D).
3. **Correlate the request:** `requestLogger` emits one `request` line per call with `path` and
   `requestId` (`backend/src/middleware/requestLogger.ts`). Match the failing `/api/...` path to the
   candidate in §3. (Note: in the pasted logs the `request` lines for the failing calls aren't shown;
   once the 500 message is populated, pair it with its `request` line to see exactly which endpoint
   threw.)
4. **After guarding the handler (Issue 2):** redeploy, reload, and confirm the burst of 500s is gone
   from the logs and the affected endpoint returns 200 with graceful/fallback data. The health probe
   should remain `200 {status:"ok"}` throughout.

---

### Appendix — files read
`backend/src/lib/logger.ts`, `index.ts`, `lib/config.ts`, `lib/prisma.ts`, `lib/validateEnv.ts`,
`middleware/authMiddleware.ts`, `rateLimit.ts`, `requestLogger.ts`,
`routes/market.ts`, `accounts.ts`, `reports.ts`, `learn.ts`, `health.ts`,
`services/providerChain.ts`, `eulerpool.ts`, `finnhub.ts`, `twelvedata.ts`, `marketData.ts`,
`quoteCache.ts`, `historyCache.ts`, `fundamentals.ts`, `analytics.ts`, `portfolio.ts`,
`orderEngine.ts`, `symbols.ts`, `seed.ts`; `prisma/schema.prisma` + migrations;
`frontend/src/App.tsx`, `pages/DashboardPage.tsx`, `api/client.ts`, `hooks/useAccounts.ts`;
`git show 3552e69`.
