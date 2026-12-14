-- Git link (repo + optional MCP server) and generated code bundles per project.
CREATE TABLE "ProjectGitLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "repoName" TEXT,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "tokenEnc" TEXT,
    "tokenHint" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "canPush" BOOLEAN NOT NULL DEFAULT false,
    "mcpName" TEXT,
    "mcpUrl" TEXT,
    "mcpTokenEnc" TEXT,
    "mcpHint" TEXT,
    "mcpInfo" JSONB,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProjectGitLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectGitLink_projectId_key" ON "ProjectGitLink"("projectId");
ALTER TABLE "ProjectGitLink" ADD CONSTRAINT "ProjectGitLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProjectCodeBundle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "stackKey" TEXT,
    "summary" TEXT NOT NULL,
    "files" JSONB NOT NULL,
    "info" JSONB NOT NULL DEFAULT '{}',
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pushedBranch" TEXT,
    "pushedUrl" TEXT,
    "prUrl" TEXT,
    "pushedAt" TIMESTAMP(3),
    CONSTRAINT "ProjectCodeBundle_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectCodeBundle_projectId_version_key" ON "ProjectCodeBundle"("projectId", "version");
CREATE INDEX "ProjectCodeBundle_projectId_createdAt_idx" ON "ProjectCodeBundle"("projectId", "createdAt");
