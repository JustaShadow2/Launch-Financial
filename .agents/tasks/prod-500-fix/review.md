# Review — prod-500-fix (branch fix/prod-500-errors)

**Verdict: APPROVED**

## Scope checked
Diff `main...HEAD`: 7 files, all in-scope — `backend/src/lib/logger.ts`,
`backend/src/index.ts`, `backend/src/routes/learn.ts`,
`backend/src/services/portfolio.ts`, `backend/src/services/learning.ts`
(adds the `defaultStats` helper FIX 3 needs), plus `logger.test.ts` and
`portfolio.test.ts`. No frontend, schema, dependency, provider-chain,
rate-limit/trust-proxy, or `.env` changes.

## FIX 1 — logger Error serialization
- `logger.ts`: `errorReplacer` passed as the `JSON.stringify` replacer in `emit`.
  Unwraps any `Error` value (incl. nested, since a replacer runs per key) to
  `{ name, message, stack, status, code }`; `status`/`code` read defensively via
  a cast, undefined-safe. Single-line output and `RANK[level] < threshold()`
  level gating unchanged. No call-site changes.
- `index.ts:139`: 5xx still returns the generic body `{ error: "Internal server error" }`;
  4xx passthrough and status codes unchanged. The added `message: e.message`
  field is server-side log only, no client leak (M1 preserved).
- `logger.test.ts`: asserts `{ err: new Error("boom") }` yields parsed
  `err.message === "boom"`, `err.name === "Error"`, and a non-empty string
  `err.stack`; also asserts sibling/non-Error fields (`status`, `path`, nested
  `meta`) serialize normally. Meets the required test assertion.

## FIX 2 — portfolio graceful degradation
- `getAccountSummary`: `getSymbolMeta` read moved inside the `try` that guards
  `getQuote`, seeded from `fallbackMeta(h.symbol)`; a meta/quote failure keeps
  fallback-meta + cost-basis values and logs via `logger.warn` with `symbol`
  context. Errors are logged, not swallowed silently.
- The 404 "Account not found" throw (status 404) is untouched and still fires
  before the holdings loop. 4xx behavior preserved.
- `getNetWorth` / `getNetWorthHistory`: Prisma reads wrapped in try/catch;
  on failure they log via `logger.error` with context and return best-effort
  data (`{ cash:0, investments:0, total:0 }` / `[]`).
- Note (not a blocker): the top-level `prisma.account.findFirst` in
  `getAccountSummary` remains unguarded, so a DB failure on that specific read
  still 500s. The task scoped FIX 2 to the `getSymbolMeta` read plus
  net-worth/history, and a 404 must still propagate from that read, so guarding
  it is out of the approved scope.

## FIX 3 — learn dashboard widgets
- `GET /stats` and `GET /daily` wrap the service call; `LearnError` is rethrown
  as its intended 4xx (`res.status(e.status)`), non-LearnError throws are logged
  via `logger.error` with `userId` context and return a same-shape default
  (`defaultStats()` / `{ lesson: null }`), not an error body.
- `defaultStats()` is typed `: LearnStats` and mirrors every field of
  `getStats`'s return (same keys, real `SKILL_GROUPS` at 0%, `TOTAL_LESSONS`,
  `levelForXp(0)`); response shape matches success. Typecheck exit 0 confirms
  the shape.

## Constraints
Generic 5xx message, 4xx passthrough/status codes, and response shapes
preserved; no API-contract or frontend changes; no new deps or schema edits;
provider chain and rate-limit/trust-proxy untouched.

## Verification (from commit 9f3919f, not re-run)
- prisma generate: OK (exit 0)
- backend typecheck (tsc --noEmit): exit 0
- backend build: exit 0
- frontend build: exit 0
- npm test --workspace backend: 77 passed (70 existing + 3 logger + 4 portfolio)

No blockers found.
