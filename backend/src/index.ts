import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import path from "path";
import fs from "fs";
import { config } from "./lib/config";
import { validateEnv } from "./lib/validateEnv";
import { logger } from "./lib/logger";
import { requestLogger } from "./middleware/requestLogger";
import { healthHandler } from "./routes/health";
import { authRouter } from "./routes/auth";
import { accountsRouter } from "./routes/accounts";
import { marketRouter } from "./routes/market";
import { tradeRouter } from "./routes/trade";
import { watchlistRouter } from "./routes/watchlist";
import { learnRouter } from "./routes/learn";
import { coachRouter } from "./routes/coach";
import { reportsRouter } from "./routes/reports";
import { startQuoteCache } from "./services/quoteCache";
import { startOrderEngine } from "./services/orderEngine";
import { globalLimiter, authLimiter } from "./middleware/rateLimit";
import { corsOriginAllowed } from "./lib/cors";

// H1: fail fast on an insecure/missing production environment before we bind.
validateEnv();

const isProd = process.env.NODE_ENV === "production";

const app = express();

// We run behind Render's proxy in production; trust it so express-rate-limit
// keys on the real client IP (X-Forwarded-For) rather than the proxy's.
if (isProd) app.set("trust proxy", 1);

// H4: security headers (helmet). CSP is configured to be compatible with the
// SPA and Recharts: Recharts renders inline SVG/CSS so 'unsafe-inline' styles
// are required; scripts stay locked to 'self' (no inline scripts needed by the
// Vite build). connect-src allows same-origin API/XHR. In dev we additionally
// allow the Vite dev server (ws for HMR). CSP can be relaxed via CSP_MODE
// (on | report-only | off); the other headers (HSTS, nosniff, frameguard)
// always apply.
const cspDirectives = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  // Recharts/inline component styles need 'unsafe-inline' for CSS.
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", "data:", "blob:"],
  fontSrc: ["'self'", "data:"],
  connectSrc: isProd ? ["'self'"] : ["'self'", "ws:", "http://localhost:5173"],
  objectSrc: ["'none'"],
  frameAncestors: ["'self'"],
} as const;

app.use(
  helmet({
    contentSecurityPolicy:
      config.cspMode === "off"
        ? false
        : {
            useDefaults: true,
            directives: cspDirectives as unknown as Record<string, string[]>,
            reportOnly: config.cspMode === "report-only",
          },
  })
);

// H3: lock CORS. Production SPA is served same-origin (no CORS needed), so we
// only enable cross-origin access for explicitly configured origins. In dev we
// allow the Vite dev server origin so localhost:5173 -> localhost:4137 works.
const configuredOrigins = config.corsOrigin
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const allowedOrigins = isProd ? configuredOrigins : [...configuredOrigins, "http://localhost:5173"];

app.use(
  cors({
    origin(origin, callback) {
      // Delegate to the pure decision helper, which NEVER throws: a disallowed
      // origin is a clean denial (false -> no CORS headers, browser blocks it),
      // not an Error (which would surface as an unhandled 500). See lib/cors.ts
      // for the same-origin production fallback behaviour.
      callback(null, corsOriginAllowed(origin, allowedOrigins, isProd));
    },
  })
);

app.use(express.json());

// One structured log line per HTTP request (with a request id). Mounted before
// the routers so it captures every API call; it never alters the response.
app.use(requestLogger);

// H2: loose global limiter across the whole API surface.
app.use("/api", globalLimiter);

app.get("/api/health", healthHandler);

// Strict limiter on the auth-sensitive endpoints (login, register,
// forgot-password) layered in front of the auth router.
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", authLimiter);
app.use("/api/auth/forgot-password", authLimiter);
app.use("/api/auth", authRouter);
app.use("/api/accounts", accountsRouter);
app.use("/api/market", marketRouter);
app.use("/api/trade", tradeRouter);
app.use("/api/watchlist", watchlistRouter);
app.use("/api/learn", learnRouter);
app.use("/api/coach", coachRouter);
app.use("/api/reports", reportsRouter);

// In production, serve the built frontend (single-service deploy). The Vite
// dev server handles this in development, so this is a no-op unless
// SERVE_STATIC_DIR points at a real frontend/dist build.
const staticDir = config.serveStaticDir;
if (staticDir && fs.existsSync(path.join(staticDir, "index.html"))) {
  app.use(express.static(staticDir));

  // SPA fallback: any non-API GET returns index.html so client routing works.
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(staticDir, "index.html"));
  });
  logger.info("[web] Serving frontend from static dir", { staticDir });
}

// 404 (API routes and, in dev, everything)
app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Central error handler (M1). Intentional 4xx errors (TradeError, Zod
// validation, UnknownSymbolError, etc.) carry a client-safe message and keep
// it. For 5xx we log the full error server-side but return a fixed generic
// message so internal/schema/connection details never reach the client.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err as Error & { status?: number };
  const status = e.status || 500;
  if (status >= 500) {
    logger.error("unhandled error", { err: e, status, message: e.message });
    return res.status(status).json({ error: "Internal server error" });
  }
  res.status(status).json({ error: e.message || "Request failed" });
});

app.listen(config.port, () => {
  logger.info("API listening", { port: config.port });
  // Begin refreshing real quotes in the background (no-op without an API key).
  startQuoteCache();
  // Start the OMS order-matching engine, which reuses the warm quote cache to
  // match resting orders. Like quoteCache, its state is per-process/in-memory —
  // fine for the single-instance Render deploy (resting orders live in the DB).
  startOrderEngine();
});
