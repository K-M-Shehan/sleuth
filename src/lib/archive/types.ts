type ProcessingLimitKey =
  | "maxArchiveBytes"
  | "maxArchiveEntries"
  | "maxDirectoryCount"
  | "maxExpandedBytes"
  | "maxFileBytes"
  | "maxTextBytesPerFile"
  | "maxTotalTextBytes"
  | "maxPathDepth"
  | "archiveDeadlineMs"
  | "analysisDeadlineMs"
  | "requestDeadlineMs";

export type IngestionLimitOverrides = Partial<
  Record<ProcessingLimitKey, number>
>;

export interface IngestionOptions {
  archiveName?: string;
  signal?: AbortSignal;
  temporaryDirectoryParent?: string;
  limits?: IngestionLimitOverrides;
}

export type EffectiveProcessingLimits = Record<ProcessingLimitKey, number>;
