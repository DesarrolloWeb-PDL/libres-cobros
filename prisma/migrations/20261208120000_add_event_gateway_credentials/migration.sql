-- CreateEnum
CREATE TYPE "EventGateway" AS ENUM ('MERCADOPAGO', 'STRIPE');

-- CreateTable
CREATE TABLE "EventGatewayCredential" (
    "id" TEXT NOT NULL,
    "organizerId" TEXT NOT NULL,
    "gateway" "EventGateway" NOT NULL,
    "secret" TEXT NOT NULL,
    "webhookSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventGatewayCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventGatewayCredential_organizerId_gateway_key" ON "EventGatewayCredential"("organizerId", "gateway");

-- AddForeignKey
ALTER TABLE "EventGatewayCredential" ADD CONSTRAINT "EventGatewayCredential_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "EventOrganizer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
