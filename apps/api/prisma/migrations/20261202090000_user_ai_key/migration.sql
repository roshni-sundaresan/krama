-- AlterTable
ALTER TABLE "User" ADD COLUMN     "aiApiKeyEnc" TEXT,
ADD COLUMN     "aiKeyHint" TEXT,
ADD COLUMN     "aiKeyUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "aiModel" TEXT;

