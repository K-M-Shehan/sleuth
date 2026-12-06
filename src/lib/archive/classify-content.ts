import { TextDecoder } from "node:util";
import type { Readable } from "node:stream";

import type {
  AnalysisDiagnostic,
  NormalizedRepositoryPath,
  RepositoryFile,
} from "../analysis/schema";
import { PROCESSING_LIMITS } from "../analysis/limits";
import { ArchiveIngestionError } from "./errors";

const crc32Table = new Uint32Array(256);
for (let index = 0; index < crc32Table.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  crc32Table[index] = value >>> 0;
}

const binarySignatures = [
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("ffd8ff", "hex"),
  Buffer.from("474946383761", "hex"),
  Buffer.from("474946383961", "hex"),
  Buffer.from("504b0304", "hex"),
  Buffer.from("1f8b", "hex"),
  Buffer.from("7f454c46", "hex"),
  Buffer.from("4d5a", "hex"),
  Buffer.from("0061736d", "hex"),
  Buffer.from("25504446", "hex"),
];

export interface ContentReadOptions {
  stream: Readable;
  path: NormalizedRepositoryPath;
  declaredSizeBytes: number;
  declaredCrc32: number;
  expandedBytesBefore: number;
  textBytesBefore: number;
  maxFileBytes: number;
  maxExpandedBytes: number;
  maxTotalTextBytes: number;
  signal: AbortSignal;
}

export interface ContentReadResult {
  content: RepositoryFile["content"];
  actualBytesRead: number;
  textBytesRead: number;
  diagnostic?: AnalysisDiagnostic;
}

export interface IntegrityReadOptions {
  stream: Readable;
  declaredSizeBytes: number;
  declaredCrc32: number;
  expandedBytesBefore: number;
  maxExpandedBytes: number;
  signal: AbortSignal;
}

export interface IntegrityReadResult {
  actualBytesRead: number;
  verified: boolean;
}

function diagnostic(
  path: NormalizedRepositoryPath,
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

function unavailable(
  reason: Extract<RepositoryFile["content"], { kind: "unavailable" }>["reason"],
  bytesRead: number,
): RepositoryFile["content"] {
  return {
    kind: "unavailable",
    reason,
    bytesRead: Math.min(bytesRead, PROCESSING_LIMITS.maxTextBytesPerFile),
  };
}

function matchesBinarySignature(prefix: Buffer, length: number): boolean {
  if (
    prefix.subarray(0, 4).equals(Buffer.from("52494646", "hex")) &&
    prefix.subarray(8, 12).equals(Buffer.from("57454250", "hex"))
  ) {
    return length >= 12;
  }

  return binarySignatures.some(
    (signature) =>
      length >= signature.length &&
      prefix.subarray(0, signature.length).equals(signature),
  );
}

function readFailure(
  path: NormalizedRepositoryPath,
  actualBytesRead: number,
  code: string,
  message: string,
): ContentReadResult {
  return {
    content: unavailable("read-error", actualBytesRead),
    actualBytesRead,
    textBytesRead: 0,
    diagnostic: diagnostic(path, code, message),
  };
}

export async function classifyEntryContent(
  options: ContentReadOptions,
): Promise<ContentReadResult> {
  const {
    stream,
    path,
    declaredSizeBytes,
    declaredCrc32,
    expandedBytesBefore,
    textBytesBefore,
    maxFileBytes,
    maxExpandedBytes,
    maxTotalTextBytes,
    signal,
  } = options;
  const skipForFileSize = declaredSizeBytes > maxFileBytes;
  const skipForTextBudget =
    !skipForFileSize && textBytesBefore + declaredSizeBytes > maxTotalTextBytes;
  const shouldDecodeText = !skipForFileSize && !skipForTextBudget;
  const decoder = shouldDecodeText
    ? new TextDecoder("utf-8", { fatal: true })
    : undefined;
  const textParts: string[] = [];
  const prefix = Buffer.alloc(12);
  let prefixLength = 0;
  let actualBytesRead = 0;
  let crc = 0xffffffff;
  let binaryDetection:
    "nul-byte" | "invalid-utf8" | "known-signature" | undefined;
  let textDecodeFailed = false;
  let exceededFileLimit = skipForFileSize;

  try {
    for await (const chunk of stream) {
      if (signal.aborted) {
        throw signal.reason;
      }

      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      actualBytesRead += bytes.length;

      if (expandedBytesBefore + actualBytesRead > maxExpandedBytes) {
        throw new ArchiveIngestionError(
          "EXPANDED_SIZE_LIMIT",
          "Archive exceeds the maximum expanded size",
        );
      }

      for (const byte of bytes) {
        crc = (crc >>> 8) ^ (crc32Table[(crc ^ byte) & 0xff] ?? 0);
      }

      if (prefixLength < prefix.length) {
        const copyLength = Math.min(prefix.length - prefixLength, bytes.length);
        bytes.copy(prefix, prefixLength, 0, copyLength);
        prefixLength += copyLength;
      }

      if (actualBytesRead > maxFileBytes) {
        exceededFileLimit = true;
        textParts.length = 0;
      }

      if (binaryDetection === undefined) {
        if (matchesBinarySignature(prefix, prefixLength)) {
          binaryDetection = "known-signature";
          textParts.length = 0;
        } else if (bytes.indexOf(0) !== -1) {
          binaryDetection = "nul-byte";
          textParts.length = 0;
        }
      }

      if (
        shouldDecodeText &&
        !exceededFileLimit &&
        binaryDetection === undefined &&
        !textDecodeFailed &&
        decoder !== undefined
      ) {
        try {
          textParts.push(decoder.decode(bytes, { stream: true }));
        } catch {
          textDecodeFailed = true;
          binaryDetection = "invalid-utf8";
          textParts.length = 0;
        }
      }
    }

    if (
      shouldDecodeText &&
      !exceededFileLimit &&
      binaryDetection === undefined &&
      !textDecodeFailed &&
      decoder !== undefined
    ) {
      try {
        textParts.push(decoder.decode());
      } catch {
        textDecodeFailed = true;
        binaryDetection = "invalid-utf8";
        textParts.length = 0;
      }
    }
  } catch (error) {
    if (error instanceof ArchiveIngestionError || signal.aborted) {
      stream.destroy();
      throw error;
    }
    stream.destroy();
    const sizeMismatch =
      error instanceof Error &&
      /too many bytes|not enough bytes/i.test(error.message);
    return readFailure(
      path,
      actualBytesRead,
      sizeMismatch ? "entry-size-mismatch" : "entry-read-failed",
      sizeMismatch
        ? "Observed expanded size did not match the archive metadata."
        : "File content could not be read or verified.",
    );
  }

  if (actualBytesRead !== declaredSizeBytes) {
    return readFailure(
      path,
      actualBytesRead,
      "entry-size-mismatch",
      "Observed file size did not match the archive metadata.",
    );
  }

  if ((crc ^ 0xffffffff) >>> 0 !== declaredCrc32) {
    return readFailure(
      path,
      actualBytesRead,
      "entry-checksum-mismatch",
      "File content checksum did not match the archive metadata.",
    );
  }

  if (exceededFileLimit) {
    return {
      content: unavailable("file-size-limit", 0),
      actualBytesRead,
      textBytesRead: 0,
      diagnostic: diagnostic(
        path,
        "file-size-limit",
        "File was inventoried but not buffered because it exceeds the per-file content limit.",
      ),
    };
  }

  if (binaryDetection !== undefined) {
    return {
      content: {
        kind: "binary",
        bytesInspected: Math.min(actualBytesRead, maxFileBytes),
        detection: binaryDetection,
      },
      actualBytesRead,
      textBytesRead: 0,
      ...(binaryDetection === "invalid-utf8"
        ? {
            diagnostic: diagnostic(
              path,
              "invalid-utf8",
              "File is not valid UTF-8 and was classified as binary.",
            ),
          }
        : {}),
    };
  }

  if (skipForTextBudget) {
    return {
      content: unavailable("text-budget-exceeded", 0),
      actualBytesRead,
      textBytesRead: 0,
      diagnostic: diagnostic(
        path,
        "text-budget-exceeded",
        "File was inventoried but not decoded because the total text budget was reached.",
      ),
    };
  }

  return {
    content: {
      kind: "text",
      text: textParts.join(""),
      bytesRead: actualBytesRead,
      truncated: false,
    },
    actualBytesRead,
    textBytesRead: actualBytesRead,
  };
}

export async function consumeEntryForIntegrity(
  options: IntegrityReadOptions,
): Promise<IntegrityReadResult> {
  let actualBytesRead = 0;
  let crc = 0xffffffff;

  try {
    for await (const chunk of options.stream) {
      if (options.signal.aborted) {
        throw options.signal.reason;
      }

      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      actualBytesRead += bytes.length;
      if (
        options.expandedBytesBefore + actualBytesRead >
        options.maxExpandedBytes
      ) {
        throw new ArchiveIngestionError(
          "EXPANDED_SIZE_LIMIT",
          "Archive exceeds the maximum expanded size",
        );
      }

      for (const byte of bytes) {
        crc = (crc >>> 8) ^ (crc32Table[(crc ^ byte) & 0xff] ?? 0);
      }
    }
  } catch (error) {
    options.stream.destroy();
    if (error instanceof ArchiveIngestionError || options.signal.aborted) {
      throw error;
    }
    return { actualBytesRead, verified: false };
  }

  return {
    actualBytesRead,
    verified:
      actualBytesRead === options.declaredSizeBytes &&
      (crc ^ 0xffffffff) >>> 0 === options.declaredCrc32,
  };
}

export function unavailableEntryContent(
  reason: "file-size-limit" | "text-budget-exceeded" | "read-error",
  path: NormalizedRepositoryPath,
  message: string,
): { content: RepositoryFile["content"]; diagnostic: AnalysisDiagnostic } {
  return {
    content: unavailable(reason, 0),
    diagnostic: diagnostic(path, `entry-${reason}`, message),
  };
}
