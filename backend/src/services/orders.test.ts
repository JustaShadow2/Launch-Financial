import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────────────
// Prisma, trading, market-data and symbols are all mocked so the suite needs no
// DB or network, mirroring trading.test.ts.

const prismaMock = vi.hoisted(() => ({
  account: { findFirst: vi.fn() },
  order: {
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    findUnique: vi.fn(),
  },
}));

vi.mock("../lib/prisma", () => ({ prisma: prismaMock }));

// Real TradeError, stubbed executeBuy/executeSell so we can assert the fill path
// routes money/share movement through trading.ts. Hoisted so the mock factory
// (also hoisted) can reference them before the module-under-test imports them.
const { TradeError, executeBuy, executeSell } = vi.hoisted(() => {
  class TradeError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  }
  return { TradeError, executeBuy: vi.fn(), executeSell: vi.fn() };
});
vi.mock("./trading", () => ({ executeBuy, executeSell, TradeError }));

const { getQuote, getPrice } = vi.hoisted(() => ({ getQuote: vi.fn(), getPrice: vi.fn() }));
vi.mock("./marketData", () => ({ getQuote, getPrice }));

vi.mock("./symbols", () => ({
  normalizeSymbol: (s: string) => s.toUpperCase(),
}));

import {
  evaluateTrigger,
  placeOrder,
  fillOrder,
  cancelOrder,
  expireDayOrders,
  TriggerOrder,
} from "./orders";

function quote(price: number) {
  return { symbol: "AAPL", name: "Test", type: "stock", price, previousClose: price };
}

beforeEach(() => {
  vi.clearAllMocks();
  getQuote.mockResolvedValue(quote(100));
  getPrice.mockResolvedValue(100);
  prismaMock.account.findFirst.mockResolvedValue({ id: "acc1", userId: "user1", cashBalance: 100000 });
  prismaMock.order.create.mockImplementation(async ({ data }: { data: object }) => ({ id: "o1", ...data }));
  prismaMock.order.update.mockImplementation(async ({ data }: { data: object }) => ({ id: "o1", ...data }));
  prismaMock.order.updateMany.mockResolvedValue({ count: 0 });
});

// ── evaluateTrigger: pure state machine ──────────────────────────────────────

describe("evaluateTrigger", () => {
  it("LIMIT BUY fills at limitPrice when price <= limit, else no fill", () => {
    const o: TriggerOrder = { side: "BUY", type: "LIMIT", limitPrice: 50 };
    expect(evaluateTrigger(o, 49)).toEqual({ fill: true, fillPrice: 50 });
    expect(evaluateTrigger(o, 50)).toEqual({ fill: true, fillPrice: 50 }); // epsilon boundary
    expect(evaluateTrigger(o, 51)).toEqual({ fill: false });
  });

  it("LIMIT SELL fills at limitPrice when price >= limit, else no fill", () => {
    const o: TriggerOrder = { side: "SELL", type: "LIMIT", limitPrice: 50 };
    expect(evaluateTrigger(o, 51)).toEqual({ fill: true, fillPrice: 50 });
    expect(evaluateTrigger(o, 50)).toEqual({ fill: true, fillPrice: 50 }); // boundary
    expect(evaluateTrigger(o, 49)).toEqual({ fill: false });
  });

  it("STOP BUY triggers at/above stop and fills at current price", () => {
    const o: TriggerOrder = { side: "BUY", type: "STOP", stopPrice: 50 };
    expect(evaluateTrigger(o, 51)).toEqual({ fill: true, fillPrice: 51 });
    expect(evaluateTrigger(o, 50)).toEqual({ fill: true, fillPrice: 50 }); // boundary
    expect(evaluateTrigger(o, 49)).toEqual({ fill: false });
  });

  it("STOP SELL triggers at/below stop and fills at current price", () => {
    const o: TriggerOrder = { side: "SELL", type: "STOP", stopPrice: 50 };
    expect(evaluateTrigger(o, 49)).toEqual({ fill: true, fillPrice: 49 });
    expect(evaluateTrigger(o, 50)).toEqual({ fill: true, fillPrice: 50 }); // boundary
    expect(evaluateTrigger(o, 51)).toEqual({ fill: false });
  });

  it("STOP_LIMIT BUY arms at stop then fills at limit", () => {
    // stop 50, limit 52: arms when price >= 50, fills when price <= 52 at 52.
    const o: TriggerOrder = { side: "BUY", type: "STOP_LIMIT", stopPrice: 50, limitPrice: 52 };
    expect(evaluateTrigger(o, 49)).toEqual({ fill: false }); // not armed
    expect(evaluateTrigger(o, 51)).toEqual({ fill: true, fillPrice: 52 }); // armed + under limit
    expect(evaluateTrigger(o, 53)).toEqual({ fill: false }); // armed but above limit
  });

  it("STOP_LIMIT SELL arms at stop then fills at limit", () => {
    // stop 50, limit 48: arms when price <= 50, fills when price >= 48 at 48.
    const o: TriggerOrder = { side: "SELL", type: "STOP_LIMIT", stopPrice: 50, limitPrice: 48 };
    expect(evaluateTrigger(o, 51)).toEqual({ fill: false }); // not armed
    expect(evaluateTrigger(o, 49)).toEqual({ fill: true, fillPrice: 48 }); // armed + above limit
    expect(evaluateTrigger(o, 47)).toEqual({ fill: false }); // armed but below limit
  });

  it("TRAILING_STOP SELL ratchets high-water mark on a rising price", () => {
    const o: TriggerOrder = { side: "SELL", type: "TRAILING_STOP", trailAmount: 10, trailWaterMark: 100 };
    // Price rises above the mark -> new water-mark, no fill.
    expect(evaluateTrigger(o, 110)).toEqual({ fill: false, newWaterMark: 110 });
  });

  it("TRAILING_STOP SELL triggers when price falls a trail amount below the mark", () => {
    const o: TriggerOrder = { side: "SELL", type: "TRAILING_STOP", trailAmount: 10, trailWaterMark: 100 };
    expect(evaluateTrigger(o, 95)).toEqual({ fill: false }); // still above trigger (90)
    expect(evaluateTrigger(o, 90)).toEqual({ fill: true, fillPrice: 90 }); // boundary trigger
    expect(evaluateTrigger(o, 85)).toEqual({ fill: true, fillPrice: 85 });
  });

  it("TRAILING_STOP SELL supports a percentage trail distance", () => {
    const o: TriggerOrder = { side: "SELL", type: "TRAILING_STOP", trailPercent: 10, trailWaterMark: 100 };
    // trigger = 100 * (1 - 0.10) = 90
    expect(evaluateTrigger(o, 91)).toEqual({ fill: false });
    expect(evaluateTrigger(o, 90)).toEqual({ fill: true, fillPrice: 90 });
  });

  it("TRAILING_STOP BUY ratchets low-water mark on a falling price", () => {
    const o: TriggerOrder = { side: "BUY", type: "TRAILING_STOP", trailAmount: 10, trailWaterMark: 100 };
    expect(evaluateTrigger(o, 90)).toEqual({ fill: false, newWaterMark: 90 });
  });

  it("TRAILING_STOP BUY triggers when price rises a trail amount above the mark", () => {
    const o: TriggerOrder = { side: "BUY", type: "TRAILING_STOP", trailAmount: 10, trailWaterMark: 100 };
    expect(evaluateTrigger(o, 105)).toEqual({ fill: false }); // below trigger (110)
    expect(evaluateTrigger(o, 110)).toEqual({ fill: true, fillPrice: 110 }); // boundary trigger
    expect(evaluateTrigger(o, 115)).toEqual({ fill: true, fillPrice: 115 });
  });

  it("seeds the water-mark from the current price when none is set", () => {
    const o: TriggerOrder = { side: "SELL", type: "TRAILING_STOP", trailAmount: 10 };
    // No prior mark: mark defaults to current price (100), so 100 is not a new
    // high and 100 > trigger(90) => no fill, no ratchet.
    expect(evaluateTrigger(o, 100)).toEqual({ fill: false });
  });
});

// ── placeOrder: per-type validation ──────────────────────────────────────────

describe("placeOrder validation", () => {
  const base = { accountId: "acc1", userId: "user1", symbol: "AAPL", quantity: 1 };

  it("LIMIT rejects when limitPrice is missing/invalid", async () => {
    await expect(
      placeOrder({ ...base, side: "BUY", type: "LIMIT" } as never)
    ).rejects.toBeInstanceOf(TradeError);
  });

  it("STOP rejects when stopPrice is missing/invalid", async () => {
    await expect(
      placeOrder({ ...base, side: "SELL", type: "STOP" } as never)
    ).rejects.toBeInstanceOf(TradeError);
  });

  it("STOP_LIMIT rejects when a required price field is missing", async () => {
    await expect(
      placeOrder({ ...base, side: "BUY", type: "STOP_LIMIT", stopPrice: 50 } as never)
    ).rejects.toBeInstanceOf(TradeError);
  });

  it("TRAILING_STOP rejects when neither trailAmount nor trailPercent is provided", async () => {
    await expect(
      placeOrder({ ...base, side: "SELL", type: "TRAILING_STOP" } as never)
    ).rejects.toBeInstanceOf(TradeError);
  });

  it("TRAILING_STOP rejects when BOTH trail fields are provided (XOR)", async () => {
    await expect(
      placeOrder({ ...base, side: "SELL", type: "TRAILING_STOP", trailAmount: 5, trailPercent: 5 } as never)
    ).rejects.toBeInstanceOf(TradeError);
  });

  it("MARKET BUY returns an already-FILLED result via executeBuy", async () => {
    executeBuy.mockResolvedValue({ order: { id: "o1", status: "FILLED" }, price: 100, cost: 100 });
    const res = await placeOrder({ ...base, side: "BUY", type: "MARKET" });
    expect(executeBuy).toHaveBeenCalledOnce();
    expect(res).toMatchObject({ order: { status: "FILLED" } });
  });

  it("creates a PENDING LIMIT order and seeds no water-mark", async () => {
    const res: any = await placeOrder({ ...base, side: "BUY", type: "LIMIT", limitPrice: 50 });
    expect(prismaMock.order.create).toHaveBeenCalledOnce();
    expect(res).toMatchObject({ status: "PENDING", type: "LIMIT", limitPrice: 50, trailWaterMark: null });
  });

  it("seeds trailWaterMark from the current price for TRAILING_STOP", async () => {
    getQuote.mockResolvedValue(quote(123));
    const res: any = await placeOrder({ ...base, side: "SELL", type: "TRAILING_STOP", trailAmount: 10 });
    expect(res.trailWaterMark).toBe(123);
  });

  it("404s a resting order for an account the user does not own", async () => {
    prismaMock.account.findFirst.mockResolvedValue(null);
    await expect(
      placeOrder({ ...base, side: "SELL", type: "LIMIT", limitPrice: 50 })
    ).rejects.toMatchObject({ status: 404 });
  });

  it("soft-rejects an obviously-unaffordable resting BUY", async () => {
    prismaMock.account.findFirst.mockResolvedValue({ id: "acc1", userId: "user1", cashBalance: 10 });
    getQuote.mockResolvedValue(quote(100));
    await expect(
      placeOrder({ ...base, side: "BUY", type: "LIMIT", limitPrice: 100, quantity: 5 })
    ).rejects.toBeInstanceOf(TradeError); // 500 > 10
  });
});

// ── fillOrder ─────────────────────────────────────────────────────────────────

describe("fillOrder", () => {
  const order = {
    id: "o1",
    accountId: "acc1",
    account: { userId: "user1" },
    symbol: "AAPL",
    side: "BUY" as const,
    quantity: 2,
  };

  it("fills via executeBuy and marks the order FILLED with price + filledAt", async () => {
    executeBuy.mockResolvedValue({ order: {}, price: 50, cost: 100 });
    const res: any = await fillOrder(order, 50);
    expect(executeBuy).toHaveBeenCalledWith({
      accountId: "acc1",
      userId: "user1",
      symbol: "AAPL",
      quantity: 2,
    });
    expect(res).toMatchObject({ status: "FILLED", filledPrice: 50 });
    expect(res.filledAt).toBeInstanceOf(Date);
  });

  it("fills a SELL via executeSell", async () => {
    executeSell.mockResolvedValue({ order: {}, price: 50, proceeds: 100 });
    await fillOrder({ ...order, side: "SELL" }, 50);
    expect(executeSell).toHaveBeenCalledOnce();
    expect(executeBuy).not.toHaveBeenCalled();
  });

  it("REJECTS (does not throw) when executeBuy throws a TradeError", async () => {
    executeBuy.mockRejectedValue(new TradeError("Insufficient funds", 400));
    const res: any = await fillOrder(order, 50); // must resolve, not reject
    expect(res).toMatchObject({ status: "REJECTED", rejectReason: "Insufficient funds" });
    expect(prismaMock.order.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: { status: "REJECTED", rejectReason: "Insufficient funds" },
    });
  });
});

// ── cancelOrder / expireDayOrders ────────────────────────────────────────────

describe("cancelOrder", () => {
  it("cancels a PENDING order owned by the user", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: "o1",
      status: "PENDING",
      account: { userId: "user1" },
    });
    const res: any = await cancelOrder("o1", "user1");
    expect(res).toMatchObject({ status: "CANCELLED" });
    expect(res.cancelledAt).toBeInstanceOf(Date);
  });

  it("404s when the order belongs to another user", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: "o1",
      status: "PENDING",
      account: { userId: "someone-else" },
    });
    await expect(cancelOrder("o1", "user1")).rejects.toMatchObject({ status: 404 });
  });

  it("404s when the order does not exist", async () => {
    prismaMock.order.findUnique.mockResolvedValue(null);
    await expect(cancelOrder("o1", "user1")).rejects.toMatchObject({ status: 404 });
  });

  it("400s when the order is not PENDING", async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: "o1",
      status: "FILLED",
      account: { userId: "user1" },
    });
    await expect(cancelOrder("o1", "user1")).rejects.toMatchObject({ status: 400 });
  });
});

describe("expireDayOrders", () => {
  it("only touches PENDING DAY orders", async () => {
    prismaMock.order.updateMany.mockResolvedValue({ count: 3 });
    const now = new Date();
    const res = await expireDayOrders(now);
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
      where: { status: "PENDING", timeInForce: "DAY" },
      data: { status: "EXPIRED", expiredAt: now },
    });
    expect(res).toEqual({ count: 3 });
  });
});
