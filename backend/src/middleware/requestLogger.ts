import { randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import { logger } from "../lib/logger";

/**
 * HTTP request-logging middleware. Reads an incoming x-request-id header (or
 * generates one), stashes it on res.locals.requestId, echoes it back as a
 * response header, and logs exactly one structured line when the response
 * finishes. It never alters the response body or status.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers["x-request-id"];
  const requestId = (Array.isArray(incoming) ? incoming[0] : incoming) || randomUUID();
  res.locals.requestId = requestId;
  res.setHeader("x-request-id", requestId);

  const start = Date.now();
  res.on("finish", () => {
    logger.info("request", {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - start,
      requestId,
    });
  });

  next();
}
