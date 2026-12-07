-- Add optional institution cap to SaasPlan (null = unlimited)

-- AlterTable
ALTER TABLE "SaasPlan" ADD COLUMN "maxInstitutions" INTEGER;
