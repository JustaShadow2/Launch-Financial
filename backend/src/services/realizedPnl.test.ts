import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const db: {
  accounts: Array<{ id: string; userId: string }>;
  transactions: Array<{
    accountId: string;
    type: string;
    symbol: string | null;
    quantity: number | null;
    price: number | null;
    amount: number;
    createdAt: Date;
  }>;
} = { accounts: [], transactions: [] };

vi.mock("../lib/prisma", () => ({
  prisma: {
    account: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; id?: string } }) => {
        return db.accounts
          .filter((a) => a.userId === where.userId && (!where.id || a.id === where.id))
          .map((a) => ({ id: a.id }));
      }),
    },
    transaction: {
      findMany: vi.fn(async ({ where }: { where: { accountId: { in: string[] } } }) => {
        const ids = where.accountId.in;
        return db.transactions
          .filter((t) => ids.includes(t.accountId))
          .map((t) => ({ ...t }))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      }),
    },
  },
}));

import { computeRealizedPnl, toCsv } from "./realizedPnl";

let seq = 0;
function tx(
  accountId: string,
  type: string,
  symbol: string | null,
  quantity: number | null,
  price: number | null,
  amount: number,
  date?: Date
) {
  return {
    accountId,
    type,
    symbol,
    quantity,
    price,
    amount,
    createdAt: date ?? new Date(2023, 0, 1, 0, 0, seq++),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  db.accounts = [{ id: "a1", userId: "u1" }];
  db.transactions = [];
});

describe("computeRealizedPnl — average", () => {
  it("computes realized gain across a BUY then partial SELL", async () => {
    db.transactions = [
      tx("a1", "DEPOSIT", null, null, null, 10000),
      tx("a1", "BUY", "AAPL", 10, 100, -1000),
      tx("a1", "SELL", "AAPL", 4, 150, 600),
    ];

    const r = await computeRealizedPnl("u1", { method: "average" });
    expect(r.method).toBe("average");
    expect(r.events).toHaveLength(1);
    const e = r.events[0];
    expect(e.quantity).toBe(4);
    expect(e.proceeds).toBe(600); // 4 * 150
    expect(e.costBasis).toBe(400); // avgCost 100 * 4
    expect(e.realizedPL).toBe(200);
    expect(e.realizedPLPercent).toBe(50);
    expect(r.totalRealizedPL).toBe(200);
  });

  it("uses a blended average across multiple BUYs", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 10, 100, -1000),
      tx("a1", "BUY", "AAPL", 10, 200, -2000), // avg becomes 150
      tx("a1", "SELL", "AAPL", 5, 300, 1500),
    ];
    const r = await computeRealizedPnl("u1", { method: "average" });
    expect(r.events[0].costBasis).toBe(750); // 150 * 5
    expect(r.events[0].realizedPL).toBe(750); // 1500 - 750
  });
});

describe("computeRealizedPnl — fifo", () => {
  it("consumes oldest lots first across multiple lots including a partial lot", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 5, 100, -500),
      tx("a1", "BUY", "AAPL", 5, 200, -1000),
      tx("a1", "SELL", "AAPL", 8, 300, 2400), // 5@100 + 3@200 = 1100 cost basis
    ];
    const r = await computeRealizedPnl("u1", { method: "fifo" });
    expect(r.method).toBe("fifo");
    expect(r.events).toHaveLength(1);
    expect(r.events[0].costBasis).toBe(1100);
    expect(r.events[0].proceeds).toBe(2400);
    expect(r.events[0].realizedPL).toBe(1300);
  });

  it("differs from average when lots have different prices", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 10, 100, -1000),
      tx("a1", "BUY", "AAPL", 10, 300, -3000),
      tx("a1", "SELL", "AAPL", 5, 400, 2000),
    ];
    const fifo = await computeRealizedPnl("u1", { method: "fifo" });
    expect(fifo.events[0].costBasis).toBe(500); // 5 @ 100 (oldest)
    const avg = await computeRealizedPnl("u1", { method: "average" });
    expect(avg.events[0].costBasis).toBe(1000); // 5 @ avg 200
  });
});

describe("computeRealizedPnl — defensive", () => {
  it("handles a SELL with no prior BUY (cost basis 0, no throw)", async () => {
    db.transactions = [tx("a1", "SELL", "AAPL", 3, 50, 150)];
    const r = await computeRealizedPnl("u1", { method: "average" });
    expect(r.events).toHaveLength(1);
    expect(r.events[0].costBasis).toBe(0);
    expect(r.events[0].realizedPL).toBe(150); // orphan proceeds
    expect(r.events[0].realizedPLPercent).toBe(0);
  });

  it("matches only available quantity when a SELL exceeds held shares (fifo)", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 2, 100, -200),
      tx("a1", "SELL", "AAPL", 5, 150, 750), // only 2 shares have basis
    ];
    const r = await computeRealizedPnl("u1", { method: "fifo" });
    expect(r.events[0].costBasis).toBe(200); // 2 @ 100; 3 orphan @ 0
    expect(r.events[0].proceeds).toBe(750);
    expect(r.events[0].realizedPL).toBe(550);
  });

  it("supports fractional shares", async () => {
    db.transactions = [
      tx("a1", "BUY", "BTC", 0.5, 20000, -10000),
      tx("a1", "SELL", "BTC", 0.25, 30000, 7500),
    ];
    const r = await computeRealizedPnl("u1", { method: "average" });
    expect(r.events[0].quantity).toBe(0.25);
    expect(r.events[0].proceeds).toBe(7500);
    expect(r.events[0].costBasis).toBe(5000); // 20000 * 0.25
    expect(r.events[0].realizedPL).toBe(2500);
  });
});

describe("computeRealizedPnl — aggregation", () => {
  it("aggregates byYear and bySymbol and filters by year", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 10, 100, -1000, new Date(Date.UTC(2022, 5, 1))),
      tx("a1", "SELL", "AAPL", 5, 150, 750, new Date(Date.UTC(2022, 6, 1))), // +250, 2022
      tx("a1", "BUY", "MSFT", 10, 50, -500, new Date(Date.UTC(2023, 0, 1))),
      tx("a1", "SELL", "MSFT", 10, 80, 800, new Date(Date.UTC(2023, 1, 1))), // +300, 2023
    ];

    const all = await computeRealizedPnl("u1", { method: "average" });
    expect(all.byYear["2022"].realizedPL).toBe(250);
    expect(all.byYear["2023"].realizedPL).toBe(300);
    expect(all.bySymbol["AAPL"].realizedPL).toBe(250);
    expect(all.bySymbol["MSFT"].realizedPL).toBe(300);
    expect(all.bySymbol["MSFT"].quantity).toBe(10);
    expect(all.totalRealizedPL).toBe(550);

    const only2023 = await computeRealizedPnl("u1", { method: "average", year: 2023 });
    expect(only2023.events).toHaveLength(1);
    expect(only2023.events[0].symbol).toBe("MSFT");
    expect(only2023.totalRealizedPL).toBe(300);
    expect(only2023.bySymbol["AAPL"]).toBeUndefined();
    // byYear keeps full context even when filtered by year.
    expect(only2023.byYear["2022"].realizedPL).toBe(250);
  });

  it("returns an empty report for an account the user does not own", async () => {
    db.transactions = [tx("a1", "SELL", "AAPL", 1, 100, 100)];
    const r = await computeRealizedPnl("u1", { accountId: "someone-else" });
    expect(r.events).toHaveLength(0);
    expect(r.totalRealizedPL).toBe(0);
    expect(r.byYear).toEqual({});
    expect(r.bySymbol).toEqual({});
  });
});

describe("toCsv", () => {
  it("emits a header and one row per event", async () => {
    db.transactions = [
      tx("a1", "BUY", "AAPL", 10, 100, -1000, new Date(Date.UTC(2023, 0, 1))),
      tx("a1", "SELL", "AAPL", 4, 150, 600, new Date(Date.UTC(2023, 0, 2))),
    ];
    const r = await computeRealizedPnl("u1", { method: "average" });
    const csv = toCsv(r.events);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("symbol,date,quantity,proceeds,costBasis,realizedPL,realizedPLPercent");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("AAPL,2023-01-02T00:00:00.000Z,4,600,400,200,50");
  });

  it("quotes and escapes fields containing commas or quotes", () => {
    const csv = toCsv([
      {
        accountId: "a1",
        symbol: 'A,"B',
        date: "2023-01-01T00:00:00.000Z",
        quantity: 1,
        proceeds: 10,
        costBasis: 5,
        realizedPL: 5,
        realizedPLPercent: 100,
        method: "average",
      },
    ]);
    const lines = csv.split("\n");
    expect(lines[1]).toBe('"A,""B",2023-01-01T00:00:00.000Z,1,10,5,5,100');
  });
});
