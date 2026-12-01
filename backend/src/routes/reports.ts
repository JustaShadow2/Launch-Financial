import { Router } from "express";
import { asyncHandler, requireAuth, AuthedRequest } from "../middleware/authMiddleware";
import {
  computeRealizedPnl,
  toCsv,
  CostBasisMethod,
  RealizedPnlOptions,
} from "../services/realizedPnl";
import { computePortfolioAnalytics } from "../services/analytics";
import { config } from "../lib/config";

export const reportsRouter = Router();

reportsRouter.use(requireAuth);

const VALID_METHODS: readonly CostBasisMethod[] = ["average", "fifo"] as const;

// Parse accountId/year/method from the query into report options. Unknown
// methods fall back to the default ('average'); a non-numeric year is ignored.
function parseOptions(query: AuthedRequest["query"]): RealizedPnlOptions {
  const accountId = typeof query.accountId === "string" ? query.accountId : undefined;

  const methodRaw = typeof query.method === "string" ? query.method.toLowerCase() : "average";
  const method: CostBasisMethod = (VALID_METHODS as readonly string[]).includes(methodRaw)
    ? (methodRaw as CostBasisMethod)
    : "average";

  let year: number | undefined;
  if (query.year != null) {
    const n = Number(query.year);
    if (Number.isFinite(n)) year = Math.trunc(n);
  }

  return { accountId, year, method };
}

// GET /api/reports/realized-pnl?accountId=&year=&method=average|fifo
reportsRouter.get(
  "/realized-pnl",
  asyncHandler(async (req: AuthedRequest, res) => {
    const report = await computeRealizedPnl(req.userId!, parseOptions(req.query));
    res.json(report);
  })
);

// GET /api/reports/realized-pnl.csv — same options; downloads a CSV of events.
reportsRouter.get(
  "/realized-pnl.csv",
  asyncHandler(async (req: AuthedRequest, res) => {
    const opts = parseOptions(req.query);
    const report = await computeRealizedPnl(req.userId!, opts);
    const suffix = opts.year != null ? String(opts.year) : "all";
    res
      .type("text/csv")
      .setHeader("Content-Disposition", `attachment; filename="realized-pnl-${suffix}.csv"`);
    res.send(toCsv(report.events));
  })
);

// GET /api/reports/analytics?benchmark=&range=1W|1M|3M|1Y
// Portfolio analytics: allocation, concentration, day change, and an
// equity-curve-vs-benchmark comparison (plus an optional dividend projection).
reportsRouter.get(
  "/analytics",
  asyncHandler(async (req: AuthedRequest, res) => {
    const benchmark =
      typeof req.query.benchmark === "string" && req.query.benchmark.trim()
        ? req.query.benchmark.trim()
        : config.analyticsBenchmark;
    const range = typeof req.query.range === "string" ? req.query.range : "1M";
    const analytics = await computePortfolioAnalytics(req.userId!, { benchmark, range });
    res.json(analytics);
  })
);
