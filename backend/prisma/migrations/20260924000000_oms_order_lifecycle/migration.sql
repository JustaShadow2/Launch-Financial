-- Order lifecycle (OMS) columns. Additive + deploy-safe: every new column is
-- nullable or has a DEFAULT so existing Order rows backfill, and no column is
-- dropped or altered. Safe to `prisma migrate deploy` on a populated DB.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN "limitPrice" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "stopPrice" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "trailAmount" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "trailPercent" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "trailWaterMark" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "rejectReason" TEXT;
ALTER TABLE "Order" ADD COLUMN "filledAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "cancelledAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "expiredAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "timeInForce" TEXT NOT NULL DEFAULT 'DAY';
ALTER TABLE "Order" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "Order_status_idx" ON "Order"("status");

-- CreateIndex
CREATE INDEX "Order_status_symbol_idx" ON "Order"("status", "symbol");
