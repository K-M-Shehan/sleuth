import * as yauzl from "yauzl";

import type { NormalizedRepositoryPath } from "../analysis/schema";
import { PROCESSING_LIMITS } from "../analysis/limits";
import { ArchiveIngestionError } from "./errors";
import { normalizeArchivePath } from "./normalize-path";

export interface ValidatedArchiveEntry {
  entry: yauzl.Entry;
  path: NormalizedRepositoryPath;
  kind: "file" | "directory";
}

export function validateArchiveEntry(
  entry: yauzl.Entry,
  maxPathDepth: number = PROCESSING_LIMITS.maxPathDepth,
): ValidatedArchiveEntry {
  const libraryValidationError = yauzl.validateFileName(entry.fileName);
  if (libraryValidationError !== null) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive contains an unsafe path",
    );
  }

  const creatorPlatform = entry.versionMadeBy >>> 8;
  const unixMode = entry.externalFileAttributes >>> 16;
  const unixFileType = unixMode & 0xf000;
  const hasUnixMode = creatorPlatform === 3 || creatorPlatform === 19;
  const trailingSlash = entry.fileName.endsWith("/");

  if (hasUnixMode && unixFileType === 0xa000) {
    throw new ArchiveIngestionError(
      "UNSUPPORTED_ENTRY",
      "Symbolic links are not accepted in repository archives",
    );
  }

  if (
    hasUnixMode &&
    unixFileType !== 0 &&
    unixFileType !== 0x8000 &&
    unixFileType !== 0x4000
  ) {
    throw new ArchiveIngestionError(
      "UNSUPPORTED_ENTRY",
      "Archive contains an unsupported special file",
    );
  }

  const modeSaysDirectory = hasUnixMode && unixFileType === 0x4000;
  const modeSaysFile = hasUnixMode && unixFileType === 0x8000;

  if (
    (modeSaysFile &&
      (trailingSlash || (entry.externalFileAttributes & 0x10) !== 0)) ||
    (modeSaysDirectory &&
      (entry.uncompressedSize !== 0 || entry.compressedSize !== 0))
  ) {
    throw new ArchiveIngestionError(
      "UNSUPPORTED_ENTRY",
      "Archive entry type conflicts with its file metadata",
    );
  }

  const kind =
    trailingSlash ||
    modeSaysDirectory ||
    (entry.externalFileAttributes & 0x10) !== 0
      ? "directory"
      : "file";

  if (
    kind === "directory" &&
    (entry.uncompressedSize !== 0 ||
      entry.compressedSize !== 0 ||
      entry.crc32 !== 0)
  ) {
    throw new ArchiveIngestionError(
      "UNSUPPORTED_ENTRY",
      "Directory entries must not contain file data",
    );
  }

  if (entry.isEncrypted()) {
    throw new ArchiveIngestionError(
      "UNSUPPORTED_ENTRY",
      "Encrypted ZIP entries are not supported",
    );
  }

  if (
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.uncompressedSize < 0 ||
    entry.uncompressedSize > PROCESSING_LIMITS.maxExpandedBytes ||
    !Number.isSafeInteger(entry.compressedSize) ||
    entry.compressedSize < 0 ||
    entry.compressedSize > PROCESSING_LIMITS.maxArchiveBytes
  ) {
    throw new ArchiveIngestionError(
      "EXPANDED_SIZE_LIMIT",
      "Archive entry declares an invalid or excessive size",
    );
  }

  return {
    entry,
    path: normalizeArchivePath(
      entry.fileName,
      kind === "directory",
      maxPathDepth,
    ),
    kind,
  };
}
