import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as yauzl from "yauzl";

import {
  buildRepositorySnapshot,
  detectRepositoryRoot,
  getRepositoryRelativePath,
  isGitMetadataPath,
  SnapshotBuildError,
  type SnapshotEntryDescriptor,
  type SnapshotSourceEntry,
} from "../analysis/snapshot";
import type {
  AnalysisDiagnostic,
  RepositorySnapshot,
} from "../analysis/schema";
import { PROCESSING_LIMITS } from "../analysis/limits";
import { ArchiveIngestionError } from "./errors";
import {
  classifyEntryContent,
  consumeEntryForIntegrity,
  unavailableEntryContent,
} from "./classify-content";
import type { EffectiveProcessingLimits, IngestionOptions } from "./types";
import {
  validateArchiveEntry,
  type ValidatedArchiveEntry,
} from "./validate-entry";

const OVERRIDABLE_LIMIT_KEYS = [
  "maxArchiveBytes",
  "maxArchiveEntries",
  "maxDirectoryCount",
  "maxExpandedBytes",
  "maxFileBytes",
  "maxTextBytesPerFile",
  "maxTotalTextBytes",
  "maxPathDepth",
  "archiveDeadlineMs",
  "analysisDeadlineMs",
  "requestDeadlineMs",
] as const;

function resolveLimits(
  overrides: IngestionOptions["limits"],
): EffectiveProcessingLimits {
  const limits: EffectiveProcessingLimits = {
    maxArchiveBytes: PROCESSING_LIMITS.maxArchiveBytes,
    maxArchiveEntries: PROCESSING_LIMITS.maxArchiveEntries,
    maxDirectoryCount: PROCESSING_LIMITS.maxDirectoryCount,
    maxExpandedBytes: PROCESSING_LIMITS.maxExpandedBytes,
    maxFileBytes: PROCESSING_LIMITS.maxFileBytes,
    maxTextBytesPerFile: PROCESSING_LIMITS.maxTextBytesPerFile,
    maxTotalTextBytes: PROCESSING_LIMITS.maxTotalTextBytes,
    maxPathDepth: PROCESSING_LIMITS.maxPathDepth,
    archiveDeadlineMs: PROCESSING_LIMITS.archiveDeadlineMs,
    analysisDeadlineMs: PROCESSING_LIMITS.analysisDeadlineMs,
    requestDeadlineMs: PROCESSING_LIMITS.requestDeadlineMs,
  };

  if (overrides === undefined) {
    return limits;
  }

  for (const key of OVERRIDABLE_LIMIT_KEYS) {
    const value = overrides[key];
    if (value === undefined) {
      continue;
    }
    if (
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value > PROCESSING_LIMITS[key]
    ) {
      throw new ArchiveIngestionError(
        "INVALID_OPTIONS",
        `Invalid processing limit override: ${key}`,
      );
    }
    limits[key] = value;
  }

  return limits;
}

function abortError(signal: AbortSignal): ArchiveIngestionError {
  if (signal.reason instanceof ArchiveIngestionError) {
    return signal.reason;
  }
  return new ArchiveIngestionError(
    "CANCELLED",
    "Archive processing was cancelled.",
    { cause: signal.reason },
  );
}

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  closeLateValue?: (value: T) => void,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(abortError(signal));
  }

  return new Promise<T>((resolve, reject) => {
    const removeAbortListener = () =>
      signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      removeAbortListener();
      reject(abortError(signal));
    };

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        removeAbortListener();
        if (signal.aborted) {
          closeLateValue?.(value);
          reject(abortError(signal));
          return;
        }
        resolve(value);
      },
      (error: unknown) => {
        removeAbortListener();
        reject(error);
      },
    );
  });
}

function makeDiagnostic(
  path: ValidatedArchiveEntry["path"],
  code: string,
  message: string,
): AnalysisDiagnostic {
  return {
    phase: "archive",
    code,
    severity: "warning",
    message,
    path,
  };
}

function validatePathTree(entries: readonly ValidatedArchiveEntry[]): void {
  const kinds = new Map<string, "file" | "directory">();

  for (const entry of entries) {
    kinds.set(entry.path, entry.kind);
  }

  for (const entry of entries) {
    const parts = entry.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const parentPath = parts.slice(0, index).join("/");
      if (kinds.get(parentPath) === "file") {
        throw new ArchiveIngestionError(
          "UNSAFE_PATH",
          "A file path is also used as a parent directory",
        );
      }
    }
  }
}

async function validateLocalHeader(
  zipfile: yauzl.ZipFile,
  entry: yauzl.Entry,
  signal: AbortSignal,
): Promise<void> {
  const header = await awaitWithSignal(
    zipfile.readLocalFileHeaderPromise(entry),
    signal,
  );
  const usesDataDescriptor = (entry.generalPurposeBitFlag & 0x08) !== 0;
  const sizeMatches = usesDataDescriptor
    ? (header.compressedSize === 0 ||
        header.compressedSize === entry.compressedSize) &&
      (header.uncompressedSize === 0 ||
        header.uncompressedSize === entry.uncompressedSize)
    : header.compressedSize === entry.compressedSize &&
      header.uncompressedSize === entry.uncompressedSize;
  const crcMatches = usesDataDescriptor
    ? header.crc32 === 0 || header.crc32 === entry.crc32
    : header.crc32 === entry.crc32;

  if (
    !header.fileName.equals(entry.fileNameRaw) ||
    header.generalPurposeBitFlag !== entry.generalPurposeBitFlag ||
    header.compressionMethod !== entry.compressionMethod ||
    !sizeMatches ||
    !crcMatches
  ) {
    throw new ArchiveIngestionError(
      "INVALID_ARCHIVE",
      "ZIP local and central entry metadata do not match.",
    );
  }
}

function asUnavailableEntry(
  entry: ValidatedArchiveEntry,
  reason: "file-size-limit" | "text-budget-exceeded" | "read-error",
  message: string,
): SnapshotSourceEntry {
  const unavailable = unavailableEntryContent(reason, entry.path, message);
  return {
    path: entry.path,
    kind: "file",
    sizeBytes: entry.entry.uncompressedSize,
    compressedSizeBytes: entry.entry.compressedSize,
    content: unavailable.content,
  };
}

export async function ingestZip(
  input: AsyncIterable<Uint8Array>,
  options: IngestionOptions = {},
): Promise<RepositorySnapshot> {
  const limits = resolveLimits(options.limits);
  const controller = new AbortController();
  let temporaryDirectory: string | undefined;
  let zipfile: yauzl.ZipFile | undefined;
  let activeReadStream: Readable | undefined;
  let primaryError: unknown;
  let phaseTimer: ReturnType<typeof setTimeout> | undefined;
  const requestTimer = setTimeout(
    () =>
      controller.abort(
        new ArchiveIngestionError(
          "DEADLINE_EXCEEDED",
          "Archive processing exceeded the request deadline.",
        ),
      ),
    limits.requestDeadlineMs,
  );
  const startPhaseDeadline = (durationMs: number, phaseName: string) => {
    if (phaseTimer !== undefined) {
      clearTimeout(phaseTimer);
    }
    phaseTimer = setTimeout(
      () =>
        controller.abort(
          new ArchiveIngestionError(
            "DEADLINE_EXCEEDED",
            `${phaseName} exceeded its processing deadline.`,
          ),
        ),
      durationMs,
    );
  };
  const externalSignal = options.signal;
  const cancel = () =>
    controller.abort(
      new ArchiveIngestionError(
        "CANCELLED",
        "Archive processing was cancelled.",
        { cause: externalSignal?.reason },
      ),
    );

  if (externalSignal?.aborted) {
    cancel();
  } else {
    externalSignal?.addEventListener("abort", cancel, { once: true });
  }

  const closeActiveResources = () => {
    if (activeReadStream !== undefined && !activeReadStream.destroyed) {
      activeReadStream.destroy();
    }
    if (zipfile?.isOpen) {
      zipfile.close();
    }
  };
  controller.signal.addEventListener("abort", closeActiveResources, {
    once: true,
  });

  try {
    if (controller.signal.aborted) {
      throw abortError(controller.signal);
    }

    const parentDirectory = options.temporaryDirectoryParent ?? tmpdir();
    try {
      temporaryDirectory = await mkdtemp(
        join(parentDirectory, "digital-archaeologist-"),
      );
      await chmod(temporaryDirectory, 0o700);
    } catch (error) {
      throw new ArchiveIngestionError(
        "TEMPORARY_STORAGE_ERROR",
        "Could not create a private temporary directory.",
        { cause: error },
      );
    }

    const archivePath = join(temporaryDirectory, "upload.zip");
    let compressedBytes = 0;
    const inputLimit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        compressedBytes += chunk.byteLength;
        if (compressedBytes > limits.maxArchiveBytes) {
          callback(
            new ArchiveIngestionError(
              "ARCHIVE_SIZE_LIMIT",
              "Uploaded archive exceeds the compressed size limit.",
            ),
          );
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(
        Readable.from(input, { objectMode: false }),
        inputLimit,
        createWriteStream(archivePath, { flags: "wx", mode: 0o600 }),
        { signal: controller.signal },
      );
    } catch (error) {
      if (controller.signal.aborted) {
        throw abortError(controller.signal);
      }
      if (error instanceof ArchiveIngestionError) {
        throw error;
      }
      throw new ArchiveIngestionError(
        "INPUT_READ_ERROR",
        "Uploaded archive could not be safely staged.",
        { cause: error },
      );
    }

    startPhaseDeadline(limits.archiveDeadlineMs, "Archive inspection");
    try {
      zipfile = await awaitWithSignal(
        yauzl.openPromise(archivePath, {
          autoClose: false,
          decodeStrings: true,
          strictFileNames: true,
          validateEntrySizes: true,
        }),
        controller.signal,
        (lateZipfile) => lateZipfile.close(),
      );
    } catch (error) {
      if (controller.signal.aborted) {
        throw abortError(controller.signal);
      }
      if (error instanceof ArchiveIngestionError) {
        throw error;
      }
      throw new ArchiveIngestionError(
        "INVALID_ARCHIVE",
        "Uploaded data is not a valid supported ZIP archive.",
        { cause: error },
      );
    }

    if (
      !Number.isSafeInteger(zipfile.entryCount) ||
      zipfile.entryCount > limits.maxArchiveEntries
    ) {
      throw new ArchiveIngestionError(
        "ENTRY_COUNT_LIMIT",
        "Archive exceeds the maximum entry count.",
      );
    }

    const entries: ValidatedArchiveEntry[] = [];
    const seenPaths = new Set<string>();
    let entriesSeen = 0;
    let declaredExpandedBytes = 0;

    try {
      for await (const entry of zipfile.eachEntry()) {
        if (controller.signal.aborted) {
          throw abortError(controller.signal);
        }
        entriesSeen += 1;
        if (entriesSeen > limits.maxArchiveEntries) {
          throw new ArchiveIngestionError(
            "ENTRY_COUNT_LIMIT",
            "Archive exceeds the maximum entry count.",
          );
        }

        const validated = validateArchiveEntry(entry, limits.maxPathDepth);
        if (seenPaths.has(validated.path)) {
          throw new ArchiveIngestionError(
            "DUPLICATE_PATH",
            "Archive contains duplicate normalized paths.",
          );
        }
        seenPaths.add(validated.path);

        if (
          declaredExpandedBytes >
          limits.maxExpandedBytes - entry.uncompressedSize
        ) {
          throw new ArchiveIngestionError(
            "EXPANDED_SIZE_LIMIT",
            "Archive declares more expanded content than the configured limit.",
          );
        }
        declaredExpandedBytes += entry.uncompressedSize;
        entries.push(validated);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw abortError(controller.signal);
      }
      if (error instanceof ArchiveIngestionError) {
        throw error;
      }
      throw new ArchiveIngestionError(
        "INVALID_ARCHIVE",
        "ZIP entry metadata could not be read safely.",
        { cause: error },
      );
    }

    validatePathTree(entries);
    const descriptors: SnapshotEntryDescriptor[] = entries.map(
      ({ path, kind }) => ({ path, kind }),
    );
    const archiveName = options.archiveName ?? "repository.zip";
    const root = detectRepositoryRoot(descriptors, archiveName);
    const snapshotEntries: SnapshotSourceEntry[] = [];
    const diagnostics: AnalysisDiagnostic[] = [];
    let expandedBytes = 0;
    let textBytes = 0;
    let truncated = false;

    startPhaseDeadline(limits.analysisDeadlineMs, "Repository snapshot scan");

    for (const validated of entries) {
      if (controller.signal.aborted) {
        throw abortError(controller.signal);
      }

      const declaredSizeBytes = validated.entry.uncompressedSize;
      const declaredCompressedSizeBytes = validated.entry.compressedSize;
      if (validated.kind === "directory") {
        snapshotEntries.push({
          path: validated.path,
          kind: "directory",
          sizeBytes: declaredSizeBytes,
          compressedSizeBytes: declaredCompressedSizeBytes,
        });
        continue;
      }

      const repositoryPath = getRepositoryRelativePath(validated.path, root);
      const isGitMetadata = isGitMetadataPath(repositoryPath, validated.kind);

      try {
        await validateLocalHeader(zipfile, validated.entry, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) {
          throw abortError(controller.signal);
        }
        throw error instanceof ArchiveIngestionError
          ? error
          : new ArchiveIngestionError(
              "INVALID_ARCHIVE",
              "ZIP local file header could not be validated.",
              { cause: error },
            );
      }

      if (!validated.entry.canDecodeFileData()) {
        const message =
          "Entry uses an unsupported compression method and its content was not decoded.";
        diagnostics.push(
          makeDiagnostic(validated.path, "unsupported-compression", message),
        );
        truncated = true;
        if (!isGitMetadata) {
          snapshotEntries.push(
            asUnavailableEntry(validated, "read-error", message),
          );
        }
        continue;
      }

      let stream: Readable;
      try {
        stream = await awaitWithSignal(
          zipfile.openReadStreamPromise(validated.entry),
          controller.signal,
          (lateStream) => lateStream.destroy(),
        );
      } catch {
        if (controller.signal.aborted) {
          throw abortError(controller.signal);
        }
        const message = "Entry content could not be opened and was not read.";
        diagnostics.push(
          makeDiagnostic(validated.path, "entry-open-failed", message),
        );
        truncated = true;
        if (!isGitMetadata) {
          snapshotEntries.push(
            asUnavailableEntry(validated, "read-error", message),
          );
        }
        continue;
      }

      activeReadStream = stream;
      try {
        if (isGitMetadata) {
          const result = await consumeEntryForIntegrity({
            stream,
            declaredSizeBytes,
            declaredCrc32: validated.entry.crc32,
            expandedBytesBefore: expandedBytes,
            maxExpandedBytes: limits.maxExpandedBytes,
            signal: controller.signal,
          });
          expandedBytes += result.actualBytesRead;
          if (!result.verified) {
            diagnostics.push(
              makeDiagnostic(
                validated.path,
                "git-entry-read-failed",
                "Git metadata entry could not be completely verified.",
              ),
            );
            truncated = true;
          }
          continue;
        }

        const result = await classifyEntryContent({
          stream,
          path: validated.path,
          declaredSizeBytes,
          declaredCrc32: validated.entry.crc32,
          expandedBytesBefore: expandedBytes,
          textBytesBefore: textBytes,
          maxFileBytes: limits.maxFileBytes,
          maxExpandedBytes: limits.maxExpandedBytes,
          maxTotalTextBytes: limits.maxTotalTextBytes,
          signal: controller.signal,
        });
        expandedBytes += result.actualBytesRead;
        textBytes += result.textBytesRead;
        if (result.diagnostic !== undefined) {
          diagnostics.push(result.diagnostic);
          if (result.content.kind === "unavailable") {
            truncated = true;
          }
        }
        snapshotEntries.push({
          path: validated.path,
          kind: "file",
          sizeBytes: declaredSizeBytes,
          compressedSizeBytes: declaredCompressedSizeBytes,
          content: result.content,
        });
      } finally {
        activeReadStream = undefined;
      }
    }

    if (controller.signal.aborted) {
      throw abortError(controller.signal);
    }

    return buildRepositorySnapshot({
      archiveName,
      entries: snapshotEntries,
      scan: {
        entriesSeen,
        totalExpandedBytes: expandedBytes,
        textBytesRead: textBytes,
        truncated,
      },
      diagnostics,
      maxDirectoryCount: limits.maxDirectoryCount,
    });
  } catch (error) {
    primaryError = error;
    if (controller.signal.aborted) {
      throw abortError(controller.signal);
    }
    if (error instanceof ArchiveIngestionError) {
      throw error;
    }
    if (error instanceof SnapshotBuildError) {
      throw new ArchiveIngestionError(error.code, error.message, {
        cause: error,
      });
    }
    throw new ArchiveIngestionError(
      "INVALID_ARCHIVE",
      "Archive could not be converted into a validated repository snapshot.",
      { cause: error },
    );
  } finally {
    clearTimeout(requestTimer);
    if (phaseTimer !== undefined) {
      clearTimeout(phaseTimer);
    }
    externalSignal?.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", closeActiveResources);
    if (activeReadStream !== undefined && !activeReadStream.destroyed) {
      activeReadStream.destroy();
    }
    if (zipfile?.isOpen) {
      zipfile.close();
    }
    if (temporaryDirectory !== undefined) {
      try {
        await rm(temporaryDirectory, { recursive: true, force: true });
      } catch (error) {
        throw new ArchiveIngestionError(
          "CLEANUP_FAILED",
          "Temporary archive data could not be removed.",
          {
            cause:
              primaryError === undefined
                ? error
                : new AggregateError([primaryError, error]),
          },
        );
      }
    }
  }
}
