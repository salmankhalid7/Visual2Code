-- CreateTable
CREATE TABLE "ChatgptConnection" (
    "id" UUID NOT NULL,
    "userId" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "email" TEXT,
    "name" TEXT,
    "clientId" TEXT NOT NULL,
    "encryptedTokens" TEXT,
    "scopes" TEXT NOT NULL,
    "planUsage" BOOLEAN NOT NULL,
    "accessExpiresAt" TIMESTAMP(3),
    "models" JSONB NOT NULL DEFAULT '[]',
    "modelsCheckedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "statusMessage" TEXT,
    "statusAt" TIMESTAMP(3),
    "noticeSeenAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatgptConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatgptConnection_userId_key" ON "ChatgptConnection"("userId");

-- AddForeignKey
ALTER TABLE "ChatgptConnection" ADD CONSTRAINT "ChatgptConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
