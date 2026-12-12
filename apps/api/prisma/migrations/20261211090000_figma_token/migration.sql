-- Optional Figma connection: a person's own Figma access token, AES-256-GCM encrypted.
CREATE TABLE "UserFigmaToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenEnc" TEXT NOT NULL,
    "hint" TEXT NOT NULL,
    "handle" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserFigmaToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UserFigmaToken_userId_key" ON "UserFigmaToken"("userId");
ALTER TABLE "UserFigmaToken" ADD CONSTRAINT "UserFigmaToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
