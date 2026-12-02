-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN     "log" JSONB NOT NULL DEFAULT '[]';
