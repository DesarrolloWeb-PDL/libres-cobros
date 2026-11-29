-- Add logo display shape (square | round) to Club

-- AlterTable
ALTER TABLE "Club" ADD COLUMN "logoShape" TEXT NOT NULL DEFAULT 'square';
