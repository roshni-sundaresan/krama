-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentType" ADD VALUE 'UIUX_DESIGN';
ALTER TYPE "DocumentType" ADD VALUE 'TEST_CASES';

-- CreateTable
CREATE TABLE "TestRound" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "docVersion" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "defectLink" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "results" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "TestRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaptFinding" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "reference" TEXT,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaptFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QcSignoff" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "note" TEXT,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "signedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokeNote" TEXT,

    CONSTRAINT "QcSignoff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TestRound_tenantId_projectId_idx" ON "TestRound"("tenantId", "projectId");

-- CreateIndex
CREATE INDEX "VaptFinding_tenantId_projectId_idx" ON "VaptFinding"("tenantId", "projectId");

-- CreateIndex
CREATE INDEX "QcSignoff_tenantId_projectId_idx" ON "QcSignoff"("tenantId", "projectId");

