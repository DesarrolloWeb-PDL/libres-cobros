/*
  Warnings:

  - Made the column `stock` on table `EventProduct` required. This step will fail if there are existing NULL values in that column.
  - Made the column `remaining` on table `EventTicketType` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "EventProduct" ALTER COLUMN "stock" SET NOT NULL,
ALTER COLUMN "stock" SET DEFAULT 0;

-- AlterTable
ALTER TABLE "EventTicketType" ALTER COLUMN "remaining" SET NOT NULL,
ALTER COLUMN "remaining" SET DEFAULT 0;
