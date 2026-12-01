import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const db: {
  accounts: Array<{
    id: string;
    userId: string;
    holdings: Array<{ symbol: string; quantity: number; avgCost: number }>;
  }>;
} = { accounts: [] };

vi.mock("../lib/prisma", () => ({
  prisma: {
    account: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        db.accounts
          .filter((a) => a.userId === where.userId)
          .map((a) => ({ ...a, holdings: a.holdings.map((h) => ({ ...h })) }))
      ),
    },
  },
}));

const getQuotes = vi.fn();
const getHistory = vi.fn();
vi.mock("./marketData", () => ({
  getQuotes: (...a: unknown[]) => getQuotes(...a),
  getHistory: (...a: unknown[]) => getHistory(...a),
  rangeToDays: (range: string) =>
    ({ "1W": 7, "1M": 30, "3M": 90, "1Y": 365 } as Record<string, number>)[range] || 30,
}));

const getNetWorthHistory = vi.fn();
vi.mock("./portfolio", () => ({
  getNetWorthHistory: (...a: unknown[]) => getNetWorthHistory(...a),
}));

vi.mock("./symbols", () => ({
  getSymbolMeta: vi.fn(async (s: string) => ({ symbol: s, name: s, type: "STOCK" })),
  fallbackMeta: (s: string) => ({ symbol: s, name: s, type: "STOCK" }),
}));

const getDividends = vi.fn();
vi.mock("./fundamentals", () => ({
  getDividends: (...a: unknown[]) => getDividends(...a),
}));

import { computePortfolioAnalytics } from "./analytics";

function quote(symbol: string, price: number, type = "STOCK", change = 0) {
  return { symbol, name: symbol, type, price, change, changePercent: 0 };
}

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.clearAllMocks();
  db.accounts = [];
  getQuotes.mockResolvedValue([]);
  getHistory.mockResolvedValue([]);
  getNetWorthHistory.mockResolvedValue([]);
  getDividends.mockResolvedValue(null);
});

describe("computePortfolioAnalytics — allocation", () => {
  it("weights by assetType and by symbol sum to ~100%", async () => {
    db.accounts = [
      {
        id: "a1",
        userId: "u1",
        holdings: [
          { symbol: "AAPL", quantity: 10, avgCost: 100 }, // 10*150 = 1500 STOCK
          { symbol: "SPY", quantity: 5, avgCost: 200 }, // 5*300 = 1500 ETF
          { symbol: "BTC", quantity: 1, avgCost: 1000 }, // 1*2000 = 2000 CRYPTO
        ],
      },
    ];
    getQuotes.mockResolvedValue([
      quote("AAPL", 150, "STOCK"),
      quote("SPY", 300, "ETF"),
      quote("BTC", 2000, "CRYPTO"),
    ]);

    const r = await computePortfolioAnalytics("u1", {});
    expect(r.totalValue).toBe(5000);

    const symSum = r.allocation.bySymbol.reduce((s, x) => s + x.weight, 0);
    expect(Math.round(symSum)).toBe(100);
    const typeSum = r.allocation.byAssetType.reduce((s, x) => s + x.weight, 0);
    expect(Math.round(typeSum)).toBe(100);

    const types = Object.fromEntries(r.allocation.byAssetType.map((t) => [t.assetType, t.weight]));
    expect(types.STOCK).toBe(30);
    expect(types.ETF).toBe(30);
    expect(types.CRYPTO).toBe(40);
  });
});

describe("computePortfolioAnalytics — concentration", () => {
  it("computes largest, top5 and herfindahl on a known set", async () => {
    db.accounts = [
      {
        id: "a1",
        userId: "u1",
        holdings: [
          { symbol: "AAA", quantity: 60, avgCost: 1 }, // 60%
          { symbol: "BBB", quantity: 40, avgCost: 1 }, // 40%
        ],
      },
    ];
    getQuotes.mockResolvedValue([quote("AAA", 1), quote("BBB", 1)]);

    const r = await computePortfolioAnalytics("u1", {});
    expect(r.concentration.largestPositionPct).toBe(60);
    expect(r.concentration.top5Pct).toBe(100);
    // 0.6^2 + 0.4^2 = 0.52
    expect(r.concentration.herfindahl).toBeCloseTo(0.52, 4);
    expect(r.concentration.interpretation).toContain("Highly concentrated");
  });
});

describe("computePortfolioAnalytics — batching & degradation", () => {
  it("calls getQuotes exactly once (no per-holding N+1)", async () => {
    db.accounts = [
      {
        id: "a1",
        userId: "u1",
        holdings: [
          { symbol: "AAPL", quantity: 1, avgCost: 10 },
          { symbol: "MSFT", quantity: 1, avgCost: 20 },
          { symbol: "GOOG", quantity: 1, avgCost: 30 },
        ],
      },
    ];
    getQuotes.mockResolvedValue([quote("AAPL", 10), quote("MSFT", 20), quote("GOOG", 30)]);

    await computePortfolioAnalytics("u1", {});
    expect(getQuotes).toHaveBeenCalledTimes(1);
    expect(getQuotes.mock.calls[0][0]).toEqual(["AAPL", "MSFT", "GOOG"]);
  });

  it("falls back to avgCost when a quote is missing", async () => {
    db.accounts = [
      {
        id: "a1",
        userId: "u1",
        holdings: [
          { symbol: "AAPL", quantity: 10, avgCost: 100 }, // priced 150
          { symbol: "MSFT", quantity: 5, avgCost: 40 }, // no quote -> 40
        ],
      },
    ];
    getQuotes.mockResolvedValue([quote("AAPL", 150)]); // MSFT omitted

    const r = await computePortfolioAnalytics("u1", {});
    // 10*150 + 5*40 = 1500 + 200 = 1700
    expect(r.totalValue).toBe(1700);
    const msft = r.allocation.bySymbol.find((s) => s.symbol === "MSFT")!;
    expect(msft.marketValue).toBe(200);
  });

  it("returns benchmark null when benchmark history is empty", async () => {
    db.accounts = [
      { id: "a1", userId: "u1", holdings: [{ symbol: "AAPL", quantity: 1, avgCost: 100 }] },
    ];
    getQuotes.mockResolvedValue([quote("AAPL", 150)]);
    const todayIdx = Math.floor(Date.now() / DAY_MS);
    getNetWorthHistory.mockResolvedValue([
      { t: (todayIdx - 1) * DAY_MS, value: 100 },
      { t: todayIdx * DAY_MS, value: 150 },
    ]);
    getHistory.mockResolvedValue([]); // benchmark unavailable

    const r = await computePortfolioAnalytics("u1", { benchmark: "SPY" });
    expect(r.performance.benchmark).toBeNull();
    expect(r.performance.benchmarkSymbol).toBe("SPY");
    // Portfolio curve still returned, indexed to 100 at the start.
    expect(r.performance.portfolio[0].index).toBe(100);
    expect(r.performance.portfolio[1].index).toBe(150);
  });

  it("does not throw on an empty portfolio", async () => {
    db.accounts = [{ id: "a1", userId: "u1", holdings: [] }];
    const r = await computePortfolioAnalytics("u1", {});
    expect(r.totalValue).toBe(0);
    expect(r.allocation.bySymbol).toEqual([]);
    expect(r.concentration.largestPositionPct).toBe(0);
    expect(r.dayChange.amount).toBe(0);
    expect(getQuotes).toHaveBeenCalledTimes(1);
  });
});

describe("computePortfolioAnalytics — dividends", () => {
  it("omits the dividend section when getDividends is null for all symbols", async () => {
    db.accounts = [
      { id: "a1", userId: "u1", holdings: [{ symbol: "AAPL", quantity: 10, avgCost: 100 }] },
    ];
    getQuotes.mockResolvedValue([quote("AAPL", 150)]);
    getDividends.mockResolvedValue(null);

    const r = await computePortfolioAnalytics("u1", {});
    expect(r.dividends).toBeUndefined();
    expect("dividends" in r).toBe(false);
  });

  it("projects trailing-12-month dividends when provider data exists", async () => {
    db.accounts = [
      { id: "a1", userId: "u1", holdings: [{ symbol: "AAPL", quantity: 10, avgCost: 100 }] },
    ];
    getQuotes.mockResolvedValue([quote("AAPL", 150)]);
    const recent = new Date(Date.now() - 30 * DAY_MS).toISOString();
    const stale = new Date(Date.now() - 500 * DAY_MS).toISOString();
    getDividends.mockImplementation(async (sym: string) =>
      sym === "AAPL"
        ? {
            symbol: "AAPL",
            dividends: [
              { date: recent, amount: 0.25, currency: "USD" },
              { date: recent, amount: 0.25, currency: "USD" },
              { date: stale, amount: 1.0, currency: "USD" }, // outside 12mo window
            ],
          }
        : null
    );

    const r = await computePortfolioAnalytics("u1", {});
    expect(r.dividends).toBeDefined();
    // (0.25 + 0.25) per share * 10 shares = 5.00
    expect(r.dividends!.projectedAnnualDividends).toBe(5);
    expect(r.dividends!.holdings[0].symbol).toBe("AAPL");
  });
});
