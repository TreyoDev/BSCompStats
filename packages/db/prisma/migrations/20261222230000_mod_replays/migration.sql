-- Only adds: the original site uses this database too.

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN "modAllowed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ReplayFile" ADD COLUMN "modRunId" TEXT;

-- AlterTable
ALTER TABLE "MatchMapAttempt" ADD COLUMN "otherResult" JSONB;

-- CreateIndex
CREATE UNIQUE INDEX "ReplayFile_modRunId_playerId_key" ON "ReplayFile"("modRunId", "playerId");

-- One result for a player's go at a map, whichever mod it was played in. The first one stays; what the other mod
-- reports is written beside it, where organisers see it. Here and not in the code of either: neither can then get
-- around it. (The key over map, team, player and go already keeps a second row out.) An update that is not let through
-- writes the row as it was, so whoever sent it sees no error.
CREATE FUNCTION "one_result_per_go"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ours JSONB;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."source" = 'MOD' AND (NEW."source" = 'TA' OR (NEW."source" = 'MOD' AND NEW."score" <> OLD."score")) THEN
      ours := jsonb_build_object('source', 'TA', 'score', NEW."score", 'failed', NEW."failed", 'at', floor(extract(epoch FROM clock_timestamp()) * 1000));
      NEW := OLD;
      NEW."otherResult" := ours;
    END IF;
  ELSIF NEW."source" = 'TA' THEN
    -- our score was taken away first: it goes in, but not without a word
    SELECT jsonb_build_object('source', 'MOD', 'score', p."result"->'score', 'failed', p."result"->'failed', 'at', p."result"->'endedAt') INTO ours
      FROM "ModRunPlayer" p JOIN "ModRun" r ON r."id" = p."runId"
      WHERE r."matchMapId" = NEW."matchMapId" AND r."attempt" = NEW."attempt" AND r."phase" <> 'stopped' AND p."playerId" = NEW."playerId" AND p."counted"
      LIMIT 1;
    IF ours IS NOT NULL THEN
      NEW."otherResult" := ours;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "MatchMapAttempt_one_result" BEFORE INSERT OR UPDATE ON "MatchMapAttempt"
  FOR EACH ROW EXECUTE FUNCTION "one_result_per_go"();
