-- Backup approvers: a document in review can be sent to several approvers; any one of them may decide.
ALTER TABLE "Document" ADD COLUMN "alsoApproverIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
