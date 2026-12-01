import { prisma } from "../lib/prisma";
import { config } from "../lib/config";
import { getPrice } from "./marketData";
import { evaluateTrigger, fillOrder, expireDayOrders, OrderSide, OrderType } from "./orders";
import { isCryptoSymbol, normalizeSymbol } from "./symbols";
import { logger } from "../lib/logger";

/**
 * Background order-matching engine (OMS).
 *
 * Mirrors quoteCache's "start a loop" pattern: startOrderEngine() kicks an
 * initial tick then runs tick() on a setInterval. Each tick loads resting
 * PENDING orders, fetches AT MOST ONE price per unique symbol from the warm
 * quote cache (never one call per order — this keeps us inside the free
 * provider tiers), and runs the pure trigger evaluator from orders.ts against
 * each order. Fills go through fillOrder, which routes money/share movement
 * through trading.ts's hardened conditional-write path (so the engine never
 * reintroduces a check-then-act race).
 *
 * Like quoteCache, engine state (the started/running flags) is per-process and
 * in-memory. That's fine for the single-instance Render deploy: there is only
 * one process so there is only one engine, and resting orders live in the DB so
 * nothing is lost on restart. A multi-instance deploy would need a shared lock.
 *
 * Resilience: every per-order and per-symbol step is wrapped in try/catch so a
 * single bad symbol or provider error cannot halt the loop, and a re-entrancy
 * guard ensures ticks never overlap.
 */

// The minimal order shape the engine needs. The account relation is included
// in the findMany so fillOrder can read order.account.userId.
interface EngineOrder {
  id: string;
  accountId: string;
  account: { userId: string };
  symbol: string;
  side: string;
  type: string;
  quantity: number;
  limitPrice: number | null;
  stopPrice: number | null;
  trailAmount: number | null;
  trailPercent: number | null;
  trailWaterMark: number | null;
}

// Module-level guards, matching quoteCache's `started` pattern.
let started = false;
// Re-entrancy guard: true while a tick is in flight so overlapping ticks (a
// slow tick outlasting the interval) are skipped rather than stacking up.
let running = false;
// The last UTC trading day (YYYY-MM-DD) we ran DAY-order expiry for, so we only
// expire once per day boundary.
let lastExpiredDay: string | null = null;

/** Cheap readiness getter for the /api/health probe. */
export function isOrderEngineRunning(): boolean {
  return started;
}

/**
 * Simplified UTC equity-market-hours heuristic.
 *
 * Deliberate simplification: US cash session is ~13:30–20:00 UTC (09:30–16:00
 * ET during standard time), Monday–Friday. There is NO holiday calendar, NO
 * half-day handling, and NO DST adjustment — this is a best-effort gate for a
 * simulated-investing app, not an exchange-grade calendar. Crypto bypasses this
 * entirely and evaluates 24/7.
 */
export function isEquityMarketOpen(now: Date): boolean {
  const day = now.getUTCDay(); // 0 = Sunday, 6 = Saturday
  if (day === 0 || day === 6) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const open = 13 * 60 + 30; // 13:30 UTC
  const close = 20 * 60; // 20:00 UTC
  return minutes >= open && minutes < close;
}

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

async function tick(): Promise<void> {
  // Re-entrancy guard: if the previous tick is still running when the interval
  // fires, skip this one. Set/cleared in try/finally so it always resets.
  if (running) {
    logger.info("[oms] tick still running — skipping this interval");
    return;
  }
  running = true;
  try {
    const now = new Date();
    const equityOpen = isEquityMarketOpen(now);

    // DAY-order expiry at the UTC trading-day boundary. When the equity session
    // is closed and we haven't yet expired DAY orders for the current UTC day,
    // run expiry once. GTC orders are untouched (handled inside expireDayOrders).
    if (!equityOpen) {
      const dayKey = utcDayKey(now);
      if (lastExpiredDay !== dayKey) {
        try {
          await expireDayOrders(now);
        } catch (e) {
          logger.error("[oms] DAY-order expiry failed", { err: e });
        }
        // Mark it done regardless so a failing expiry doesn't retry every tick;
        // it retries on the next UTC day.
        lastExpiredDay = dayKey;
      }
    }

    const orders = (await prisma.order.findMany({
      where: { status: "PENDING" },
      include: { account: { select: { userId: true } } },
    })) as unknown as EngineOrder[];
    if (orders.length === 0) return;

    // Group orders by normalized symbol so we fetch ONE price per unique symbol.
    const bySymbol = new Map<string, EngineOrder[]>();
    for (const o of orders) {
      const s = normalizeSymbol(o.symbol);
      const list = bySymbol.get(s);
      if (list) list.push(o);
      else bySymbol.set(s, [o]);
    }

    for (const [symbol, group] of bySymbol) {
      const crypto = isCryptoSymbol(symbol);

      // Market-hours gate: when enabled and the equity session is closed, skip
      // non-crypto symbols this tick. Crypto always evaluates.
      if (config.orderEngineMarketHoursOnly && !crypto && !equityOpen) continue;

      // ONE price fetch per unique symbol, reusing the warm cache. Wrapped so a
      // provider error / unknown symbol only skips this symbol's orders.
      let price: number;
      try {
        price = await getPrice(symbol);
      } catch (e) {
        logger.error("[oms] price fetch failed — skipping its orders", { symbol, err: e });
        continue;
      }

      for (const order of group) {
        // Per-order try/catch: one bad order can never halt the loop.
        try {
          const result = evaluateTrigger(
            {
              side: order.side as OrderSide,
              type: order.type as OrderType,
              limitPrice: order.limitPrice,
              stopPrice: order.stopPrice,
              trailAmount: order.trailAmount,
              trailPercent: order.trailPercent,
              trailWaterMark: order.trailWaterMark,
            },
            price
          );

          if (result.fill) {
            await fillOrder(
              {
                id: order.id,
                accountId: order.accountId,
                account: order.account,
                symbol: order.symbol,
                side: order.side as OrderSide,
                quantity: order.quantity,
              },
              result.fillPrice ?? price
            );
          } else if (result.newWaterMark != null) {
            // TRAILING_STOP ratcheted its water-mark — persist so the trigger
            // tracks the favourable extreme across ticks.
            await prisma.order.update({
              where: { id: order.id },
              data: { trailWaterMark: result.newWaterMark },
            });
          }
        } catch (e) {
          logger.error("[oms] evaluation failed for order", { orderId: order.id, symbol, err: e });
        }
      }
    }
  } finally {
    running = false;
  }
}

export function startOrderEngine(): void {
  if (started) return;
  started = true;

  logger.info("[oms] Order engine started — scanning resting orders on an interval", {
    intervalMs: config.orderEngineIntervalMs,
    marketHoursOnly: config.orderEngineMarketHoursOnly,
  });

  // Kick an initial tick, then run on the interval.
  void tick();
  setInterval(() => void tick(), config.orderEngineIntervalMs);
}
