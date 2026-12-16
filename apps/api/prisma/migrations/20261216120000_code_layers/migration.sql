-- Code is generated and kept per development layer (technology stack), each with its own repository.
ALTER TABLE "ProjectCodeBundle" ADD COLUMN "layer" TEXT;
ALTER TABLE "ProjectCodeBundle" ADD COLUMN "layerLabel" TEXT;
ALTER TABLE "CodeGenRun" ADD COLUMN "layer" TEXT;

CREATE TABLE "ProjectLayerRepo" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "repoName" TEXT,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "branch" TEXT NOT NULL,
    "tokenEnc" TEXT,
    "tokenHint" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "canPush" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectLayerRepo_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectLayerRepo_projectId_layer_key" ON "ProjectLayerRepo"("projectId", "layer");

ALTER TABLE "ProjectLayerRepo" ADD CONSTRAINT "ProjectLayerRepo_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
