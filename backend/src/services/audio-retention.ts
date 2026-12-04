// Completed audio remains available for review for 30 days after a job ends.
export const AUDIO_RETENTION_MS=30*24*60*60*1000;
// An unfinished upload/queue keeps its original, shorter reservation deadline.
export const PENDING_AUDIO_RETENTION_MS=24*60*60*1000;
