import { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { isQuoteCacheRunning } from "../services/quoteCache";
import { isOrderEngineRunning } from "../services/orderEngine";
import { isConfigured as finnhubConfigured } from "../services/finnhub";
import { isConfigured as twelveDataConfigured } from "../services/twelvedata";
import { isConfigured as eulerpoolConfigured } from "../services/eulerpool";

/**
 * Readiness probe for GET /api/health. Pings the DB with `SELECT 1`, reads the
 * background engines' run flags and each provider's configured state. Responds
 * 200 when the DB is reachable, 503 otherwise. Backward compatible: always
 * carries a top-level `status`. Never throws out to the error handler (the DB
 * check is guarded), so it is safe to mount directly.
 *
 * Extracted into its own module (rather than living in index.ts) so it can be
 * unit-tested without importing index.ts, which would start the HTTP listener.
 */
export async function healthHandler(_req: Request, res: Response): Promise<void> {
  const providers = {
    finnhub: finnhubConfigured(),
    twelvedata: twelveDataConfigured(),
    eulerpool: eulerpoolConfigured(),
  };
  const engines = {
    quoteEngine: isQuoteCacheRunning(),
    orderEngine: isOrderEngineRunning(),
  };
  const time = new Date().toISOString();

  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({
      status: "ok",
      service: "launch-financial-api",
      time,
      checks: { db: true, ...engines },
      providers,
    });
  } catch {
    // Do not leak the raw DB error to the client.
    res.status(503).json({
      status: "error",
      service: "launch-financial-api",
      time,
      checks: { db: false, ...engines },
      providers,
      detail: "database unreachable",
    });
  }
}
