-- AlterEnum
ALTER TYPE "SourceKind" ADD VALUE 'NOTE';

-- AlterTable
ALTER TABLE "SourceItem" ADD COLUMN     "excludedAt" TIMESTAMP(3);

