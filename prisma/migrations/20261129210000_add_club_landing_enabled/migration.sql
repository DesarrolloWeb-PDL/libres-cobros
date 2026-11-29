-- Gate the landing feature per institution (super admin decides).
-- Existing institutions already run a landing, so they start enabled;
-- new ones are born disabled.

-- AlterTable
ALTER TABLE "Club" ADD COLUMN "landingEnabled" BOOLEAN NOT NULL DEFAULT false;

-- UpdateTable
UPDATE "Club" SET "landingEnabled" = true;
