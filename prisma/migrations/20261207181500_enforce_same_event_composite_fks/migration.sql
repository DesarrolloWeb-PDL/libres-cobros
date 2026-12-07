-- DropForeignKey
ALTER TABLE "EventCashSession" DROP CONSTRAINT "EventCashSession_staffId_fkey";

-- DropForeignKey
ALTER TABLE "EventOrderItem" DROP CONSTRAINT "EventOrderItem_orderId_fkey";

-- DropForeignKey
ALTER TABLE "EventOrderItem" DROP CONSTRAINT "EventOrderItem_productId_fkey";

-- DropForeignKey
ALTER TABLE "EventOrderItem" DROP CONSTRAINT "EventOrderItem_ticketTypeId_fkey";

-- DropForeignKey
ALTER TABLE "EventProductComponent" DROP CONSTRAINT "EventProductComponent_comboId_fkey";

-- DropForeignKey
ALTER TABLE "EventProductComponent" DROP CONSTRAINT "EventProductComponent_componentId_fkey";

-- DropForeignKey
ALTER TABLE "EventRedemption" DROP CONSTRAINT "EventRedemption_staffId_fkey";

-- DropForeignKey
ALTER TABLE "EventSeatHold" DROP CONSTRAINT "EventSeatHold_sectorId_fkey";

-- DropForeignKey
ALTER TABLE "EventTicket" DROP CONSTRAINT "EventTicket_orderId_fkey";

-- DropForeignKey
ALTER TABLE "EventTicket" DROP CONSTRAINT "EventTicket_sectorId_fkey";

-- DropForeignKey
ALTER TABLE "EventTicket" DROP CONSTRAINT "EventTicket_ticketTypeId_fkey";

-- DropIndex
DROP INDEX "EventProductComponent_comboId_componentId_key";

-- AlterTable
ALTER TABLE "EventOrderItem" ADD COLUMN     "eventId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "EventProductComponent" ADD COLUMN     "eventId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "EventTicket" ADD COLUMN     "eventId" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "EventOrder_eventId_id_key" ON "EventOrder"("eventId", "id");

-- CreateIndex
CREATE INDEX "EventOrderItem_eventId_idx" ON "EventOrderItem"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventProduct_eventId_id_key" ON "EventProduct"("eventId", "id");

-- CreateIndex
CREATE INDEX "EventProductComponent_eventId_idx" ON "EventProductComponent"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventProductComponent_eventId_comboId_componentId_key" ON "EventProductComponent"("eventId", "comboId", "componentId");

-- CreateIndex
CREATE UNIQUE INDEX "EventSector_eventId_id_key" ON "EventSector"("eventId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "EventStaff_eventId_id_key" ON "EventStaff"("eventId", "id");

-- CreateIndex
CREATE INDEX "EventTicket_eventId_idx" ON "EventTicket"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventTicketType_eventId_id_key" ON "EventTicketType"("eventId", "id");

-- AddForeignKey
ALTER TABLE "EventSeatHold" ADD CONSTRAINT "EventSeatHold_eventId_sectorId_fkey" FOREIGN KEY ("eventId", "sectorId") REFERENCES "EventSector"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProductComponent" ADD CONSTRAINT "EventProductComponent_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProductComponent" ADD CONSTRAINT "EventProductComponent_eventId_comboId_fkey" FOREIGN KEY ("eventId", "comboId") REFERENCES "EventProduct"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProductComponent" ADD CONSTRAINT "EventProductComponent_eventId_componentId_fkey" FOREIGN KEY ("eventId", "componentId") REFERENCES "EventProduct"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_eventId_orderId_fkey" FOREIGN KEY ("eventId", "orderId") REFERENCES "EventOrder"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_eventId_ticketTypeId_fkey" FOREIGN KEY ("eventId", "ticketTypeId") REFERENCES "EventTicketType"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_eventId_productId_fkey" FOREIGN KEY ("eventId", "productId") REFERENCES "EventProduct"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_eventId_orderId_fkey" FOREIGN KEY ("eventId", "orderId") REFERENCES "EventOrder"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_eventId_ticketTypeId_fkey" FOREIGN KEY ("eventId", "ticketTypeId") REFERENCES "EventTicketType"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_eventId_sectorId_fkey" FOREIGN KEY ("eventId", "sectorId") REFERENCES "EventSector"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRedemption" ADD CONSTRAINT "EventRedemption_eventId_staffId_fkey" FOREIGN KEY ("eventId", "staffId") REFERENCES "EventStaff"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventCashSession" ADD CONSTRAINT "EventCashSession_eventId_staffId_fkey" FOREIGN KEY ("eventId", "staffId") REFERENCES "EventStaff"("eventId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
