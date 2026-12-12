-- CreateEnum
CREATE TYPE "EventQuoteLineKind" AS ENUM ('TICKETING_BASE', 'TICKETING_PER_TICKET', 'POS_USER', 'EQUIPMENT');

-- CreateTable
CREATE TABLE "EventQuote" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventQuoteLine" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "kind" "EventQuoteLineKind" NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "quantity" INTEGER NOT NULL,
    "unitAmount" DECIMAL(65,30) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventQuoteLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventQuote_eventId_key" ON "EventQuote"("eventId");

-- CreateIndex
CREATE INDEX "EventQuoteLine_quoteId_idx" ON "EventQuoteLine"("quoteId");

-- AddForeignKey
ALTER TABLE "EventQuote" ADD CONSTRAINT "EventQuote_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventQuoteLine" ADD CONSTRAINT "EventQuoteLine_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "EventQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

