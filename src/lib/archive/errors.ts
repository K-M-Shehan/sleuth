export type ArchiveIngestionErrorCode =
  | "INVALID_ARCHIVE"
  | "UNSAFE_PATH"
  | "DUPLICATE_PATH"
  | "UNSUPPORTED_ENTRY"
  | "ENTRY_COUNT_LIMIT"
  | "PATH_DEPTH_LIMIT"
  | "DIRECTORY_COUNT_LIMIT"
  | "ARCHIVE_SIZE_LIMIT"
  | "EXPANDED_SIZE_LIMIT"
  | "INPUT_READ_ERROR"
  | "INVALID_OPTIONS"
  | "DEADLINE_EXCEEDED"
  | "CANCELLED"
  | "TEMPORARY_STORAGE_ERROR"
  | "CLEANUP_FAILED"
  | "INVALID_SNAPSHOT";

export class ArchiveIngestionError extends Error {
  constructor(
    readonly code: ArchiveIngestionErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ArchiveIngestionError";
  }
}
