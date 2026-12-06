export const PROCESSING_LIMITS = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxArchiveEntries: 10_000,
  maxExpandedBytes: 250 * 1024 * 1024,
  maxFileBytes: 10 * 1024 * 1024,
  maxTextBytesPerFile: 1024 * 1024,
  maxTotalTextBytes: 50 * 1024 * 1024,
  maxFileContentCharacters: 1_000_000,
  maxEvidenceExcerptCharacters: 500,
  archiveDeadlineMs: 15_000,
  analysisDeadlineMs: 25_000,
  requestDeadlineMs: 45_000,
} as const;
