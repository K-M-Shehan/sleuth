import { ArchiveIngestionError } from "../../../lib/archive/errors";
import { ingestZip } from "../../../lib/archive/inspect-zip";
import { PROCESSING_LIMITS } from "../../../lib/analysis/limits";
import { analyzeRepository } from "../../../lib/analysis/orchestrator";
import { createStoredReport } from "../../../lib/analysis/report-store";
import {
  releaseAnalysisSlot,
  tryAcquireAnalysisSlot,
} from "../../../lib/analysis/request-limits";

export const maxDuration = 45;

const multipartOverheadLimit = 128 * 1024;
const maximumRequestBytes =
  PROCESSING_LIMITS.maxArchiveBytes + multipartOverheadLimit;
const acceptedZipTypes = new Set([
  "",
  "application/zip",
  "application/x-zip-compressed",
  "application/octet-stream",
]);

type PublicErrorCode =
  | "MISSING_UPLOAD"
  | "INVALID_MULTIPART"
  | "UNSUPPORTED_FILE"
  | "ARCHIVE_TOO_LARGE"
  | "INVALID_ARCHIVE"
  | "ARCHIVE_LIMIT_EXCEEDED"
  | "PROCESSING_TIMEOUT"
  | "CANCELLED"
  | "INTERNAL_ERROR";

class RequestError extends Error {
  constructor(
    readonly code: PublicErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function errorResponse(
  code: PublicErrorCode,
  message: string,
  status: number,
): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

function readWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ??
        new ArchiveIngestionError("CANCELLED", "Request was cancelled."),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      void reader.cancel().catch(() => {});
      reject(
        signal.reason ??
          new ArchiveIngestionError("CANCELLED", "Request was cancelled."),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader
      .read()
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
      });
  });
}

async function readBoundedBody(
  request: Request,
  signal: AbortSignal,
): Promise<Buffer> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new RequestError(
        "INVALID_MULTIPART",
        400,
        "The upload request has an invalid content length.",
      );
    }
    if (Number(contentLength) > maximumRequestBytes) {
      throw new RequestError(
        "ARCHIVE_TOO_LARGE",
        413,
        `The upload request exceeds the ${formatBytes(PROCESSING_LIMITS.maxArchiveBytes)} archive limit.`,
      );
    }
  }

  if (request.body === null) {
    throw new RequestError(
      "MISSING_UPLOAD",
      400,
      "Choose a ZIP archive to analyze.",
    );
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await readWithSignal(reader, signal);
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maximumRequestBytes) {
        await reader.cancel();
        throw new RequestError(
          "ARCHIVE_TOO_LARGE",
          413,
          `The upload request exceeds the ${formatBytes(PROCESSING_LIMITS.maxArchiveBytes)} archive limit.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

async function* streamFile(
  file: File,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const reader = file.stream().getReader();
  try {
    while (true) {
      const { done, value } = await readWithSignal(reader, signal);
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

async function getUpload(request: Request, signal: AbortSignal): Promise<File> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    throw new RequestError(
      "INVALID_MULTIPART",
      400,
      "Submit the archive as multipart form data.",
    );
  }

  const body = await readBoundedBody(request, signal);
  const bodyBytes = new Uint8Array(body.byteLength);
  bodyBytes.set(body);
  let formData: FormData;
  try {
    formData = await new Response(bodyBytes, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw new RequestError(
      "INVALID_MULTIPART",
      400,
      "The upload form could not be read. Please choose the ZIP file again.",
    );
  }
  if (signal.aborted) {
    throw (
      signal.reason ??
      new ArchiveIngestionError("CANCELLED", "Request was cancelled.")
    );
  }

  const value = formData.get("file");
  if (!(value instanceof File)) {
    throw new RequestError(
      "MISSING_UPLOAD",
      400,
      "Choose a ZIP archive to analyze.",
    );
  }
  if (!value.name.toLowerCase().endsWith(".zip")) {
    throw new RequestError(
      "UNSUPPORTED_FILE",
      415,
      "This tool accepts ZIP archives only.",
    );
  }
  if (!acceptedZipTypes.has(value.type.toLowerCase())) {
    throw new RequestError(
      "UNSUPPORTED_FILE",
      415,
      "The selected file is not identified as a ZIP archive.",
    );
  }
  if (value.size > PROCESSING_LIMITS.maxArchiveBytes) {
    throw new RequestError(
      "ARCHIVE_TOO_LARGE",
      413,
      `The archive exceeds the ${formatBytes(PROCESSING_LIMITS.maxArchiveBytes)} upload limit.`,
    );
  }
  return value;
}

function mapIngestionError(error: ArchiveIngestionError): RequestError {
  switch (error.code) {
    case "ARCHIVE_SIZE_LIMIT":
      return new RequestError(
        "ARCHIVE_TOO_LARGE",
        413,
        `The archive exceeds the ${formatBytes(PROCESSING_LIMITS.maxArchiveBytes)} upload limit.`,
      );
    case "ENTRY_COUNT_LIMIT":
    case "PATH_DEPTH_LIMIT":
    case "DIRECTORY_COUNT_LIMIT":
    case "EXPANDED_SIZE_LIMIT":
      return new RequestError(
        "ARCHIVE_LIMIT_EXCEEDED",
        413,
        "The archive exceeds a safety limit for entries, depth, or expanded content.",
      );
    case "DEADLINE_EXCEEDED":
      return new RequestError(
        "PROCESSING_TIMEOUT",
        408,
        "Archive processing took too long. Try a smaller project archive.",
      );
    case "CANCELLED":
      return new RequestError("CANCELLED", 499, "The upload was cancelled.");
    case "INVALID_ARCHIVE":
    case "INVALID_SNAPSHOT":
      return new RequestError(
        "INVALID_ARCHIVE",
        400,
        "This ZIP archive is damaged or could not be safely read.",
      );
    case "UNSAFE_PATH":
    case "DUPLICATE_PATH":
    case "UNSUPPORTED_ENTRY":
      return new RequestError(
        "INVALID_ARCHIVE",
        400,
        "The archive contains an unsafe or unsupported entry.",
      );
    default:
      return new RequestError(
        "INTERNAL_ERROR",
        500,
        "The archive could not be processed. Please try again.",
      );
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!tryAcquireAnalysisSlot()) {
    return errorResponse(
      "INTERNAL_ERROR",
      "Too many analyses are running. Please retry shortly.",
      503,
    );
  }
  const controller = new AbortController();
  const deadlineTimer = setTimeout(
    () =>
      controller.abort(
        new ArchiveIngestionError(
          "DEADLINE_EXCEEDED",
          "Analysis request exceeded its processing deadline.",
        ),
      ),
    PROCESSING_LIMITS.requestDeadlineMs,
  );
  const cancel = () =>
    controller.abort(
      new ArchiveIngestionError("CANCELLED", "Analysis request was cancelled."),
    );
  if (request.signal.aborted) {
    cancel();
  } else {
    request.signal.addEventListener("abort", cancel, { once: true });
  }

  try {
    const file = await getUpload(request, controller.signal);
    if (controller.signal.aborted) throw controller.signal.reason;
    const snapshot = await ingestZip(streamFile(file, controller.signal), {
      archiveName: file.name,
      signal: controller.signal,
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    const result = await analyzeRepository(snapshot, {
      archiveName: file.name,
      signal: controller.signal,
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    const reportId = createStoredReport(result);
    return Response.json(result, {
      headers: {
        "Cache-Control": "no-store",
        "X-Analysis-Report-ID": reportId,
      },
    });
  } catch (error) {
    if (error instanceof RequestError) {
      return errorResponse(error.code, error.message, error.status);
    }
    if (error instanceof ArchiveIngestionError) {
      const mapped = mapIngestionError(error);
      return errorResponse(mapped.code, mapped.message, mapped.status);
    }
    if (controller.signal.aborted) {
      if (controller.signal.reason instanceof ArchiveIngestionError) {
        const mapped = mapIngestionError(controller.signal.reason);
        return errorResponse(mapped.code, mapped.message, mapped.status);
      }
      return errorResponse("CANCELLED", "The upload was cancelled.", 499);
    }
    console.error(
      "Repository analysis request failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return errorResponse(
      "INTERNAL_ERROR",
      "The archive could not be analyzed. Please try again.",
      500,
    );
  } finally {
    clearTimeout(deadlineTimer);
    request.signal.removeEventListener("abort", cancel);
    releaseAnalysisSlot();
  }
}
