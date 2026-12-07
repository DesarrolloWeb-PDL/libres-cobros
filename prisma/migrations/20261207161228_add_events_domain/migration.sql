-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ON_SALE', 'CLOSED', 'SETTLED');

-- CreateEnum
CREATE TYPE "EventContractFeeMode" AS ENUM ('FIXED', 'PERCENTAGE', 'MIXED');

-- CreateEnum
CREATE TYPE "EventTicketKind" AS ENUM ('GENERAL', 'ANTICIPADA', 'CORTESIA');

-- CreateEnum
CREATE TYPE "EventSectorKind" AS ENUM ('SECTOR', 'TABLE', 'LOCATION');

-- CreateEnum
CREATE TYPE "EventOrderStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EventRedemptionKind" AS ENUM ('ENTRY', 'DELIVERY');

-- CreateEnum
CREATE TYPE "EventStaffRole" AS ENUM ('PUERTA', 'CAJA', 'CANTINA');

-- CreateEnum
CREATE TYPE "EventCashSessionStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "EventOrganizer" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "cuit" TEXT,
    "clubId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventOrganizer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "organizerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "EventStatus" NOT NULL DEFAULT 'DRAFT',
    "location" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "saleOpensAt" TIMESTAMP(3),
    "saleClosesAt" TIMESTAMP(3),
    "redeemOpensAt" TIMESTAMP(3),
    "redeemClosesAt" TIMESTAMP(3),
    "config" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventContract" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "feeMode" "EventContractFeeMode" NOT NULL,
    "fixedAmount" DECIMAL(65,30),
    "percentage" DECIMAL(65,30),
    "notes" TEXT,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventTicketType" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "EventTicketKind" NOT NULL DEFAULT 'GENERAL',
    "price" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cap" INTEGER,
    "perOrderLimit" INTEGER,
    "remaining" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventTicketType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSector" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "EventSectorKind" NOT NULL DEFAULT 'SECTOR',
    "capacity" INTEGER NOT NULL,
    "occupied" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventSector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSeatHold" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "sectorId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSeatHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventProduct" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "stock" INTEGER,
    "pendingDelivery" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventProductComponent" (
    "id" TEXT NOT NULL,
    "comboId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventProductComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventOrder" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "EventOrderStatus" NOT NULL DEFAULT 'PENDING',
    "total" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "gateway" TEXT,
    "gatewayRef" TEXT,
    "buyerName" TEXT,
    "buyerEmail" TEXT,
    "buyerPhone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventOrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "ticketTypeId" TEXT,
    "productId" TEXT,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventOrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventTicket" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "ticketTypeId" TEXT NOT NULL,
    "sectorId" TEXT,
    "qrToken" TEXT NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventRedemption" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "kind" "EventRedemptionKind" NOT NULL,
    "eventId" TEXT NOT NULL,
    "staffId" TEXT,
    "orderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventStaff" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "EventStaffRole" NOT NULL,
    "pinHash" TEXT NOT NULL,
    "pinExpiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventCashSession" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "status" "EventCashSessionStatus" NOT NULL DEFAULT 'OPEN',
    "openingCash" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "closingCount" DECIMAL(65,30),
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "EventCashSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventSettlement" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketsIssued" INTEGER NOT NULL DEFAULT 0,
    "ticketsRedeemed" INTEGER NOT NULL DEFAULT 0,
    "ticketsUnredeemed" INTEGER NOT NULL DEFAULT 0,
    "soldQty" INTEGER NOT NULL DEFAULT 0,
    "deliveredQty" INTEGER NOT NULL DEFAULT 0,
    "countedCash" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "recordedPosSales" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "cashDiff" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "revenue" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "platformFee" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EventOrganizer_clubId_idx" ON "EventOrganizer"("clubId");

-- CreateIndex
CREATE INDEX "EventOrganizer_status_idx" ON "EventOrganizer"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Event_slug_key" ON "Event"("slug");

-- CreateIndex
CREATE INDEX "Event_organizerId_idx" ON "Event"("organizerId");

-- CreateIndex
CREATE INDEX "Event_status_idx" ON "Event"("status");

-- CreateIndex
CREATE INDEX "Event_startsAt_idx" ON "Event"("startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "EventContract_eventId_key" ON "EventContract"("eventId");

-- CreateIndex
CREATE INDEX "EventTicketType_eventId_idx" ON "EventTicketType"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventTicketType_eventId_name_key" ON "EventTicketType"("eventId", "name");

-- CreateIndex
CREATE INDEX "EventSector_eventId_idx" ON "EventSector"("eventId");

-- CreateIndex
CREATE INDEX "EventSeatHold_eventId_idx" ON "EventSeatHold"("eventId");

-- CreateIndex
CREATE INDEX "EventSeatHold_expiresAt_idx" ON "EventSeatHold"("expiresAt");

-- CreateIndex
CREATE INDEX "EventProduct_eventId_idx" ON "EventProduct"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventProductComponent_comboId_componentId_key" ON "EventProductComponent"("comboId", "componentId");

-- CreateIndex
CREATE UNIQUE INDEX "EventOrder_idempotencyKey_key" ON "EventOrder"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EventOrder_eventId_idx" ON "EventOrder"("eventId");

-- CreateIndex
CREATE INDEX "EventOrder_status_idx" ON "EventOrder"("status");

-- CreateIndex
CREATE INDEX "EventOrderItem_orderId_idx" ON "EventOrderItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "EventTicket_qrToken_key" ON "EventTicket"("qrToken");

-- CreateIndex
CREATE INDEX "EventTicket_orderId_idx" ON "EventTicket"("orderId");

-- CreateIndex
CREATE INDEX "EventTicket_ticketTypeId_idx" ON "EventTicket"("ticketTypeId");

-- CreateIndex
CREATE INDEX "EventRedemption_eventId_idx" ON "EventRedemption"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventRedemption_token_kind_key" ON "EventRedemption"("token", "kind");

-- CreateIndex
CREATE INDEX "EventStaff_eventId_idx" ON "EventStaff"("eventId");

-- CreateIndex
CREATE INDEX "EventStaff_role_idx" ON "EventStaff"("role");

-- CreateIndex
CREATE INDEX "EventCashSession_eventId_idx" ON "EventCashSession"("eventId");

-- CreateIndex
CREATE INDEX "EventCashSession_status_idx" ON "EventCashSession"("status");

-- CreateIndex
CREATE UNIQUE INDEX "EventSettlement_eventId_key" ON "EventSettlement"("eventId");

-- CreateIndex
CREATE INDEX "EventSettlement_computedAt_idx" ON "EventSettlement"("computedAt");

-- AddForeignKey
ALTER TABLE "EventOrganizer" ADD CONSTRAINT "EventOrganizer_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "Club"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "EventOrganizer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventContract" ADD CONSTRAINT "EventContract_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicketType" ADD CONSTRAINT "EventTicketType_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSector" ADD CONSTRAINT "EventSector_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeatHold" ADD CONSTRAINT "EventSeatHold_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSeatHold" ADD CONSTRAINT "EventSeatHold_sectorId_fkey" FOREIGN KEY ("sectorId") REFERENCES "EventSector"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProduct" ADD CONSTRAINT "EventProduct_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProductComponent" ADD CONSTRAINT "EventProductComponent_comboId_fkey" FOREIGN KEY ("comboId") REFERENCES "EventProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProductComponent" ADD CONSTRAINT "EventProductComponent_componentId_fkey" FOREIGN KEY ("componentId") REFERENCES "EventProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrder" ADD CONSTRAINT "EventOrder_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "EventOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_ticketTypeId_fkey" FOREIGN KEY ("ticketTypeId") REFERENCES "EventTicketType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventOrderItem" ADD CONSTRAINT "EventOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "EventProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "EventOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_ticketTypeId_fkey" FOREIGN KEY ("ticketTypeId") REFERENCES "EventTicketType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicket" ADD CONSTRAINT "EventTicket_sectorId_fkey" FOREIGN KEY ("sectorId") REFERENCES "EventSector"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRedemption" ADD CONSTRAINT "EventRedemption_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRedemption" ADD CONSTRAINT "EventRedemption_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "EventStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventStaff" ADD CONSTRAINT "EventStaff_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventCashSession" ADD CONSTRAINT "EventCashSession_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventCashSession" ADD CONSTRAINT "EventCashSession_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "EventStaff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventSettlement" ADD CONSTRAINT "EventSettlement_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
