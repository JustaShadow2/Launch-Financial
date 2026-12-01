import { Router } from "express";
import { asyncHandler, requireAuth, AuthedRequest } from "../middleware/authMiddleware";
import {
  computeRealizedPnl,
  toCsv,
  CostBasisMethod,
  RealizedPnlOptions,
} from "../services/realizedPnl";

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
