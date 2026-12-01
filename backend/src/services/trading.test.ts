import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────────────
// A single mutable in-memory store the mocked Prisma client reads/writes, so we
// can assert on the resulting balances/quantities after a trade.

interface AccountRow {
  id: string;
  userId: string;
  cashBalance: number;
}
interface HoldingRow {
  id: string;
  accountId: string;
  symbol: string;
  quantity: number;
  avgCost: number;
}

const store: {
  account: AccountRow | null;
  holding: HoldingRow | null;
} = { account: null, holding: null };

// The mocked `tx` passed to $transaction. updateMany/deleteMany honour the
// conditional where-clauses so we can simulate a stale read / 0-row update.
const tx = {
  account: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      store.account && store.account.id === where.id ? { ...store.account } : null
    ),
    update: vi.fn(async ({ data }: { data: { cashBalance: number } }) => {
      if (store.account) store.account.cashBalance = data.cashBalance;
      return store.account;
    }),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; cashBalance?: { gte: number } };
        data: { cashBalance: number };
      }) => {
        if (
          store.account &&
          store.account.id === where.id &&
          (where.cashBalance == null || store.account.cashBalance >= where.cashBalance.gte)
        ) {
          store.account.cashBalance = data.cashBalance;
          return { count: 1 };
        }
        return { count: 0 };
      }
    ),
  },
  holding: {
    findUnique: vi.fn(async () => (store.holding ? { ...store.holding } : null)),
    create: vi.fn(async ({ data }: { data: Omit<HoldingRow, "id"> }) => {
      store.holding = { id: "h-new", ...data };
      return store.holding;
    }),
    update: vi.fn(
      async ({ data }: { data: { quantity: number; avgCost?: number } }) => {
        if (store.holding) {
          store.holding.quantity = data.quantity;
          if (data.avgCost != null) store.holding.avgCost = data.avgCost;
        }
        return store.holding;
      }
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; quantity?: { gte: number } };
        data: { quantity: number };
      }) => {
        if (
          store.holding &&
          store.holding.id === where.id &&
          (where.quantity == null || store.holding.quantity >= where.quantity.gte)
        ) {
          store.holding.quantity = data.quantity;
          return { count: 1 };
        }
        return { count: 0 };
      }
    ),
    deleteMany: vi.fn(
      async ({ where }: { where: { id: string; quantity?: { gte: number } } }) => {
        if (
          store.holding &&
          store.holding.id === where.id &&
          (where.quantity == null || store.holding.quantity >= where.quantity.gte)
        ) {
          store.holding = null;
          return { count: 1 };
        }
        return { count: 0 };
      }
    ),
  },
  transaction: { create: vi.fn(async () => ({})) },
  order: { create: vi.fn(async ({ data }: { data: object }) => ({ id: "o1", ...data })) },
};

vi.mock("../lib/prisma", () => ({
  prisma: {
    // Ownership check reads the account once before the transaction.
    account: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        store.account && store.account.id === where.id && store.account.userId === where.userId
          ? { ...store.account }
          : null
      ),
    },
    $transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  },
}));

const getQuote = vi.fn();
vi.mock("./marketData", () => ({
  getQuote: (...args: unknown[]) => getQuote(...args),
  UnknownSymbolError: class UnknownSymbolError extends Error {},
}));

vi.mock("./symbols", () => ({
  normalizeSymbol: (s: string) => s.toUpperCase(),
}));

import { executeBuy, executeSell, TradeError } from "./trading";

function quote(price: number) {
  return { price, change: 0, changePercent: 0, name: "Test", type: "stock" };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.account = { id: "acc1", userId: "user1", cashBalance: 1000 };
  store.holding = null;
  getQuote.mockResolvedValue(quote(100));
});

describe("executeBuy", () => {
  const base = { accountId: "acc1", userId: "user1", symbol: "AAPL" };

  it("buys with sufficient funds and debits cash", async () => {
    const res = await executeBuy({ ...base, quantity: 5 }); // 5 * 100 = 500
    expect(res.cost).toBe(500);
    expect(store.account!.cashBalance).toBe(500);
    expect(store.holding).toMatchObject({ symbol: "AAPL", quantity: 5, avgCost: 100 });
  });

  it("supports fractional shares", async () => {
    getQuote.mockResolvedValue(quote(200));
    const res = await executeBuy({ ...base, quantity: 2.5 }); // 500
    expect(res.cost).toBe(500);
    expect(store.account!.cashBalance).toBe(500);
    expect(store.holding!.quantity).toBe(2.5);
  });

  it("rejects insufficient funds (pre-check path)", async () => {
    await expect(executeBuy({ ...base, quantity: 11 })).rejects.toBeInstanceOf(TradeError); // 1100 > 1000
    expect(store.account!.cashBalance).toBe(1000); // unchanged
  });

  it("updates average cost when adding to a position", async () => {
    store.holding = { id: "h1", accountId: "acc1", symbol: "AAPL", quantity: 10, avgCost: 50 };
    getQuote.mockResolvedValue(quote(100));
    await executeBuy({ ...base, quantity: 10 }); // cost 1000, exactly affordable
    // new avg = (50*10 + 100*10) / 20 = 75
    expect(store.holding!.quantity).toBe(20);
    expect(store.holding!.avgCost).toBe(75);
  });

  it("rejects when a concurrent buy drained the balance (0-row guard)", async () => {
    // The freshly-read balance passes the check (1000 >= 500), but simulate a
    // concurrent buy having emptied the account right before the conditional
    // debit by zeroing the row after the in-tx read.
    tx.account.findUnique.mockImplementationOnce(async () => ({ ...store.account! }));
    const original = tx.account.updateMany.getMockImplementation()!;
    tx.account.updateMany.mockImplementationOnce(async (args) => {
      store.account!.cashBalance = 0; // concurrent overspend happened
      return original(args);
    });
    await expect(executeBuy({ ...base, quantity: 5 })).rejects.toBeInstanceOf(TradeError);
  });
});

describe("executeSell", () => {
  const base = { accountId: "acc1", userId: "user1", symbol: "AAPL" };

  beforeEach(() => {
    store.holding = { id: "h1", accountId: "acc1", symbol: "AAPL", quantity: 10, avgCost: 50 };
  });

  it("sells part of a position, reducing quantity and crediting cash", async () => {
    getQuote.mockResolvedValue(quote(120));
    const res = await executeSell({ ...base, quantity: 4 }); // proceeds 480
    expect(res.proceeds).toBe(480);
    expect(store.holding!.quantity).toBe(6);
    expect(store.account!.cashBalance).toBe(1480);
  });

  it("deletes the holding when selling the full position", async () => {
    await executeSell({ ...base, quantity: 10 });
    expect(store.holding).toBeNull();
  });

  it("rejects selling more shares than held", async () => {
    await expect(executeSell({ ...base, quantity: 11 })).rejects.toBeInstanceOf(TradeError);
    expect(store.holding!.quantity).toBe(10); // unchanged
  });

  it("rejects when a concurrent sell took the shares (0-row guard)", async () => {
    // In-tx read sees 10 shares (passes the check), but a concurrent sell
    // reduces the row below the needed quantity before the conditional update.
    const original = tx.holding.updateMany.getMockImplementation()!;
    tx.holding.updateMany.mockImplementationOnce(async (args) => {
      store.holding!.quantity = 1; // concurrent sell drained it
      return original(args);
    });
    await expect(executeSell({ ...base, quantity: 5 })).rejects.toBeInstanceOf(TradeError);
  });
});
