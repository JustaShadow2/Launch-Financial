import { config } from "../lib/config";
import { toEulerpoolSymbol, SymbolMetaInfo, AssetType, normalizeSymbol, isCryptoSymbol } from "./symbols";
import { markRateLimited } from "./providerChain";

/**
 * Thin, defensive client for Eulerpool (eulerpool.com).
 *
 * Modeled on finnhub.ts + twelvedata.ts: raw fetch + AbortController 8s
 * timeout, isConfigured() reads config.*, returns null/[] on 429/5xx/non-ok/
 * parse error, and NEVER throws. On a 429 it marks the provider rate-limited
 * via providerChain so the chain skips it during cooldown.
 *
 * No Eulerpool API key is available while this is built, so every assumed
 * response field/param is tagged with `// VERIFY:` and the client simply fails
 * safe to null until the shapes are confirmed against the live API.
 *
 * Assumed auth: Authorization: Bearer <key>.
 * Assumed base: config.eulerpoolBaseUrl (default https://api.eulerpool.com/api/1).
 */

export function isConfigured(): boolean {
  return Boolean(config.eulerpoolApiKey);
}

/**
 * GET `${baseUrl}${path}` with a bearer token and 8s timeout. Returns parsed
 * JSON, or null on 429 (also marking cooldown), any non-ok/5xx, or parse error.
 */
async function getJson(path: string): Promise<any | null> {
  if (!isConfigured()) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${config.eulerpoolBaseUrl}${path}`, {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${config.eulerpoolApiKey}` },
    });
    clearTimeout(timeout);

    if (res.status === 429) {
      markRateLimited("eulerpool");
      return null;
    }
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// ── Tolerant field pickers ───────────────────────────────────────────────────

/** First key present on obj that parses to a finite number, else undefined. */
function pickNum(obj: any, ...keys: string[]): number | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v === null || v === undefined || v === "") continue;
    const n = typeof v === "number" ? v : parseFloat(String(v));
    if (isFinite(n)) return n;
  }
  return undefined;
}

/** First key present on obj that yields a non-empty string, else undefined. */
function pickStr(obj: any, ...keys: string[]): string | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return undefined;
}

// Many APIs wrap the payload in { data: ... } — unwrap if present.
function unwrap(json: any): any {
  if (json && typeof json === "object" && "data" in json) return (json as any).data;
  return json;
}

// ── Quotes ───────────────────────────────────────────────────────────────────

export interface EulerpoolQuote {
  current: number;
  previousClose: number;
}

export async function fetchQuote(symbol: string): Promise<EulerpoolQuote | null> {
  const id = toEulerpoolSymbol(symbol);
  const json = unwrap(await getJson(`/equity/quotes/${encodeURIComponent(id)}`));
  if (!json) return null;
  // VERIFY: confirm Eulerpool field name for current price
  const current = pickNum(json, "close", "price", "last", "c");
  if (current === undefined || current <= 0) return null;
  // VERIFY: confirm Eulerpool field name for previous close
  const previousClose = pickNum(json, "previousClose", "prevClose", "pc") ?? current;
  return { current, previousClose };
}

export interface EulerpoolCryptoQuote {
  price: number;
  previousClose: number;
}

export async function fetchCryptoQuote(symbol: string): Promise<EulerpoolCryptoQuote | null> {
  const id = toEulerpoolSymbol(symbol);
  const json = unwrap(await getJson(`/crypto/quotes/${encodeURIComponent(id)}`));
  if (!json) return null;
  // VERIFY: confirm Eulerpool field name for crypto price
  const price = pickNum(json, "close", "price", "last", "c");
  if (price === undefined || price <= 0) return null;
  // VERIFY: confirm Eulerpool field name for crypto previous close
  const previousClose = pickNum(json, "previousClose", "prevClose", "pc") ?? price;
  return { price, previousClose };
}

// ── Daily series ──────────────────────────────────────────────────────────────

export interface EulerpoolCandle {
  t: number; // epoch ms
  price: number;
}

export async function fetchDailySeries(symbol: string, days: number): Promise<EulerpoolCandle[] | null> {
  const id = toEulerpoolSymbol(symbol);
  const outputsize = Math.min(Math.max(days, 1), 5000);
  // VERIFY: confirm Eulerpool candles query param name (assumed `size`)
  const json = unwrap(await getJson(`/equity/candles/${encodeURIComponent(id)}?size=${outputsize}`));
  // VERIFY: confirm Eulerpool candles payload shape (assumed array or { candles: [...] })
  const rows: any[] = Array.isArray(json) ? json : Array.isArray(json?.candles) ? json.candles : [];
  if (!rows.length) return null;

  const candles: EulerpoolCandle[] = rows
    .map((row) => {
      // VERIFY: confirm Eulerpool candle date + close field names
      const dateStr = pickStr(row, "date", "datetime", "t", "time");
      const t = dateStr ? new Date(dateStr).getTime() : NaN;
      const price = pickNum(row, "close", "c", "price") ?? NaN;
      return { t, price };
    })
    .filter((c) => isFinite(c.t) && isFinite(c.price) && c.price > 0)
    .sort((a, b) => a.t - b.t); // oldest-first for charting

  return candles.length ? candles : null;
}

// ── Symbol search ──────────────────────────────────────────────────────────────

function classifyType(rawType: string | undefined, symbol: string): AssetType {
  if (isCryptoSymbol(symbol)) return "CRYPTO";
  const t = (rawType || "").toLowerCase();
  if (t.includes("etf") || t.includes("etp") || t.includes("fund")) return "ETF";
  return "STOCK";
}

export async function searchSymbols(query: string): Promise<SymbolMetaInfo[]> {
  const q = query.trim();
  if (!q) return [];
  // VERIFY: confirm Eulerpool search query param name (assumed `query`)
  const json = unwrap(await getJson(`/equity/search?query=${encodeURIComponent(q)}`));
  // VERIFY: confirm Eulerpool search payload shape (assumed array or { results: [...] })
  const rows: any[] = Array.isArray(json) ? json : Array.isArray(json?.results) ? json.results : [];
  if (!rows.length) return [];

  const out: SymbolMetaInfo[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    // VERIFY: confirm Eulerpool search symbol + name + type field names
    const rawSym = pickStr(row, "symbol", "ticker");
    if (!rawSym) continue;
    const sym = normalizeSymbol(rawSym);
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push({
      symbol: sym,
      name: pickStr(row, "name", "description") || sym,
      type: classifyType(pickStr(row, "type", "assetType"), sym),
    });
    if (out.length >= 25) break;
  }
  return out;
}

// ── Raw-normalized fundamentals objects (consumed by fundamentals.ts) ─────────
//
// These are LOOSE, provider-shaped objects: numeric fields are number|undefined
// and strings are string|undefined, picked tolerantly from the raw JSON. They
// are an internal contract between eulerpool.ts and fundamentals.ts only;
// fundamentals.ts maps them into its stable typed interfaces and never leaks
// them to routes.

export interface RawProfile {
  name?: string;
  exchange?: string;
  currency?: string;
  country?: string;
  sector?: string;
  industry?: string;
  description?: string;
  website?: string;
  logo?: string;
  marketCap?: number;
  sharesOutstanding?: number;
  employees?: number;
  ipoDate?: string;
}

export async function fetchProfile(symbol: string): Promise<RawProfile | null> {
  const id = toEulerpoolSymbol(symbol);
  const json = unwrap(await getJson(`/equity/profile/${encodeURIComponent(id)}`));
  if (!json) return null;
  return {
    // VERIFY: confirm Eulerpool profile field names
    name: pickStr(json, "name", "companyName"),
    exchange: pickStr(json, "exchange", "exchangeShortName"),
    currency: pickStr(json, "currency"),
    country: pickStr(json, "country"),
    sector: pickStr(json, "sector"),
    industry: pickStr(json, "industry"),
    description: pickStr(json, "description", "longDescription"),
    website: pickStr(json, "website", "url"),
    logo: pickStr(json, "logo", "image"),
    marketCap: pickNum(json, "marketCap", "mktCap"),
    sharesOutstanding: pickNum(json, "sharesOutstanding", "shares"),
    employees: pickNum(json, "employees", "fullTimeEmployees"),
    ipoDate: pickStr(json, "ipoDate", "ipo"),
  };
}

export interface RawFundamentals {
  // Income statement summary
  revenue?: number;
  grossProfit?: number;
  operatingIncome?: number;
  netIncome?: number;
  eps?: number;
  // Balance sheet summary
  totalAssets?: number;
  totalLiabilities?: number;
  totalEquity?: number;
  cash?: number;
  totalDebt?: number;
  // Cash flow summary
  operatingCashFlow?: number;
  freeCashFlow?: number;
  capitalExpenditure?: number;
  // Key metrics / ratios
  peRatio?: number;
  pbRatio?: number;
  dividendYield?: number;
  profitMargin?: number;
  returnOnEquity?: number;
  debtToEquity?: number;
  currency?: string;
  fiscalDate?: string;
}

export async function fetchFundamentals(symbol: string): Promise<RawFundamentals | null> {
  const id = toEulerpoolSymbol(symbol);
  const [incomeJson, balanceJson, cashJson, metricsJson] = await Promise.all([
    getJson(`/equity/incomestatement/${encodeURIComponent(id)}`),
    getJson(`/equity/balancesheet/${encodeURIComponent(id)}`),
    getJson(`/equity/cashflowstatement/${encodeURIComponent(id)}`),
    getJson(`/equity/metrics/${encodeURIComponent(id)}`),
  ]);

  // Statement endpoints may return the latest period as an object or the first
  // element of an array of periods (newest-first).
  const latest = (json: any): any => {
    const d = unwrap(json);
    if (Array.isArray(d)) return d[0] ?? null;
    return d;
  };
  const income = latest(incomeJson);
  const balance = latest(balanceJson);
  const cash = latest(cashJson);
  const metrics = latest(metricsJson);

  if (!income && !balance && !cash && !metrics) return null;

  return {
    // VERIFY: confirm Eulerpool income statement field names
    revenue: pickNum(income, "revenue", "totalRevenue"),
    grossProfit: pickNum(income, "grossProfit"),
    operatingIncome: pickNum(income, "operatingIncome"),
    netIncome: pickNum(income, "netIncome"),
    eps: pickNum(income, "eps", "epsDiluted"),
    // VERIFY: confirm Eulerpool balance sheet field names
    totalAssets: pickNum(balance, "totalAssets"),
    totalLiabilities: pickNum(balance, "totalLiabilities"),
    totalEquity: pickNum(balance, "totalEquity", "totalStockholdersEquity"),
    cash: pickNum(balance, "cashAndCashEquivalents", "cash"),
    totalDebt: pickNum(balance, "totalDebt"),
    // VERIFY: confirm Eulerpool cash flow statement field names
    operatingCashFlow: pickNum(cash, "operatingCashFlow", "netCashProvidedByOperatingActivities"),
    freeCashFlow: pickNum(cash, "freeCashFlow"),
    capitalExpenditure: pickNum(cash, "capitalExpenditure", "capex"),
    // VERIFY: confirm Eulerpool metrics/ratios field names
    peRatio: pickNum(metrics, "peRatio", "pe"),
    pbRatio: pickNum(metrics, "pbRatio", "pb"),
    dividendYield: pickNum(metrics, "dividendYield"),
    profitMargin: pickNum(metrics, "netProfitMargin", "profitMargin"),
    returnOnEquity: pickNum(metrics, "returnOnEquity", "roe"),
    debtToEquity: pickNum(metrics, "debtToEquity"),
    currency: pickStr(income, "reportedCurrency", "currency") || pickStr(balance, "reportedCurrency", "currency"),
    fiscalDate: pickStr(income, "date", "fiscalDate") || pickStr(balance, "date", "fiscalDate"),
  };
}

export interface RawDividend {
  date?: string;
  amount?: number;
  currency?: string;
}

export interface RawDividends {
  dividends: RawDividend[];
}

export async function fetchDividends(symbol: string): Promise<RawDividends | null> {
  const id = toEulerpoolSymbol(symbol);
  const json = unwrap(await getJson(`/equity/dividends/${encodeURIComponent(id)}`));
  // VERIFY: confirm Eulerpool dividends payload shape (assumed array or { dividends: [...] })
  const rows: any[] = Array.isArray(json) ? json : Array.isArray(json?.dividends) ? json.dividends : [];
  if (!rows.length) return null;

  const dividends: RawDividend[] = rows
    .map((row) => ({
      // VERIFY: confirm Eulerpool dividend field names
      date: pickStr(row, "date", "paymentDate", "exDate"),
      amount: pickNum(row, "amount", "dividend", "value"),
      currency: pickStr(row, "currency"),
    }))
    .filter((d) => Boolean(d.date) && d.amount !== undefined);

  return dividends.length ? { dividends } : null;
}

export interface RawAnalystData {
  // Consensus estimates
  estimateEps?: number;
  estimateRevenue?: number;
  estimatePeriod?: string;
  // Price target
  priceTarget?: number;
  priceTargetHigh?: number;
  priceTargetLow?: number;
  // Rating distribution / consensus grade
  ratingBuy?: number;
  ratingHold?: number;
  ratingSell?: number;
  ratingConsensus?: string;
}

export async function fetchAnalystData(symbol: string): Promise<RawAnalystData | null> {
  const id = toEulerpoolSymbol(symbol);
  const [estimatesJson, priceTargetJson, gradesJson] = await Promise.all([
    getJson(`/equity/estimates/${encodeURIComponent(id)}`),
    getJson(`/equity/price-target/${encodeURIComponent(id)}`),
    getJson(`/equity/analyst-grades/${encodeURIComponent(id)}`),
  ]);

  const firstOf = (json: any): any => {
    const d = unwrap(json);
    if (Array.isArray(d)) return d[0] ?? null;
    return d;
  };
  const estimates = firstOf(estimatesJson);
  const priceTarget = unwrap(priceTargetJson);
  const grades = firstOf(gradesJson);

  if (!estimates && !priceTarget && !grades) return null;

  return {
    // VERIFY: confirm Eulerpool estimates field names
    estimateEps: pickNum(estimates, "estimatedEps", "epsEstimate", "eps"),
    estimateRevenue: pickNum(estimates, "estimatedRevenue", "revenueEstimate", "revenue"),
    estimatePeriod: pickStr(estimates, "period", "date", "fiscalDate"),
    // VERIFY: confirm Eulerpool price-target field names
    priceTarget: pickNum(priceTarget, "targetConsensus", "priceTarget", "target"),
    priceTargetHigh: pickNum(priceTarget, "targetHigh", "high"),
    priceTargetLow: pickNum(priceTarget, "targetLow", "low"),
    // VERIFY: confirm Eulerpool analyst-grades field names
    ratingBuy: pickNum(grades, "buy", "strongBuy"),
    ratingHold: pickNum(grades, "hold"),
    ratingSell: pickNum(grades, "sell", "strongSell"),
    ratingConsensus: pickStr(grades, "consensus", "rating"),
  };
}
