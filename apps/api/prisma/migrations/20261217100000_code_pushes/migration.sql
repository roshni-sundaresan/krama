-- Push history for generated layers.
CREATE TABLE "CodePush" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "bundleId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "commitSha" TEXT,
    "commitUrl" TEXT,
    "message" TEXT NOT NULL,
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodePush_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CodePush_projectId_layer_createdAt_idx" ON "CodePush"("projectId", "layer", "createdAt");
