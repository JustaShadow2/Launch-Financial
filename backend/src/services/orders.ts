import { z } from "zod";
import { prisma } from "../lib/prisma";
import { getQuote, getPrice } from "./marketData";
import { normalizeSymbol } from "./symbols";
import { executeBuy, executeSell, TradeError } from "./trading";

// Re-export TradeError so routes/engine use one 400/404-carrying error type.
// The 400/404 semantics (and the central error handler mapping) are owned by
// trading.ts; we do not redefine them here.
export { TradeError };

// Shared epsilon, matching trading.ts's 1e-9 float-guard style.
const EPS = 1e-9;

export type OrderSide = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT" | "TRAILING_STOP";

/**
 * The minimal order shape the trigger evaluator needs. Kept structural (not the
 * Prisma row type) so `evaluateTrigger` stays pure and trivially unit-testable
 * without a DB or generated client.
 */
export interface TriggerOrder {
  side: OrderSide;
  type: OrderType;
  limitPrice?: number | null;
  stopPrice?: number | null;
  trailAmount?: number | null;
  trailPercent?: number | null;
  trailWaterMark?: number | null;
}

export interface TriggerResult {
  fill: boolean;
  // Price the order fills at when `fill` is true. Fill-price model:
  //   LIMIT            -> fills at limitPrice (price-improvement is banked)
  //   STOP / TRAILING  -> become market on trigger, fill at the current price
  //   STOP_LIMIT       -> arms at stopPrice, then fills at limitPrice
  fillPrice?: number;
  // For TRAILING_STOP: the updated water-mark when the favourable extreme moved
  // (a new high for SELL, a new low for BUY). Caller persists it so the trailing
  // trigger ratchets. Present only when the mark changed; never set on a fill.
  newWaterMark?: number;
}

/**
 * PURE trigger-evaluation state machine. No I/O — given a resting order and the
 * latest polled price, decide whether it fills, at what price, and whether a
 * TRAILING_STOP's water-mark should ratchet.
 *
 * Fill model is discrete-polled-price with no partial fills: an order either
 * fills in full at the modelled fill price or not at all this tick.
 */
export function evaluateTrigger(order: TriggerOrder, price: number): TriggerResult {
  switch (order.type) {
    case "MARKET":
      // Market orders never rest; they fill immediately at placement. Treat a
      // resting MARKET defensively as an immediate fill at current price.
      return { fill: true, fillPrice: price };

    case "LIMIT": {
      const limit = order.limitPrice ?? 0;
      if (order.side === "BUY") {
        // Buy limit fills when the market trades at/below the limit.
        if (price <= limit + EPS) return { fill: true, fillPrice: limit };
      } else {
        // Sell limit fills when the market trades at/above the limit.
        if (price >= limit - EPS) return { fill: true, fillPrice: limit };
      }
      return { fill: false };
    }

    case "STOP": {
      const stop = order.stopPrice ?? 0;
      if (order.side === "BUY") {
        // Buy stop triggers once price rises to/through the stop; fills market.
        if (price >= stop - EPS) return { fill: true, fillPrice: price };
      } else {
        // Sell stop triggers once price falls to/through the stop; fills market.
        if (price <= stop + EPS) return { fill: true, fillPrice: price };
      }
      return { fill: false };
    }

    case "STOP_LIMIT": {
      // Behaves as a STOP to arm, then as a LIMIT to fill. Discrete polling
      // means both conditions are checked on the same tick: once price has
      // reached the stop, it becomes a limit order filling at limitPrice.
      const stop = order.stopPrice ?? 0;
      const limit = order.limitPrice ?? 0;
      if (order.side === "BUY") {
        const armed = price >= stop - EPS; // stop crossed upward
        if (armed && price <= limit + EPS) return { fill: true, fillPrice: limit };
      } else {
        const armed = price <= stop + EPS; // stop crossed downward
        if (armed && price >= limit - EPS) return { fill: true, fillPrice: limit };
      }
      return { fill: false };
    }

    case "TRAILING_STOP": {
      // The trigger distance can be an absolute amount OR a percentage of the
      // water-mark (validation enforces exactly one). On trigger it becomes a
      // market order filling at the current price.
      const mark = order.trailWaterMark ?? price;

      if (order.side === "SELL") {
        // Sell trailing stop tracks the HIGH-water mark; triggers when price
        // falls a trail-distance below it.
        if (price > mark + EPS) {
          // New high — ratchet the mark up, no trigger this tick.
          return { fill: false, newWaterMark: price };
        }
        const trigger =
          order.trailAmount != null
            ? mark - order.trailAmount
            : mark * (1 - (order.trailPercent ?? 0) / 100);
        if (price <= trigger + EPS) return { fill: true, fillPrice: price };
        return { fill: false };
      } else {
        // Buy trailing stop tracks the LOW-water mark; triggers when price
        // rises a trail-distance above it.
        if (price < mark - EPS) {
          // New low — ratchet the mark down, no trigger this tick.
          return { fill: false, newWaterMark: price };
        }
        const trigger =
          order.trailAmount != null
            ? mark + order.trailAmount
            : mark * (1 + (order.trailPercent ?? 0) / 100);
        if (price >= trigger - EPS) return { fill: true, fillPrice: price };
        return { fill: false };
      }
    }

    default:
      return { fill: false };
  }
}

// ── placeOrder ────────────────────────────────────────────────────────────────

// Per-type Zod validation. MARKET needs no price fields; each advanced type
// requires its own positive price field(s). TRAILING_STOP needs exactly one of
// trailAmount / trailPercent (XOR).
const baseFields = {
  accountId: z.string().min(1),
  userId: z.string().min(1),
  symbol: z.string().min(1),
  side: z.enum(["BUY", "SELL"]),
  quantity: z.number().positive("Quantity must be greater than 0"),
  timeInForce: z.enum(["DAY", "GTC"]).default("DAY"),
};

const placeOrderSchema = z
  .discriminatedUnion("type", [
    z.object({ ...baseFields, type: z.literal("MARKET") }),
    z.object({
      ...baseFields,
      type: z.literal("LIMIT"),
      limitPrice: z.number().positive("limitPrice must be greater than 0"),
    }),
    z.object({
      ...baseFields,
      type: z.literal("STOP"),
      stopPrice: z.number().positive("stopPrice must be greater than 0"),
    }),
    z.object({
      ...baseFields,
      type: z.literal("STOP_LIMIT"),
      stopPrice: z.number().positive("stopPrice must be greater than 0"),
      limitPrice: z.number().positive("limitPrice must be greater than 0"),
    }),
    z.object({
      ...baseFields,
      type: z.literal("TRAILING_STOP"),
      trailAmount: z.number().positive().optional(),
      trailPercent: z.number().positive().optional(),
    }),
  ])
  .refine(
    (o) =>
      o.type !== "TRAILING_STOP" ||
      (o.trailAmount != null) !== (o.trailPercent != null),
    { message: "Provide exactly one of trailAmount or trailPercent" }
  );

export type PlaceOrderInput = z.input<typeof placeOrderSchema>;

/**
 * Place an order.
 *
 * MARKET delegates to trading.ts's executeBuy/executeSell and returns their
 * result (keeping the already-FILLED semantics the /trade routes depend on).
 *
 * Advanced types rest as PENDING: we verify account ownership, run a SOFT
 * buying-power check for resting BUYs (reject only obviously-unaffordable
 * orders — the AUTHORITATIVE funds check is the in-transaction guard in
 * trading.ts at fill time), seed a trailing water-mark from the current price,
 * and create the order row.
 */
export async function placeOrder(input: PlaceOrderInput) {
  const parsed = placeOrderSchema.safeParse(input);
  if (!parsed.success) {
    throw new TradeError(parsed.error.issues[0].message, 400);
  }
  const data = parsed.data;
  const symbol = normalizeSymbol(data.symbol);

  if (data.type === "MARKET") {
    if (data.side === "BUY") {
      return executeBuy({
        accountId: data.accountId,
        userId: data.userId,
        symbol,
        quantity: data.quantity,
      });
    }
    return executeSell({
      accountId: data.accountId,
      userId: data.userId,
      symbol,
      quantity: data.quantity,
    });
  }

  // Advanced (resting) order: verify ownership first (TradeError 404).
  const account = await prisma.account.findFirst({
    where: { id: data.accountId, userId: data.userId },
  });
  if (!account) throw new TradeError("Account not found", 404);

  // A current quote validates the symbol and seeds trailing water-marks / the
  // soft BUY affordability check.
  const quote = await getQuote(symbol);
  const price = quote.price;

  if (data.side === "BUY") {
    // SOFT buying-power check: reject resting buys that the account plainly
    // cannot afford at the current price. This is advisory only — the binding
    // check is trading.ts's conditional in-transaction debit at fill time, so
    // we do not reserve cash or add a reservation column.
    const estCost = data.quantity * price;
    if (estCost > account.cashBalance + 1e-9) {
      throw new TradeError(
        `Insufficient funds. Estimated cost $${estCost.toFixed(2)} exceeds cash balance $${account.cashBalance.toFixed(2)}`
      );
    }
  }

  const trailWaterMark = data.type === "TRAILING_STOP" ? price : null;

  const order = await prisma.order.create({
    data: {
      accountId: data.accountId,
      symbol,
      side: data.side,
      type: data.type,
      quantity: data.quantity,
      status: "PENDING",
      timeInForce: data.timeInForce,
      limitPrice: "limitPrice" in data ? data.limitPrice : null,
      stopPrice: "stopPrice" in data ? data.stopPrice : null,
      trailAmount: "trailAmount" in data ? data.trailAmount ?? null : null,
      trailPercent: "trailPercent" in data ? data.trailPercent ?? null : null,
      trailWaterMark,
    },
  });

  return order;
}

// ── fillOrder ─────────────────────────────────────────────────────────────────

/** The fields fillOrder needs from a persisted order row. */
export interface FillableOrder {
  id: string;
  accountId: string;
  account: { userId: string };
  symbol: string;
  side: OrderSide;
  quantity: number;
}

/**
 * Fill a triggered order through trading.ts's hardened transactional path.
 *
 * Money/share movement goes through executeBuy/executeSell, whose
 * conditional-write guard (updateMany/deleteMany with gte guards inside
 * $transaction) makes overspend/oversell impossible even if two ticks race —
 * no new check-then-act path is introduced here.
 *
 * On a TradeError (e.g. the account ran out of cash since placement) we mark
 * the order REJECTED and return; we never throw out of fillOrder, so a single
 * bad order can't crash the matching engine.
 */
export async function fillOrder(order: FillableOrder, price: number) {
  const trade = {
    accountId: order.accountId,
    userId: order.account.userId,
    symbol: order.symbol,
    quantity: order.quantity,
  };
  try {
    if (order.side === "BUY") {
      await executeBuy(trade);
    } else {
      await executeSell(trade);
    }
    return prisma.order.update({
      where: { id: order.id },
      data: { status: "FILLED", filledPrice: price, filledAt: new Date() },
    });
  } catch (e) {
    if (e instanceof TradeError) {
      return prisma.order.update({
        where: { id: order.id },
        data: { status: "REJECTED", rejectReason: e.message },
      });
    }
    // Non-trade errors (unexpected) are swallowed to keep the engine alive;
    // record them on the order so operators can see a failure occurred.
    return prisma.order.update({
      where: { id: order.id },
      data: { status: "REJECTED", rejectReason: (e as Error).message },
    });
  }
}

// ── cancelOrder / expireDayOrders ───────────────────────────────────────────

/**
 * Cancel a resting order. Owner-scoped (404 if the order doesn't exist or
 * belongs to another user) and only PENDING orders can be cancelled (400
 * otherwise).
 */
export async function cancelOrder(orderId: string, userId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { account: true },
  });
  if (!order || order.account.userId !== userId) {
    throw new TradeError("Order not found", 404);
  }
  if (order.status !== "PENDING") {
    throw new TradeError(`Cannot cancel an order in status ${order.status}`, 400);
  }
  return prisma.order.update({
    where: { id: orderId },
    data: { status: "CANCELLED", cancelledAt: new Date() },
  });
}

/**
 * Expire all resting DAY orders at the trading-day boundary. The engine calls
 * this when it crosses into a new UTC trading day; GTC orders are untouched.
 */
export async function expireDayOrders(now: Date = new Date()) {
  return prisma.order.updateMany({
    where: { status: "PENDING", timeInForce: "DAY" },
    data: { status: "EXPIRED", expiredAt: now },
  });
}

// Note: getPrice is re-used by the engine/tests to resolve a current price for
// a symbol; kept imported here so the service module owns the price access.
export { getPrice };
