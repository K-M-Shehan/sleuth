import {
  normalizedRepositoryPathSchema,
  type NormalizedRepositoryPath,
} from "../analysis/schema";
import { PROCESSING_LIMITS } from "../analysis/limits";
import { ArchiveIngestionError } from "./errors";

function assertSafePathForm(path: string): void {
  if (
    path.length === 0 ||
    path.includes("\0") ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[a-zA-Z]:/.test(path) ||
    path !== path.normalize("NFC")
  ) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive contains an unsafe path",
    );
  }

  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        /^[a-zA-Z]:/.test(segment),
    )
  ) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive contains an unsafe path",
    );
  }
}

function rejectEncodedTraversal(path: string): void {
  let decoded = path;

  for (let depth = 0; depth < 5; depth += 1) {
    if (/%2f|%5c/i.test(decoded)) {
      throw new ArchiveIngestionError(
        "UNSAFE_PATH",
        "Archive path contains an encoded separator",
      );
    }

    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return;
    }

    if (next === decoded) {
      return;
    }

    assertSafePathForm(next);
    decoded = next;
  }

  if (/%[0-9a-f]{2}/i.test(decoded)) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive path uses excessive percent encoding",
    );
  }
}

export function normalizeArchivePath(
  archivePath: string,
  isDirectory: boolean,
  maxDepth: number = PROCESSING_LIMITS.maxPathDepth,
): NormalizedRepositoryPath {
  if (archivePath.includes("\0")) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive path contains a NUL byte",
    );
  }

  const hasTrailingSeparator = archivePath.endsWith("/");
  if (hasTrailingSeparator && !isDirectory) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "A file path must not end with a separator",
    );
  }

  const path =
    isDirectory && hasTrailingSeparator
      ? archivePath.slice(0, -1)
      : archivePath;

  assertSafePathForm(path);
  rejectEncodedTraversal(path);

  if (path.split("/").length > maxDepth) {
    throw new ArchiveIngestionError(
      "PATH_DEPTH_LIMIT",
      "Archive path exceeds the maximum directory depth",
    );
  }

  const parsed = normalizedRepositoryPathSchema.safeParse(path);
  if (!parsed.success) {
    throw new ArchiveIngestionError(
      "UNSAFE_PATH",
      "Archive contains a non-normalized path",
      { cause: parsed.error },
    );
  }

  return parsed.data;
}
