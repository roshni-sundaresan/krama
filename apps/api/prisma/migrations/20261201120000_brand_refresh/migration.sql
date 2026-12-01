-- AlterEnum
ALTER TYPE "DocumentType" ADD VALUE 'BRAND_BRIEF';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "brandFlow" TEXT,
ADD COLUMN     "projectType" TEXT NOT NULL DEFAULT 'STANDARD';

