-- Only organisers pick and ban: the tournament's default for new matches, and each match's own answer.
ALTER TABLE "Tournament" ADD COLUMN "organisersPickDefault" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Match" ADD COLUMN "organisersPick" BOOLEAN NOT NULL DEFAULT false;
