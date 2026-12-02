-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "intakeChangedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "SourceItem" ADD COLUMN     "removedAt" TIMESTAMP(3),
ADD COLUMN     "replacedById" TEXT;

