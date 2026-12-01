import dotenv from "dotenv";

dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || "4137", 10),
  jwtSecret: process.env.JWT_SECRET || "insecure-dev-secret",
  jwtExpiresIn: "7d" as const,
  finnhubApiKey: process.env.FINNHUB_API_KEY || "",
  twelveDataApiKey: process.env.TWELVE_DATA_API_KEY || "",
  // Eulerpool (additional fundamentals/quotes provider). No key => fail safe to null.
  eulerpoolApiKey: process.env.EULERPOOL_API_KEY || "",
  eulerpoolBaseUrl: process.env.EULERPOOL_BASE_URL || "https://api.eulerpool.com/api/1",
  // How long a provider stays in cooldown after a 429 before we retry it.
  providerCooldownMs: parseInt(process.env.PROVIDER_COOLDOWN_MS || "60000", 10),
  // How long fundamentals (profile/statements/dividends/analysts) are cached.
  fundamentalsCacheMs: parseInt(process.env.FUNDAMENTALS_CACHE_MS || "3600000", 10),
  quoteRefreshMs: parseInt(process.env.QUOTE_REFRESH_MS || "15000", 10),
  // Crypto quotes refresh less often to respect Twelve Data's 8 req/min free tier.
  cryptoRefreshMs: parseInt(process.env.CRYPTO_REFRESH_MS || "30000", 10),
  // Order-matching engine (OMS). How often the background loop scans resting
  // PENDING orders and evaluates triggers against the warm quote cache.
  orderEngineIntervalMs: parseInt(process.env.ORDER_ENGINE_INTERVAL_MS || "5000", 10),
  // When true, non-crypto (equity/ETF) resting orders only evaluate during the
  // simplified UTC equity session; crypto always evaluates 24/7. Set to false
  // to evaluate equities around the clock (e.g. for testing).
  orderEngineMarketHoursOnly: (process.env.ORDER_ENGINE_MARKET_HOURS_ONLY || "true") === "true",
  // How long real historical series are cached before refetching.
  historyCacheMs: parseInt(process.env.HISTORY_CACHE_MS || "3600000", 10),
  // CORS (H3). Allowed browser origin(s) for cross-origin API calls. In the
  // single-service production deploy the SPA is served same-origin so no entry
  // is required. Accepts a comma-separated list. Falls back to APP_ORIGIN.
  corsOrigin: process.env.CORS_ORIGIN || process.env.APP_ORIGIN || "",
  // Rate limiting (H2). Windows in ms; max = requests per window per IP.
  // Global limiter guards all of /api; the stricter auth limiter guards
  // login/register/forgot-password against brute force and account spam.
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || "900000", 10),
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX || "300", 10),
  authRateLimitWindowMs: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS || "900000", 10),
  authRateLimitMax: parseInt(process.env.AUTH_RATE_LIMIT_MAX || "10", 10),
  // Content-Security-Policy mode (H4): "on" enables the SPA-compatible CSP,
  // "report-only" sends it as report-only (does not block), "off" disables CSP
  // while keeping the other helmet headers (HSTS, nosniff, frame options).
  cspMode: (process.env.CSP_MODE || "on") as "on" | "report-only" | "off",
  // In production the backend also serves the built frontend as static files.
  // Set to the absolute path of frontend/dist. Empty in dev (Vite serves it).
  serveStaticDir: process.env.SERVE_STATIC_DIR || "",
  // Email (password-reset OTP) via Resend. If RESEND_API_KEY is unset, OTP
  // codes are logged to the server console instead (dev fallback).
  resendApiKey: process.env.RESEND_API_KEY || "",
  emailFrom: process.env.EMAIL_FROM || "Launch Financial <onboarding@resend.dev>",
  // Public app name used in email copy.
  appName: "Launch Financial",
  // Default benchmark symbol for portfolio analytics (equity-curve comparison).
  analyticsBenchmark: process.env.ANALYTICS_BENCHMARK || "SPY",
  // Groq LLM (learning coach chatbot). Same setup as the AI-Chef project:
  // GROQ_API_KEY env var + the llama-3.3-70b-versatile model. If unset, the
  // coach endpoint returns a clear "unavailable" message.
  groqApiKey: process.env.GROQ_API_KEY || "",
  // Optional override. If empty, the coach discovers an available chat model
  // from Groq's /models endpoint at runtime (recommended — model IDs get
  // deprecated over time). Set this only to pin a specific model.
  groqModel: process.env.GROQ_MODEL || "",
  // Logger threshold (observability). Accepts error|warn|info; messages below
  // the threshold are dropped. Defaults to info.
  logLevel: process.env.LOG_LEVEL || "info",
};
