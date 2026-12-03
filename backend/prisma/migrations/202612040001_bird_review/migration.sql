ALTER TABLE "User" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'viewer';
ALTER TABLE "User" ADD CONSTRAINT "User_role_check" CHECK ("role" IN ('admin','viewer'));
-- The legacy bootstrap script created this named administrator, with no role
-- column. Preserve that existing designation; other accounts remain viewers.
UPDATE "User" SET "role"='admin' WHERE "name"='Administrator Prototipe';
ALTER TABLE "BirdSegment"
 ADD COLUMN "adminSpecies" TEXT,
 ADD COLUMN "adminCommonName" TEXT,
 ADD COLUMN "verifiedAt" TIMESTAMP(3),
 ADD COLUMN "verifiedBy" TEXT,
 ADD COLUMN "reviewVersion" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "addedByAdmin" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "sourceOrdinal" INTEGER;
CREATE INDEX "BirdSegment_jobId_verifiedAt_idx" ON "BirdSegment"("jobId","verifiedAt");
CREATE INDEX "BirdSegment_jobId_startSeconds_idx" ON "BirdSegment"("jobId","startSeconds");
