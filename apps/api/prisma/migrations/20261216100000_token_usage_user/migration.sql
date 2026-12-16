-- Who started each model run, so a person can see their own token use on their profile.
ALTER TABLE "TokenUsage" ADD COLUMN "userId" TEXT;
CREATE INDEX "TokenUsage_userId_createdAt_idx" ON "TokenUsage"("userId", "createdAt");
