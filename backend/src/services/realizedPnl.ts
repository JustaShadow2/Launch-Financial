import { prisma } from "../lib/prisma";

// Round money to cents (same convention as services/trading.ts and
// routes/accounts.ts). Quantities can be fractional.
function money(n: number): number {
  return Math.round(n * 100) / 100;
}

// Round a percentage to 2 dp (mirrors portfolio.ts round()).
function round(n: number, dp = 2): number {
  const f = Math.pow(10, dp);
  return Math.round(n * f) / f;
}

// Treat residual quantities at or below this as zero (portfolio.ts convention).
const EPSILON = 1e-9;

export type CostBasisMethod = "average" | "fifo";

export interface RealizedEvent {
  accountId: string;
  symbol: string;
  date: string; // ISO from the SELL transaction's createdAt
  quantity: number;
  proceeds: number;
  costBasis: number;
  realizedPL: number;
  realizedPLPercent: number;
  method: CostBasisMethod;
}

export interface RealizedAggregate {
  realizedPL: number;
  proceeds: number;
  costBasis: number;
}

export interface SymbolAggregate extends RealizedAggregate {
  quantity: number;
}

export interface RealizedPnlReport {
  method: CostBasisMethod;
  totalRealizedPL: number;
  byYear: Record<string, RealizedAggregate>;
  bySymbol: Record<string, SymbolAggregate>;
  events: RealizedEvent[];
}

export interface RealizedPnlOptions {
  accountId?: string;
  year?: number;
  method?: CostBasisMethod;
}

/**
 * Compute realized P&L purely from the Transaction ledger — no schema change.
 *
 * For each (accountId, symbol) we walk BUY/SELL rows oldest-first and emit one
 * event per SELL. AVERAGE tracks a running quantity and average cost (the same
 * formula services/trading.ts executeBuy uses); FIFO consumes the oldest BUY
 * lots first. DEPOSIT/WITHDRAWAL rows are skipped. The walk never throws: a
 * SELL with insufficient prior BUY lots matches only the available quantity and
 * treats the unmatched portion with a cost basis of 0.
 */
export async function computeRealizedPnl(
  userId: string,
  opts: RealizedPnlOptions = {}
): Promise<RealizedPnlReport> {
  const method: CostBasisMethod = opts.method === "fifo" ? "fifo" : "average";

  // Authz: only the caller's accounts. If an accountId is given but not owned
  // (or doesn't exist), findMany returns nothing and we yield an empty report
  // rather than leaking another user's data.
  const accounts = await prisma.account.findMany({
    where: { userId, ...(opts.accountId ? { id: opts.accountId } : {}) },
    select: { id: true },
  });
  const accountIds = accounts.map((a) => a.id);

  const emptyReport: RealizedPnlReport = {
    method,
    totalRealizedPL: 0,
    byYear: {},
    bySymbol: {},
    events: [],
  };
  if (accountIds.length === 0) return emptyReport;

  const txns = await prisma.transaction.findMany({
    where: { accountId: { in: accountIds } },
    orderBy: { createdAt: "asc" },
  });

  // Group BUY/SELL rows per (accountId, symbol), preserving the asc order.
  const groups = new Map<
    string,
    Array<{
      type: string;
      symbol: string;
      quantity: number;
      price: number;
      createdAt: Date;
    }>
  >();
  for (const t of txns) {
    if (t.type !== "BUY" && t.type !== "SELL") continue; // skip DEPOSIT/WITHDRAWAL
    if (!t.symbol || t.quantity == null || t.price == null) continue;
    const key = `${t.accountId}\u0000${t.symbol}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({
      type: t.type,
      symbol: t.symbol,
      quantity: t.quantity,
      price: t.price,
      createdAt: t.createdAt,
    });
  }

  const allEvents: RealizedEvent[] = [];
  for (const [key, rows] of groups) {
    const accountId = key.split("\u0000")[0];
    walkLedger(accountId, rows, method, allEvents);
  }

  // Keep events in chronological order across all symbols/accounts.
  allEvents.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  // byYear is computed over the FULL event set (for complete context),
  // independent of the ?year filter. bySymbol, totalRealizedPL and events all
  // reflect the (optionally) year-filtered set.
  const byYear: Record<string, RealizedAggregate> = {};
  for (const e of allEvents) {
    const y = new Date(e.date).getUTCFullYear().toString();
    const agg = byYear[y] ?? { realizedPL: 0, proceeds: 0, costBasis: 0 };
    agg.realizedPL = money(agg.realizedPL + e.realizedPL);
    agg.proceeds = money(agg.proceeds + e.proceeds);
    agg.costBasis = money(agg.costBasis + e.costBasis);
    byYear[y] = agg;
  }

  const events =
    opts.year != null
      ? allEvents.filter((e) => new Date(e.date).getUTCFullYear() === opts.year)
      : allEvents;

  const bySymbol: Record<string, SymbolAggregate> = {};
  let totalRealizedPL = 0;
  for (const e of events) {
    totalRealizedPL = money(totalRealizedPL + e.realizedPL);
    const agg = bySymbol[e.symbol] ?? { realizedPL: 0, proceeds: 0, costBasis: 0, quantity: 0 };
    agg.realizedPL = money(agg.realizedPL + e.realizedPL);
    agg.proceeds = money(agg.proceeds + e.proceeds);
    agg.costBasis = money(agg.costBasis + e.costBasis);
    agg.quantity = round(agg.quantity + e.quantity, 6);
    bySymbol[e.symbol] = agg;
  }

  return { method, totalRealizedPL, byYear, bySymbol, events };
}

// Walk one (accountId, symbol) series chronologically, pushing a realized event
// per SELL into `out`.
function walkLedger(
  accountId: string,
  rows: Array<{ type: string; symbol: string; quantity: number; price: number; createdAt: Date }>,
  method: CostBasisMethod,
  out: RealizedEvent[]
): void {
  if (method === "average") {
    let qty = 0;
    let avgCost = 0;
    for (const r of rows) {
      if (r.type === "BUY") {
        const newQty = qty + r.quantity;
        // Same average-cost formula as services/trading.ts executeBuy.
        avgCost = newQty > 0 ? (avgCost * qty + r.price * r.quantity) / newQty : 0;
        qty = newQty;
      } else {
        // SELL: matched portion uses avgCost; any quantity beyond what we hold
        // is an orphan with cost basis 0 (never throw).
        const matched = Math.min(r.quantity, Math.max(qty, 0));
        const costBasis = avgCost * matched; // orphan portion contributes 0
        out.push(makeEvent(accountId, r, costBasis, method));
        qty = qty - r.quantity;
        if (qty <= EPSILON) qty = 0;
      }
    }
  } else {
    // FIFO: consume oldest lots first across multiple/partial lots.
    const lots: Array<{ qty: number; price: number }> = [];
    for (const r of rows) {
      if (r.type === "BUY") {
        lots.push({ qty: r.quantity, price: r.price });
      } else {
        let remaining = r.quantity;
        let costBasis = 0;
        while (remaining > EPSILON && lots.length > 0) {
          const lot = lots[0];
          const take = Math.min(remaining, lot.qty);
          costBasis += take * lot.price;
          lot.qty -= take;
          remaining -= take;
          if (lot.qty <= EPSILON) lots.shift();
        }
        // Any `remaining` here is an orphan sell with cost basis 0.
        out.push(makeEvent(accountId, r, costBasis, method));
      }
    }
  }
}

function makeEvent(
  accountId: string,
  r: { symbol: string; quantity: number; price: number; createdAt: Date },
  costBasisRaw: number,
  method: CostBasisMethod
): RealizedEvent {
  const proceeds = money(r.quantity * r.price);
  const costBasis = money(costBasisRaw);
  const realizedPL = money(proceeds - costBasis);
  const realizedPLPercent = costBasis ? round((realizedPL / costBasis) * 100) : 0;
  return {
    accountId,
    symbol: r.symbol,
    date: r.createdAt.toISOString(),
    quantity: round(r.quantity, 6),
    proceeds,
    costBasis,
    realizedPL,
    realizedPLPercent,
    method,
  };
}

// Serialize realized events to CSV. Any field containing a comma, quote or
// newline is wrapped in double quotes with embedded quotes doubled (RFC 4180).
export function toCsv(events: RealizedEvent[]): string {
  const header = "symbol,date,quantity,proceeds,costBasis,realizedPL,realizedPLPercent";
  const lines = events.map((e) =>
    [
      e.symbol,
      e.date,
      e.quantity,
      e.proceeds,
      e.costBasis,
      e.realizedPL,
      e.realizedPLPercent,
    ]
      .map((v) => escapeCsv(String(v)))
      .join(",")
  );
  return [header, ...lines].join("\n");
}

function escapeCsv(field: string): string {
  if (/[",\n]/.test(field)) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}
