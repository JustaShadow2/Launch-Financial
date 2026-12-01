import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// ── Mocks ─────────────────────────────────────────────────────────────────────
// Only prisma matters for the probe's two branches; the engine/provider getters
// are cheap pure reads and need no DB or network, matching the other suites.

const prismaMock = vi.hoisted(() => ({ $queryRaw: vi.fn() }));
vi.mock("../lib/prisma", () => ({ prisma: prismaMock }));

vi.mock("../services/quoteCache", () => ({ isQuoteCacheRunning: () => true }));
vi.mock("../services/orderEngine", () => ({ isOrderEngineRunning: () => true }));
vi.mock("../services/finnhub", () => ({ isConfigured: () => false }));
vi.mock("../services/twelvedata", () => ({ isConfigured: () => false }));
vi.mock("../services/eulerpool", () => ({ isConfigured: () => false }));

import { healthHandler } from "./health";

// Minimal Express Response double that records status + json payload.
function makeRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

describe("healthHandler readiness probe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports db:true and HTTP 200 with a status field when the DB is reachable", async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ "?column?": 1 }]);
    const res = makeRes();

    await healthHandler({} as Request, res);

    expect(res.statusCode).toBe(200);
    const body = res.body as { status: string; checks: { db: boolean } };
    expect(body.status).toBe("ok");
    expect(body.checks.db).toBe(true);
  });

  it("reports status:'error', db:false and HTTP 503 when the DB check fails", async () => {
    prismaMock.$queryRaw.mockRejectedValue(new Error("connection refused"));
    const res = makeRes();

    await healthHandler({} as Request, res);

    expect(res.statusCode).toBe(503);
    const body = res.body as { status: string; checks: { db: boolean }; detail: string };
    expect(body.status).toBe("error");
    expect(body.checks.db).toBe(false);
    // Generic detail — the raw DB error is never leaked.
    expect(body.detail).toBe("database unreachable");
  });
});
