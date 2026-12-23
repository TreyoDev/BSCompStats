-- Replays are kept unless a site admin says otherwise: about 1 MB each. For every tournament there is, too.
-- Only a default and a yes: the original site uses this database too, and does not know the column.
ALTER TABLE "Tournament" ALTER COLUMN "storeReplays" SET DEFAULT true;
UPDATE "Tournament" SET "storeReplays" = true;
