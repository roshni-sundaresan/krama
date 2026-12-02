-- One API key per person per provider (Anthropic, DeepSeek, OpenAI-compatible), and a per-task model choice.

-- CreateTable
CREATE TABLE "UserAiKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "keyEnc" TEXT NOT NULL,
    "hint" TEXT NOT NULL,
    "baseUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAiKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserAiKey_userId_provider_key" ON "UserAiKey"("userId", "provider");

-- AddForeignKey
ALTER TABLE "UserAiKey" ADD CONSTRAINT "UserAiKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep Anthropic keys saved with the previous version (same encryption).
INSERT INTO "UserAiKey" ("id", "userId", "provider", "keyEnc", "hint", "createdAt", "updatedAt")
SELECT 'migrated_' || "id", "id", 'anthropic', "aiApiKeyEnc", COALESCE("aiKeyHint", '????'), COALESCE("aiKeyUpdatedAt", CURRENT_TIMESTAMP), CURRENT_TIMESTAMP
FROM "User" WHERE "aiApiKeyEnc" IS NOT NULL;

-- AlterTable
ALTER TABLE "User" DROP COLUMN "aiApiKeyEnc",
DROP COLUMN "aiKeyHint",
DROP COLUMN "aiKeyUpdatedAt",
DROP COLUMN "aiModel",
ADD COLUMN     "aiRouting" JSONB;
