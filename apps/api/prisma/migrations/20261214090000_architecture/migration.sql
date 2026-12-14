-- Tech Architect workspace: inputs, stack recommendation and architecture per project.
CREATE TABLE "ProjectArchitecture" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "inputs" JSONB NOT NULL DEFAULT '{}',
    "recommendation" JSONB,
    "architecture" JSONB,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProjectArchitecture_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectArchitecture_projectId_key" ON "ProjectArchitecture"("projectId");
ALTER TABLE "ProjectArchitecture" ADD CONSTRAINT "ProjectArchitecture_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
