-- Approval workflow: chosen approver, approval history, Super Admin approval setting.
ALTER TABLE "Tenant" ADD COLUMN "superAdminCanApprove" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Document" ADD COLUMN "submittedById" TEXT, ADD COLUMN "approverId" TEXT;

CREATE TYPE "ApprovalAction" AS ENUM ('SUBMITTED', 'RESUBMITTED', 'REASSIGNED', 'APPROVED', 'REWORK_REQUESTED', 'CLIENT_APPROVED', 'CLIENT_APPROVAL_WITHDRAWN');

CREATE TABLE "ApprovalEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "docType" "DocumentType" NOT NULL,
    "version" INTEGER NOT NULL,
    "action" "ApprovalAction" NOT NULL,
    "actorId" TEXT NOT NULL,
    "approverId" TEXT,
    "route" TEXT,
    "note" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApprovalEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ApprovalEvent_tenantId_projectId_idx" ON "ApprovalEvent"("tenantId", "projectId");
CREATE INDEX "ApprovalEvent_documentId_idx" ON "ApprovalEvent"("documentId");
ALTER TABLE "ApprovalEvent" ADD CONSTRAINT "ApprovalEvent_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The history is append-only: block updates and deletes at the database too.
CREATE OR REPLACE FUNCTION approval_event_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ApprovalEvent rows are append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "ApprovalEvent_no_update" BEFORE UPDATE OR DELETE ON "ApprovalEvent" FOR EACH ROW EXECUTE FUNCTION approval_event_immutable();
