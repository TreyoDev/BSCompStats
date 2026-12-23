-- Logs that players send from the mod. A new table only: the original site uses this database too, and does not know it.
CREATE TABLE "ModLog" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "playerId" TEXT,
    "game" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "text" BYTEA NOT NULL,
    CONSTRAINT "ModLog_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ModLog_code_key" ON "ModLog"("code");
CREATE INDEX "ModLog_createdAt_idx" ON "ModLog"("createdAt");
CREATE INDEX "ModLog_playerId_idx" ON "ModLog"("playerId");
ALTER TABLE "ModLog" ADD CONSTRAINT "ModLog_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;
