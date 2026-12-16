-- ADDITIVE owner link for organizer accounts (events-first slice): an
-- AdminUser with no institution owns the organizers it creates. Nullable —
-- every existing organizer row keeps `ownerUserId = NULL` and stays reachable
-- exactly as before (institution scope via `clubId`, platform scope via none).

-- AlterTable
ALTER TABLE "EventOrganizer" ADD COLUMN "ownerUserId" TEXT;

-- CreateIndex
CREATE INDEX "EventOrganizer_ownerUserId_idx" ON "EventOrganizer"("ownerUserId");

-- AddForeignKey
ALTER TABLE "EventOrganizer" ADD CONSTRAINT "EventOrganizer_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
