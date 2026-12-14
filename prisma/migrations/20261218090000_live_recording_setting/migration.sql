-- Who can record, chosen for the whole live (docs/features/streams.md).
ALTER TABLE "streams" ADD COLUMN     "recordingAllowed" BOOLEAN NOT NULL DEFAULT false;
