-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "storeReplays" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "TaRun" (
    "taMatchId" TEXT NOT NULL,
    "matchMapId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaRun_pkey" PRIMARY KEY ("taMatchId")
);

-- CreateTable
CREATE TABLE "ReplayFile" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT,
    "matchMapId" TEXT,
    "playerId" TEXT,
    "attempt" INTEGER,
    "source" TEXT NOT NULL,
    "taMatchId" TEXT,
    "taGuid" TEXT,
    "endType" TEXT NOT NULL,
    "score" INTEGER,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "tournamentName" TEXT NOT NULL,
    "matchName" TEXT,
    "mapName" TEXT NOT NULL,
    "playerName" TEXT NOT NULL,

    CONSTRAINT "ReplayFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaRun_matchMapId_attempt_idx" ON "TaRun"("matchMapId", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "ReplayFile_taGuid_key" ON "ReplayFile"("taGuid");

-- CreateIndex
CREATE INDEX "ReplayFile_matchMapId_idx" ON "ReplayFile"("matchMapId");

-- CreateIndex
CREATE INDEX "ReplayFile_deletedAt_removedAt_idx" ON "ReplayFile"("deletedAt", "removedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReplayFile_tournamentId_sha256_key" ON "ReplayFile"("tournamentId", "sha256");

-- AddForeignKey
ALTER TABLE "TaRun" ADD CONSTRAINT "TaRun_matchMapId_fkey" FOREIGN KEY ("matchMapId") REFERENCES "MatchMap"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplayFile" ADD CONSTRAINT "ReplayFile_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplayFile" ADD CONSTRAINT "ReplayFile_matchMapId_fkey" FOREIGN KEY ("matchMapId") REFERENCES "MatchMap"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplayFile" ADD CONSTRAINT "ReplayFile_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;
