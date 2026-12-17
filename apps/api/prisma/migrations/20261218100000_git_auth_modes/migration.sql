-- How each layer repository signs in (token, connected account or GitHub App), and connected accounts.
ALTER TABLE "ProjectLayerRepo" ADD COLUMN "authMode" TEXT NOT NULL DEFAULT 'TOKEN';
ALTER TABLE "ProjectLayerRepo" ADD COLUMN "installationId" TEXT;

CREATE TABLE "GitConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "tokenEnc" TEXT NOT NULL,
    "refreshEnc" TEXT,
    "expiresAt" TIMESTAMP(3),
    "login" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GitConnection_userId_provider_key" ON "GitConnection"("userId", "provider");
