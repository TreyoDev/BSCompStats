-- A game that may run matches, by the word of the account whose player it is.
-- Only new, empty columns: the original site uses this database too, and does not know them.
ALTER TABLE "ModDevice" ADD COLUMN "managedByUserId" TEXT, ADD COLUMN "managedAt" TIMESTAMP(3);
ALTER TABLE "ModDevice" ADD CONSTRAINT "ModDevice_managedByUserId_fkey" FOREIGN KEY ("managedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
