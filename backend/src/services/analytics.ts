import { prisma } from "../lib/prisma";
import { config } from "../lib/config";
import { getQuotes, getHistory, rangeToDays } from "./marketData";
import { getNetWorthHistory } from "./portfolio";
import { fallbackMeta, getSymbolMeta, AssetType } from "./symbols";
import { getDividends } from "./fundamentals";

/**
 * Portfolio analytics, computed from current holdings + the ledger. Everything
 * here degrades gracefully: a missing quote falls back to cost basis, an
 * unavailable benchmark yields benchmark: null, and the (Eulerpool-backed)
 * dividend section is omitted entirely when no provider data is available. No
 * path throws on a provider gap.
 */

// Money to cents (same convention as portfolio.ts / trading.ts).
function money(n: number): number {
  return Math.round(n * 100) / 100;
}

function round(n: number, dp = 2): number {
  const f = Math.pow(10, dp);
  return Math.round(n * f) / f;
}

export interface AllocationSlice {
  symbol: string;
  weight: number; // percent of total invested (0..100)
  marketValue: number;
}

export interface AssetTypeSlice {
  assetType: string; // STOCK | ETF | CRYPTO
  weight: number; // percent of total invested (0..100)
  marketValue: number;
}

export interface Concentration {
  largestPositionPct: number;
  top5Pct: number;
  herfindahl: number; // 0..1 (sum of weight fractions squared)
  interpretation: string;
}

export interface DayChange {
  amount: number;
  percent: number;
}

export interface IndexPoint {
  t: number; // epoch ms
  index: number; // indexed to 100 at the start of the overlapping range
}

export interface Performance {
  portfolio: IndexPoint[];
  benchmark: IndexPoint[] | null;
  benchmarkSymbol: string;
}

export interface DividendHolding {
  symbol: string;
  annualDividendPerShare: number;
  quantity: number;
  projectedAnnual: number;
}

export interface DividendProjection {
  projectedAnnualDividends: number;
  holdings: DividendHolding[];
}

export interface PortfolioAnalytics {
  totalValue: number;
  allocation: {
    byAssetType: AssetTypeSlice[];
    bySymbol: AllocationSlice[];
  };
  concentration: Concentration;
  dayChange: DayChange;
  performance: Performance;
  dividends?: DividendProjection;
}

export interface AnalyticsOptions {
  benchmark?: string;
  range?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function computePortfolioAnalytics(
  userId: string,
  opts: AnalyticsOptions = {}
): Promise<PortfolioAnalytics> {
  const benchmarkSymbol = (opts.benchmark || config.analyticsBenchmark).toUpperCase();
  const range = (opts.range || "1M").toUpperCase();

  const accounts = await prisma.account.findMany({
    where: { userId },
    include: { holdings: true },
  });

  // Aggregate quantity per symbol across all accounts.
  const qtyBySymbol = new Map<string, number>();
  const avgCostBySymbol = new Map<string, { cost: number; qty: number }>();
  for (const acc of accounts) {
    for (const h of acc.holdings) {
      qtyBySymbol.set(h.symbol, (qtyBySymbol.get(h.symbol) ?? 0) + h.quantity);
      const acc2 = avgCostBySymbol.get(h.symbol) ?? { cost: 0, qty: 0 };
      acc2.cost += h.avgCost * h.quantity;
      acc2.qty += h.quantity;
      avgCostBySymbol.set(h.symbol, acc2);
    }
  }
  const uniqueSymbols = Array.from(qtyBySymbol.keys()).filter(
    (s) => (qtyBySymbol.get(s) ?? 0) > 1e-9
  );

  // BATCH: one getQuotes call for all holdings (never per-holding).
  const quotes = await getQuotes(uniqueSymbols);
  const quoteBySymbol = new Map(quotes.map((q) => [q.symbol, q]));

  // Per-symbol market value, asset type and day change.
  const bySymbol: AllocationSlice[] = [];
  const marketValueBySymbol = new Map<string, number>();
  const assetTypeBySymbol = new Map<string, string>();
  let dayChangeAmount = 0;
  let total = 0;

  for (const sym of uniqueSymbols) {
    const qty = qtyBySymbol.get(sym)!;
    const quote = quoteBySymbol.get(sym);
    // Fall back to blended avg cost when the quote didn't resolve.
    const fallback = avgCostBySymbol.get(sym);
    const avgCost = fallback && fallback.qty > 0 ? fallback.cost / fallback.qty : 0;
    const price = quote ? quote.price : avgCost;
    const marketValue = money(price * qty);
    marketValueBySymbol.set(sym, marketValue);
    total += marketValue;

    const assetType = quote?.type || (await resolveAssetType(sym));
    assetTypeBySymbol.set(sym, assetType);

    if (quote) dayChangeAmount += quote.change * qty;
  }
  total = money(total);

  // Allocation by symbol.
  for (const sym of uniqueSymbols) {
    const marketValue = marketValueBySymbol.get(sym)!;
    bySymbol.push({
      symbol: sym,
      marketValue,
      weight: total > 0 ? round((marketValue / total) * 100) : 0,
    });
  }
  bySymbol.sort((a, b) => b.marketValue - a.marketValue);

  // Allocation by asset type.
  const typeTotals = new Map<string, number>();
  for (const sym of uniqueSymbols) {
    const at = assetTypeBySymbol.get(sym)!;
    typeTotals.set(at, (typeTotals.get(at) ?? 0) + marketValueBySymbol.get(sym)!);
  }
  const byAssetType: AssetTypeSlice[] = Array.from(typeTotals.entries())
    .map(([assetType, mv]) => ({
      assetType,
      marketValue: money(mv),
      weight: total > 0 ? round((mv / total) * 100) : 0,
    }))
    .sort((a, b) => b.marketValue - a.marketValue);

  const concentration = computeConcentration(bySymbol, total);

  // Day change: dollar figure from quote.change*qty; percent vs the prior
  // total (total - dayChange). Zeroed gracefully when nothing resolved.
  const dayChange: DayChange = {
    amount: money(dayChangeAmount),
    percent: (() => {
      const prior = total - dayChangeAmount;
      return prior > 1e-9 ? round((dayChangeAmount / prior) * 100) : 0;
    })(),
  };

  const performance = await computePerformance(userId, benchmarkSymbol, range);

  const dividends = await computeDividends(uniqueSymbols, qtyBySymbol);

  const result: PortfolioAnalytics = {
    totalValue: total,
    allocation: { byAssetType, bySymbol },
    concentration,
    dayChange,
    performance,
  };
  if (dividends) result.dividends = dividends;
  return result;
}

async function resolveAssetType(symbol: string): Promise<AssetType> {
  const meta = (await getSymbolMeta(symbol).catch(() => null)) ?? fallbackMeta(symbol);
  return meta.type;
}

function computeConcentration(bySymbol: AllocationSlice[], total: number): Concentration {
  if (total <= 1e-9 || bySymbol.length === 0) {
    return {
      largestPositionPct: 0,
      top5Pct: 0,
      herfindahl: 0,
      interpretation: "No holdings to analyze yet.",
    };
  }

  const fractions = bySymbol.map((s) => s.marketValue / total);
  const largestPositionPct = round(fractions[0] * 100);
  const top5Pct = round(
    fractions.slice(0, 5).reduce((s, f) => s + f, 0) * 100
  );
  const herfindahl = round(
    fractions.reduce((s, f) => s + f * f, 0),
    4
  );

  let interpretation: string;
  if (herfindahl >= 0.5 || largestPositionPct >= 50) {
    interpretation = "Highly concentrated — one position dominates your portfolio.";
  } else if (herfindahl >= 0.25 || largestPositionPct >= 30) {
    interpretation = "Moderately concentrated — a few positions carry most of the risk.";
  } else {
    interpretation = "Well diversified across your holdings.";
  }

  return { largestPositionPct, top5Pct, herfindahl, interpretation };
}

/**
 * Portfolio equity curve vs a buy-and-hold benchmark, both indexed to 100 over
 * their overlapping date range. Never throws: if the benchmark history is
 * empty/unavailable, benchmark is null and the portfolio curve is still
 * returned.
 */
async function computePerformance(
  userId: string,
  benchmarkSymbol: string,
  range: string
): Promise<Performance> {
  const days = rangeToDays(range);

  let portfolioHistory: Array<{ t: number; value: number }> = [];
  try {
    portfolioHistory = await getNetWorthHistory(userId, days);
  } catch {
    portfolioHistory = [];
  }

  let benchmarkCandles: Array<{ t: number; price: number }> = [];
  try {
    benchmarkCandles = await getHistory(benchmarkSymbol, days);
  } catch {
    benchmarkCandles = [];
  }

  const portfolioIndex = indexSeries(portfolioHistory.map((p) => ({ t: p.t, v: p.value })));

  if (!benchmarkCandles || benchmarkCandles.length === 0) {
    return { portfolio: portfolioIndex, benchmark: null, benchmarkSymbol };
  }

  // Restrict both series to their overlapping day range before indexing so the
  // comparison starts from a shared baseline.
  const benchDays = new Set(benchmarkCandles.map((c) => Math.floor(c.t / DAY_MS)));
  const portDays = new Set(portfolioHistory.map((p) => Math.floor(p.t / DAY_MS)));
  const haveOverlap = [...benchDays].some((d) => portDays.has(d));

  if (haveOverlap && portfolioHistory.length > 0) {
    const startDay = Math.max(
      Math.min(...benchmarkCandles.map((c) => Math.floor(c.t / DAY_MS))),
      Math.min(...portfolioHistory.map((p) => Math.floor(p.t / DAY_MS)))
    );
    const port = portfolioHistory
      .filter((p) => Math.floor(p.t / DAY_MS) >= startDay)
      .map((p) => ({ t: p.t, v: p.value }));
    const bench = benchmarkCandles
      .filter((c) => Math.floor(c.t / DAY_MS) >= startDay)
      .map((c) => ({ t: c.t, v: c.price }));
    return {
      portfolio: indexSeries(port),
      benchmark: indexSeries(bench),
      benchmarkSymbol,
    };
  }

  return {
    portfolio: portfolioIndex,
    benchmark: indexSeries(benchmarkCandles.map((c) => ({ t: c.t, v: c.price }))),
    benchmarkSymbol,
  };
}

// Normalize a {t, v} series to an index starting at 100 on its first non-zero
// value. Returns [] for empty input.
function indexSeries(series: Array<{ t: number; v: number }>): IndexPoint[] {
  if (series.length === 0) return [];
  const base = series.find((p) => p.v > 1e-9)?.v ?? 0;
  if (base <= 1e-9) return series.map((p) => ({ t: p.t, index: 100 }));
  return series.map((p) => ({ t: p.t, index: round((p.v / base) * 100) }));
}

/**
 * Trailing-12-month dividend projection. For each held symbol we sum the last
 * 12 months of dividend-per-share from Eulerpool and multiply by held quantity.
 * Returns undefined (section omitted) when getDividends is null for every
 * symbol — e.g. Eulerpool unconfigured. A single failing call is swallowed.
 */
async function computeDividends(
  symbols: string[],
  qtyBySymbol: Map<string, number>
): Promise<DividendProjection | undefined> {
  const now = Date.now();
  const twelveMonthsAgo = now - 365 * DAY_MS;

  const holdings: DividendHolding[] = [];
  let anyResolved = false;

  for (const sym of symbols) {
    let history = null;
    try {
      history = await getDividends(sym);
    } catch {
      history = null;
    }
    if (!history) continue;
    anyResolved = true;

    const annualPerShare = history.dividends
      .filter((d) => {
        const t = new Date(d.date).getTime();
        return Number.isFinite(t) && t >= twelveMonthsAgo && t <= now;
      })
      .reduce((s, d) => s + (Number.isFinite(d.amount) ? d.amount : 0), 0);

    if (annualPerShare <= 0) continue;
    const qty = qtyBySymbol.get(sym) ?? 0;
    holdings.push({
      symbol: sym,
      annualDividendPerShare: round(annualPerShare, 4),
      quantity: round(qty, 6),
      projectedAnnual: money(annualPerShare * qty),
    });
  }

  if (!anyResolved) return undefined;

  holdings.sort((a, b) => b.projectedAnnual - a.projectedAnnual);
  const projectedAnnualDividends = money(
    holdings.reduce((s, h) => s + h.projectedAnnual, 0)
  );
  return { projectedAnnualDividends, holdings };
}
