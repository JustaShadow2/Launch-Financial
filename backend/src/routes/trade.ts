import { Router } from "express";
import { z } from "zod";
import { asyncHandler, requireAuth, AuthedRequest } from "../middleware/authMiddleware";
import { executeBuy, executeSell, TradeError } from "../services/trading";
import { placeOrder, cancelOrder } from "../services/orders";
import { prisma } from "../lib/prisma";

export const tradeRouter = Router();

tradeRouter.use(requireAuth);

const tradeSchema = z.object({
  accountId: z.string().min(1),
  symbol: z.string().min(1),
  quantity: z.number().positive(),
});

// OMS place-order schema: a discriminated union on `type`, mirroring
// placeOrder's validation in orders.ts but without userId (taken from req).
const orderBaseFields = {
  accountId: z.string().min(1),
  symbol: z.string().min(1),
  side: z.enum(["BUY", "SELL"]),
  quantity: z.number().positive("Quantity must be greater than 0"),
  timeInForce: z.enum(["DAY", "GTC"]).default("DAY"),
};
const placeOrderBodySchema = z
  .discriminatedUnion("type", [
    z.object({ ...orderBaseFields, type: z.literal("MARKET") }),
    z.object({
      ...orderBaseFields,
      type: z.literal("LIMIT"),
      limitPrice: z.number().positive("limitPrice must be greater than 0"),
    }),
    z.object({
      ...orderBaseFields,
      type: z.literal("STOP"),
      stopPrice: z.number().positive("stopPrice must be greater than 0"),
    }),
    z.object({
      ...orderBaseFields,
      type: z.literal("STOP_LIMIT"),
      stopPrice: z.number().positive("stopPrice must be greater than 0"),
      limitPrice: z.number().positive("limitPrice must be greater than 0"),
    }),
    z.object({
      ...orderBaseFields,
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

tradeRouter.post(
  "/buy",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = tradeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      const result = await executeBuy({ ...parsed.data, userId: req.userId! });
      res.json({ ok: true, ...result });
    } catch (e) {
      if (e instanceof TradeError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

tradeRouter.post(
  "/sell",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = tradeSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      const result = await executeSell({ ...parsed.data, userId: req.userId! });
      res.json({ ok: true, ...result });
    } catch (e) {
      if (e instanceof TradeError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Order history across the user's accounts (or one account via ?accountId=).
tradeRouter.get(
  "/orders",
  asyncHandler(async (req: AuthedRequest, res) => {
    const accountId = req.query.accountId ? String(req.query.accountId) : undefined;
    const accounts = await prisma.account.findMany({
      where: { userId: req.userId, ...(accountId ? { id: accountId } : {}) },
      select: { id: true },
    });
    const ids = accounts.map((a) => a.id);
    const orders = await prisma.order.findMany({
      where: { accountId: { in: ids } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    res.json({ orders });
  })
);

// Place an order of any type. MARKET fills immediately (returns the fill
// result shape consistent with /buy|/sell); advanced types rest as PENDING and
// return the created order row. Validation + ownership/404 live in placeOrder.
tradeRouter.post(
  "/orders",
  asyncHandler(async (req: AuthedRequest, res) => {
    const parsed = placeOrderBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    try {
      const result = await placeOrder({ ...parsed.data, userId: req.userId! });
      res.json({ ok: true, ...result });
    } catch (e) {
      if (e instanceof TradeError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);

// Resting (PENDING) orders across the user's accounts (or one via ?accountId=).
tradeRouter.get(
  "/orders/open",
  asyncHandler(async (req: AuthedRequest, res) => {
    const accountId = req.query.accountId ? String(req.query.accountId) : undefined;
    const accounts = await prisma.account.findMany({
      where: { userId: req.userId, ...(accountId ? { id: accountId } : {}) },
      select: { id: true },
    });
    const ids = accounts.map((a) => a.id);
    const orders = await prisma.order.findMany({
      where: { accountId: { in: ids }, status: "PENDING" },
      orderBy: { createdAt: "desc" },
    });
    res.json({ orders });
  })
);

// Cancel a resting order. Owner + PENDING-only enforcement (and TradeError
// 404/400) live in cancelOrder.
tradeRouter.post(
  "/orders/:id/cancel",
  asyncHandler(async (req: AuthedRequest, res) => {
    try {
      const order = await cancelOrder(req.params.id, req.userId!);
      res.json({ ok: true, order });
    } catch (e) {
      if (e instanceof TradeError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  })
);
