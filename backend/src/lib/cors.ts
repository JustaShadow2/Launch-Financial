// H3: CORS origin decision, extracted as a pure function so it can be unit
// tested and so the cors() callback can never throw (a thrown error from the
// origin callback becomes an unhandled 500 and spams the logs).
//
// Fix 1: a disallowed origin is a clean denial (return false) — the cors
// middleware then responds WITHOUT CORS headers and the browser blocks the
// cross-origin response client-side. We never throw.
//
// Fix 2 (single-service production): the production SPA is served same-origin,
// so when CORS_ORIGIN is unset the allowlist is empty. An empty allowlist in
// production means "no cross-origin restriction configured" — we allow the
// request rather than reject it, so the app's own same-origin browser requests
// succeed out of the box. Setting CORS_ORIGIN restores an explicit allowlist:
// listed origins are allowed, everything else is denied cleanly.

export function corsOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[],
  isProd: boolean
): boolean {
  // Same-origin / non-browser requests (curl, server-to-server) send no Origin
  // header — always allow those.
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  // Production with no configured allowlist: single-service same-origin deploy,
  // so permit (no cross-origin restriction was configured). See Fix 2 above.
  if (isProd && allowedOrigins.length === 0) return true;
  // Otherwise deny cleanly — no error, no 500.
  return false;
}
