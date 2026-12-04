import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const db: {
  accounts: Array<{
    id: string;
    userId: string;
    name: string;
    type: string;
    cashBalance: number;
    holdings: Array<{ symbol: string; quantity: number; avgCost: number }>;
  }>;
  transactions: Array<{
    accountId: string;
    type: string;
    symbol: string | null;
    quantity: number | null;
    amount: number;
    createdAt: Date;
  }>;
} = { accounts: [], transactions: [] };

vi.mock("../lib/prisma", () => ({
  prisma: {
    account: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => {
        const a = db.accounts.find((x) => x.id === where.id && x.userId === where.userId);
        return a ? { ...a } : null;
      }),
      findMany: vi.fn(async ({ where, select }: { where: { userId: string }; select?: object }) => {
        const matched = db.accounts.filter((x) => x.userId === where.userId);
        if (select) return matched.map((a) => ({ id: a.id }));
        return matched.map((a) => ({ ...a }));
      }),
    },
    transaction: {
      findMany: vi.fn(async () => db.transactions.map((t) => ({ ...t }))),
    },
  },
}));

const getQuote = vi.fn();
const getHistory = vi.fn();
vi.mock("./marketData", () => ({
  getQuote: (...a: unknown[]) => getQuote(...a),
  getHistory: (...a: unknown[]) => getHistory(...a),
}));

vi.mock("./symbols", () => ({
  getSymbolMeta: vi.fn(async (s: string) => ({ symbol: s, name: s, type: "STOCK" })),
  fallbackMeta: (s: string) => ({ symbol: s, name: s, type: "STOCK" }),
}));

import { prisma } from "../lib/prisma";
import { getSymbolMeta } from "./symbols";
import { getAccountSummary, getNetWorth, getNetWorthHistory } from "./portfolio";

function quote(symbol: string, price: number, change = 0, changePercent = 0) {
  return { symbol, name: symbol, type: "STOCK", price, change, changePercent };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.accounts = [];
  db.transactions = [];
});

describe("getAccountSummary", () => {
  it("computes market value, cost basis and unrealized P/L", async () => {
    db.accounts = [
      {
        id: "acc1",
        userId: "u1",
        name: "Personal",
        type: "PERSONAL",
        cashBalance: 500,
        holdings: [{ symbol: "AAPL", quantity: 10, avgCost: 100 }],
      },
    ];
    getQuote.mockResolvedValue(quote("AAPL", 150, 5, 3.45));

    const s = await getAccountSummary("acc1", "u1");
    expect(s.cashBalance).toBe(500);
    expect(s.investmentsValue).toBe(1500); // 150 * 10
    expect(s.totalValue).toBe(2000); // cash + investments
    expect(s.totalCostBasis).toBe(1000); // 100 * 10
    expect(s.totalUnrealizedPL).toBe(500); // 1500 - 1000
    expect(s.totalUnrealizedPLPercent).toBe(50);
    expect(s.positions[0].dayChange).toBe(50); // 5 * 10
  });

  it("falls back to cost basis when the quote is unavailable", async () => {
    db.accounts = [
      {
        id: "acc1",
        userId: "u1",
        name: "Personal",
        type: "PERSONAL",
        cashBalance: 0,
        holdings: [{ symbol: "AAPL", quantity: 4, avgCost: 25 }],
      },
    ];
    getQuote.mockRejectedValue(new Error("provider down"));

    const s = await getAccountSummary("acc1", "u1");
    expect(s.investmentsValue).toBe(100); // 25 * 4 fallback
    expect(s.totalUnrealizedPL).toBe(0);
  });

  it("degrades to fallback meta + cost basis when the symbol-meta read rejects", async () => {
    db.accounts = [
      {
        id: "acc1",
        userId: "u1",
        name: "Personal",
        type: "PERSONAL",
        cashBalance: 0,
        holdings: [{ symbol: "AAPL", quantity: 4, avgCost: 25 }],
      },
    ];
    // Transient Prisma/Neon rejection reading symbol metadata (Candidate A).
    (getSymbolMeta as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Neon connection dropped")
    );
    getQuote.mockResolvedValue(quote("AAPL", 999)); // would never be reached

    const s = await getAccountSummary("acc1", "u1");
    expect(s.investmentsValue).toBe(100); // 25 * 4 cost-basis fallback, no 500
    expect(s.positions[0].name).toBe("AAPL"); // fallbackMeta
    expect(s.positions[0].type).toBe("STOCK");
  });

  it("still throws 404 when the account is not found", async () => {
    db.accounts = [];
    await expect(getAccountSummary("missing", "u1")).rejects.toMatchObject({ status: 404 });
  });
});

describe("getNetWorth", () => {
  it("sums cash across accounts and holdings at live prices", async () => {
    db.accounts = [
      { id: "a1", userId: "u1", name: "P", type: "PERSONAL", cashBalance: 200, holdings: [{ symbol: "AAPL", quantity: 2, avgCost: 10 }] },
      { id: "a2", userId: "u1", name: "T", type: "TFSA", cashBalance: 300, holdings: [{ symbol: "MSFT", quantity: 1, avgCost: 20 }] },
    ];
    getQuote.mockImplementation(async (sym: string) =>
      sym === "AAPL" ? quote("AAPL", 50) : quote("MSFT", 400)
    );

    const nw = await getNetWorth("u1");
    expect(nw.cash).toBe(500);
    expect(nw.investments).toBe(500); // 2*50 + 1*400
    expect(nw.total).toBe(1000);
  });

  it("degrades to a zeroed net worth when the account read rejects", async () => {
    (prisma.account.findMany as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Neon connection dropped")
    );
    const nw = await getNetWorth("u1");
    expect(nw).toEqual({ cash: 0, investments: 0, total: 0 });
  });
});

describe("getNetWorthHistory", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  it("returns empty when there are no accounts", async () => {
    db.accounts = [];
    expect(await getNetWorthHistory("u1", 7)).toEqual([]);
  });

  it("degrades to an empty history when the ledger read rejects", async () => {
    (prisma.account.findMany as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Neon connection dropped")
    );
    expect(await getNetWorthHistory("u1", 7)).toEqual([]);
  });

  it("reconstructs daily net worth from the ledger", async () => {
    db.accounts = [{ id: "a1", userId: "u1", name: "P", type: "PERSONAL", cashBalance: 0, holdings: [] }];
    const todayIdx = Math.floor(Date.now() / DAY_MS);
    const twoDaysAgo = new Date((todayIdx - 2) * DAY_MS + 1000);
    const oneDayAgo = new Date((todayIdx - 1) * DAY_MS + 1000);
    db.transactions = [
      // deposit 1000 two days ago
      { accountId: "a1", type: "DEPOSIT", symbol: null, quantity: null, amount: 1000, createdAt: twoDaysAgo },
      // buy 5 AAPL @ 100 one day ago => cash 500, shares 5
      { accountId: "a1", type: "BUY", symbol: "AAPL", quantity: 5, amount: -500, createdAt: oneDayAgo },
    ];
    // AAPL priced at 100 on the buy day and 120 today (carry-forward in between).
    getHistory.mockResolvedValue([
      { t: (todayIdx - 1) * DAY_MS, price: 100 },
      { t: todayIdx * DAY_MS, price: 120 },
    ]);
    getQuote.mockResolvedValue(quote("AAPL", 120));

    const hist = await getNetWorthHistory("u1", 3);
    expect(hist).toHaveLength(3);
    // day -2: just cash 1000, no shares yet
    expect(hist[0].value).toBe(1000);
    // day -1: cash 500 + 5 * 100 = 1000
    expect(hist[1].value).toBe(1000);
    // today: cash 500 + 5 * 120 = 1100
    expect(hist[2].value).toBe(1100);
  });
});
