-- Per-user destination folder for the downloads page, so it survives reloads.
ALTER TABLE "User" ADD COLUMN "downloadDestination" TEXT NOT NULL DEFAULT '';
