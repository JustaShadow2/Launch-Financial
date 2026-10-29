import { config } from "../lib/config";
import { normalizeSymbol } from "./symbols";
import {
  isConfigured,
  fetchProfile,
  fetchFundamentals,
  fetchDividends,
  fetchAnalystData,
  RawProfile,
  RawFundamentals,
  RawDividends,
  RawAnalystData,
} from "./eulerpool";

/**
 * Capability service exposing STABLE, typed fundamentals contracts to the rest
 * of the app. It is Eulerpool-only for now: when eulerpool.isConfigured() is
 * false every getter returns null/empty. When configured it calls the
 * eulerpool.ts fetchers, maps the loose raw-normalized objects into the stable
 * interfaces below (never leaking raw provider JSON), and caches each result
 * per-symbol in an in-memory TTL Map (config.fundamentalsCacheMs), copying the
 * freshness-check pattern from historyCache.ts.
 */

// ── Stable typed contracts ────────────────────────────────────────────────────

export interface CompanyProfile {
  symbol: string;
  name: string | null;
  exchange: string | null;
  currency: string | null;
  country: string | null;
  sector: string | null;
  industry: string | null;
  description: string | null;
  website: string | null;
  logo: string | null;
  marketCap: number | null;
  sharesOutstanding: number | null;
  employees: number | null;
  ipoDate: string | null;
}

export interface IncomeStatementSummary {
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  eps: number | null;
}

export interface BalanceSheetSummary {
  totalAssets: number | null;
  totalLiabilities: number | null;
  totalEquity: number | null;
  cash: number | null;
  totalDebt: number | null;
}

export interface CashFlowSummary {
  operatingCashFlow: number | null;
  freeCashFlow: number | null;
  capitalExpenditure: number | null;
}

export interface KeyMetrics {
  peRatio: number | null;
  pbRatio: number | null;
  dividendYield: number | null;
  profitMargin: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null;
}

export interface Fundamentals {
  symbol: string;
  currency: string | null;
  fiscalDate: string | null;
  income: IncomeStatementSummary;
  balance: BalanceSheetSummary;
  cashFlow: CashFlowSummary;
  metrics: KeyMetrics;
}

export interface DividendPayment {
  date: string;
  amount: number;
  currency: string | null;
}

export interface DividendHistory {
  symbol: string;
  dividends: DividendPayment[];
}

export interface AnalystEstimates {
  eps: number | null;
  revenue: number | null;
  period: string | null;
}

export interface AnalystPriceTarget {
  target: number | null;
  high: number | null;
  low: number | null;
}

export interface AnalystGrades {
  buy: number | null;
  hold: number | null;
  sell: number | null;
  consensus: string | null;
}

export interface AnalystData {
  symbol: string;
  estimates: AnalystEstimates;
  priceTarget: AnalystPriceTarget;
  grades: AnalystGrades;
}

// ── Per-symbol TTL caches (freshness pattern from historyCache.ts) ────────────

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

function makeCache<T>() {
  return new Map<string, CacheEntry<T>>();
}

const profileCache = makeCache<CompanyProfile>();
const fundamentalsCache = makeCache<Fundamentals>();
const dividendsCache = makeCache<DividendHistory>();
const analystsCache = makeCache<AnalystData>();

function fresh<T>(entry: CacheEntry<T> | undefined): entry is CacheEntry<T> {
  return Boolean(entry && Date.now() - entry.fetchedAt < config.fundamentalsCacheMs);
}

/** Generic cached getter: serve fresh cache, else fetch+map and store. */
async function cached<T>(
  cache: Map<string, CacheEntry<T>>,
  symbol: string,
  load: (sym: string) => Promise<T | null>
): Promise<T | null> {
  if (!isConfigured()) return null;
  const key = normalizeSymbol(symbol);
  const hit = cache.get(key);
  if (fresh(hit)) return hit.value;

  const value = await load(key);
  if (value === null) return null;
  cache.set(key, { value, fetchedAt: Date.now() });
  return value;
}

const n = (v: number | undefined): number | null => (v === undefined ? null : v);
const s = (v: string | undefined): string | null => (v === undefined ? null : v);

// ── Raw -> typed mappers ───────────────────────────────────────────────────────

function mapProfile(symbol: string, raw: RawProfile): CompanyProfile {
  return {
    symbol,
    name: s(raw.name),
    exchange: s(raw.exchange),
    currency: s(raw.currency),
    country: s(raw.country),
    sector: s(raw.sector),
    industry: s(raw.industry),
    description: s(raw.description),
    website: s(raw.website),
    logo: s(raw.logo),
    marketCap: n(raw.marketCap),
    sharesOutstanding: n(raw.sharesOutstanding),
    employees: n(raw.employees),
    ipoDate: s(raw.ipoDate),
  };
}

function mapFundamentals(symbol: string, raw: RawFundamentals): Fundamentals {
  return {
    symbol,
    currency: s(raw.currency),
    fiscalDate: s(raw.fiscalDate),
    income: {
      revenue: n(raw.revenue),
      grossProfit: n(raw.grossProfit),
      operatingIncome: n(raw.operatingIncome),
      netIncome: n(raw.netIncome),
      eps: n(raw.eps),
    },
    balance: {
      totalAssets: n(raw.totalAssets),
      totalLiabilities: n(raw.totalLiabilities),
      totalEquity: n(raw.totalEquity),
      cash: n(raw.cash),
      totalDebt: n(raw.totalDebt),
    },
    cashFlow: {
      operatingCashFlow: n(raw.operatingCashFlow),
      freeCashFlow: n(raw.freeCashFlow),
      capitalExpenditure: n(raw.capitalExpenditure),
    },
    metrics: {
      peRatio: n(raw.peRatio),
      pbRatio: n(raw.pbRatio),
      dividendYield: n(raw.dividendYield),
      profitMargin: n(raw.profitMargin),
      returnOnEquity: n(raw.returnOnEquity),
      debtToEquity: n(raw.debtToEquity),
    },
  };
}

function mapDividends(symbol: string, raw: RawDividends): DividendHistory {
  const dividends: DividendPayment[] = raw.dividends
    .filter((d) => d.date !== undefined && d.amount !== undefined)
    .map((d) => ({ date: d.date as string, amount: d.amount as number, currency: s(d.currency) }));
  return { symbol, dividends };
}

function mapAnalysts(symbol: string, raw: RawAnalystData): AnalystData {
  return {
    symbol,
    estimates: {
      eps: n(raw.estimateEps),
      revenue: n(raw.estimateRevenue),
      period: s(raw.estimatePeriod),
    },
    priceTarget: {
      target: n(raw.priceTarget),
      high: n(raw.priceTargetHigh),
      low: n(raw.priceTargetLow),
    },
    grades: {
      buy: n(raw.ratingBuy),
      hold: n(raw.ratingHold),
      sell: n(raw.ratingSell),
      consensus: s(raw.ratingConsensus),
    },
  };
}

// ── Public getters ─────────────────────────────────────────────────────────────

export function getProfile(symbol: string): Promise<CompanyProfile | null> {
  return cached(profileCache, symbol, async (sym) => {
    const raw = await fetchProfile(sym);
    return raw ? mapProfile(sym, raw) : null;
  });
}

export function getFundamentals(symbol: string): Promise<Fundamentals | null> {
  return cached(fundamentalsCache, symbol, async (sym) => {
    const raw = await fetchFundamentals(sym);
    return raw ? mapFundamentals(sym, raw) : null;
  });
}

export function getDividends(symbol: string): Promise<DividendHistory | null> {
  return cached(dividendsCache, symbol, async (sym) => {
    const raw = await fetchDividends(sym);
    return raw ? mapDividends(sym, raw) : null;
  });
}

export function getAnalysts(symbol: string): Promise<AnalystData | null> {
  return cached(analystsCache, symbol, async (sym) => {
    const raw = await fetchAnalystData(sym);
    return raw ? mapAnalysts(sym, raw) : null;
  });
}
