-- One-time buyer access code for the public "Mis entradas" portal.
-- Stores only the SHA-256 hash of the 6-digit code (never the plaintext).
-- Standalone by design: no foreign keys into Member | Plan | Fee | Payment.
CREATE TABLE "EventBuyerOtp" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventBuyerOtp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventBuyerOtp_email_idx" ON "EventBuyerOtp"("email");

-- CreateIndex
CREATE INDEX "EventBuyerOtp_expiresAt_idx" ON "EventBuyerOtp"("expiresAt");
