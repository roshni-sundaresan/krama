-- Code generation runs, so generation happens in the background with visible progress.
CREATE TABLE "CodeGenRun" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "stage" TEXT NOT NULL DEFAULT 'COLLECTING',
    "log" JSONB NOT NULL DEFAULT '[]',
    "bundleId" TEXT,
    "error" TEXT,
    "model" TEXT,
    "startedById" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "CodeGenRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CodeGenRun_projectId_startedAt_idx" ON "CodeGenRun"("projectId", "startedAt");

ALTER TABLE "CodeGenRun" ADD CONSTRAINT "CodeGenRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
