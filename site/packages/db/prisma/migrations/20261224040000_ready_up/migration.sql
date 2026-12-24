-- Players press Ready in the game; where a match says so, its songs start by themselves once everyone has.
ALTER TABLE "Tournament" ADD COLUMN "autoStartDefault" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Match" ADD COLUMN "autoStart" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ModRunPlayer" ADD COLUMN "readied" BOOLEAN NOT NULL DEFAULT false;
