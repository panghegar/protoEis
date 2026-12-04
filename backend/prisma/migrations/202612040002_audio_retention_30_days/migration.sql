-- Extend existing terminal recordings without reviving deleted files, shortening
-- a longer deadline, or renewing pending upload reservations.
UPDATE "Job"
SET "audioExpiresAt" = GREATEST(
  "audioExpiresAt",
  COALESCE("finishedAt", "createdAt") + INTERVAL '30 days'
)
WHERE kind = 'bird'
  AND status IN ('completed', 'failed', 'cancelled', 'interrupted')
  AND "audioDeletedAt" IS NULL
  AND "audioExpiresAt" IS NOT NULL;
