-- Logs come by themselves now, one row for each start of a game. The table is a day old, empty, and only the mod's: the original site does not know it.
DROP INDEX "ModLog_code_key";
ALTER TABLE "ModLog" DROP COLUMN "code",
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "startedAt" TIMESTAMP(3) NOT NULL,
  ADD COLUMN "lastLineAt" TIMESTAMP(3) NOT NULL,
  ADD COLUMN "songs" INTEGER NOT NULL,
  ADD COLUMN "warnings" INTEGER NOT NULL,
  ADD COLUMN "errors" INTEGER NOT NULL,
  ADD COLUMN "afterCrash" BOOLEAN NOT NULL,
  ADD COLUMN "matchIds" TEXT[];
CREATE INDEX "ModLog_startedAt_idx" ON "ModLog"("startedAt");
