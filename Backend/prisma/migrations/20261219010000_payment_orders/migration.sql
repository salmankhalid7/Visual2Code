-- CreateTable
CREATE TABLE "PaymentOrder" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'buy',
    "sessionId" TEXT NOT NULL,
    "paymentIntentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "customerEmail" TEXT,
    "customerName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_sessionId_key" ON "PaymentOrder"("sessionId");

-- CreateIndex
CREATE INDEX "PaymentOrder_projectId_createdAt_idx" ON "PaymentOrder"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentOrder_paymentIntentId_idx" ON "PaymentOrder"("paymentIntentId");

-- AddForeignKey
ALTER TABLE "PaymentOrder" ADD CONSTRAINT "PaymentOrder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
