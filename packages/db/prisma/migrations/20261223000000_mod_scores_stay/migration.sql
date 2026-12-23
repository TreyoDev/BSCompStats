-- Only a function is replaced: the original site uses this database too, and does not know scores of source MOD.
--
-- A score from our mod is not replaced by TournamentAssistant's (as before) or by one pulled from BeatLeader, nor is one
-- someone typed by BeatLeader's. What was reported instead is written beside it. And a score of our mod that is only saved
-- again with the rest of its form, unchanged, stays our mod's, with its misses and times: only a changed one was typed.
CREATE OR REPLACE FUNCTION "one_result_per_go"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ours JSONB;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (OLD."source" = 'MOD' AND (NEW."source" IN ('TA', 'AUTO') OR (NEW."source" = 'MOD' AND NEW."score" <> OLD."score")))
      OR (OLD."source" = 'MANUAL' AND NEW."source" = 'AUTO') THEN
      ours := jsonb_build_object('source', CASE NEW."source" WHEN 'AUTO' THEN 'AUTO' ELSE 'TA' END, 'score', NEW."score", 'failed', NEW."failed", 'at', floor(extract(epoch FROM clock_timestamp()) * 1000));
      NEW := OLD;
      NEW."otherResult" := ours;
    ELSIF OLD."source" = 'MOD' AND NEW."source" = 'MANUAL' AND NEW."failed" = OLD."failed"
      AND (NEW."misses" IS NULL OR NEW."misses" = OLD."misses")
      -- (a failed one is shown and typed halved, so an odd score comes back one higher)
      AND (NEW."score" = OLD."score" OR (OLD."failed" AND NEW."score" = round(OLD."score" / 2.0) * 2)) THEN
      NEW := OLD;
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
