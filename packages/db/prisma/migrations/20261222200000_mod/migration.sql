-- CreateTable
CREATE TABLE "ModDevice" (
    "id" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "modVersion" TEXT NOT NULL,
    "gameVersion" TEXT NOT NULL,
    "reportedId" TEXT,
    "reportedName" TEXT,
    "linkedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "firstUsedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "activeAt" TIMESTAMP(3),
    "unlinkedAt" TIMESTAMP(3),

    CONSTRAINT "ModDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModLink" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "modVersion" TEXT NOT NULL,
    "gameVersion" TEXT NOT NULL,
    "reportedId" TEXT,
    "reportedName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "claimedById" TEXT,
    "playerId" TEXT,
    "deviceId" TEXT,

    CONSTRAINT "ModLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModRun" (
    "id" TEXT NOT NULL,
    "matchMapId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "phase" TEXT NOT NULL DEFAULT 'loading',
    "startedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "ModRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModRunPlayer" (
    "runId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "teamIds" TEXT[],
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "error" TEXT,
    "stateAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "waived" BOOLEAN NOT NULL DEFAULT false,
    "deviceId" TEXT,
    "resultId" TEXT,
    "result" JSONB,
    "receivedAt" TIMESTAMP(3),
    "counted" BOOLEAN NOT NULL DEFAULT false,
    "notCounted" TEXT,

    CONSTRAINT "ModRunPlayer_pkey" PRIMARY KEY ("runId","playerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "ModDevice_keyHash_key" ON "ModDevice"("keyHash");

-- CreateIndex
CREATE INDEX "ModDevice_playerId_idx" ON "ModDevice"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "ModLink_codeHash_key" ON "ModLink"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "ModLink_deviceId_key" ON "ModLink"("deviceId");

-- CreateIndex
CREATE INDEX "ModLink_expiresAt_idx" ON "ModLink"("expiresAt");

-- CreateIndex
CREATE INDEX "ModRun_matchMapId_idx" ON "ModRun"("matchMapId");

-- CreateIndex
CREATE INDEX "ModRun_phase_idx" ON "ModRun"("phase");

-- CreateIndex
CREATE UNIQUE INDEX "ModRunPlayer_resultId_key" ON "ModRunPlayer"("resultId");

-- CreateIndex
CREATE INDEX "ModRunPlayer_playerId_idx" ON "ModRunPlayer"("playerId");

-- AddForeignKey
ALTER TABLE "ModDevice" ADD CONSTRAINT "ModDevice_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModDevice" ADD CONSTRAINT "ModDevice_linkedById_fkey" FOREIGN KEY ("linkedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModLink" ADD CONSTRAINT "ModLink_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModLink" ADD CONSTRAINT "ModLink_claimedById_fkey" FOREIGN KEY ("claimedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModLink" ADD CONSTRAINT "ModLink_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModRun" ADD CONSTRAINT "ModRun_matchMapId_fkey" FOREIGN KEY ("matchMapId") REFERENCES "MatchMap"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModRun" ADD CONSTRAINT "ModRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModRunPlayer" ADD CONSTRAINT "ModRunPlayer_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ModRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModRunPlayer" ADD CONSTRAINT "ModRunPlayer_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

