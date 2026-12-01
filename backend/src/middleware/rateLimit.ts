// HTTP rate limiting (H2).
//
// Two limiters, both keyed by client IP:
//   - globalLimiter: a loose network-level guard on all of /api, to stop a
//     single abusive client from burning the shared free-tier provider quota.
//   - authLimiter: a strict guard on the auth-sensitive routes (login,
//     register, forgot-password) to blunt password brute force and account
//     spam. This is an ADDITIONAL network-level guard — the existing
//     app-level forgot-password throttling (per-email) stays in place.
//
// Limits are configurable via env (see lib/config.ts) with safe defaults:
//   global: 300 requests / 15 min / IP
//   auth:    10 requests / 15 min / IP
import rateLimit from "express-rate-limit";
import { config } from "../lib/config";

export const globalLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please slow down and try again shortly." },
});

export const authLimiter = rateLimit({
  windowMs: config.authRateLimitWindowMs,
  max: config.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  // Count only failed auth attempts against the limit so a legitimate,
  // successful login/register does not consume a user's budget.
  skipSuccessfulRequests: true,
  message: { error: "Too many attempts. Please wait a few minutes and try again." },
});
