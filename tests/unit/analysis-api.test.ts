import { afterEach, describe, expect, it, vi } from "vitest";

import * as analysis from "../../src/lib/analysis/orchestrator";
import { PROCESSING_LIMITS } from "../../src/lib/analysis/limits";
import { analysisResultSchema } from "../../src/lib/analysis/schema";
import { createZip } from "../fixtures/zip";
import {
  clearStoredReports,
  createStoredReport,
  getStoredReport,
  getStoredReportCount,
  removeExpiredReports,
  REPORT_STORE_LIMITS,
} from "../../src/lib/analysis/report-store";
import {
  getActiveAnalysisRequestCount,
  MAX_CONCURRENT_ANALYSIS_REQUESTS,
  resetAnalysisSlots,
  tryAcquireAnalysisSlot,
} from "../../src/lib/analysis/request-limits";

import { POST } from "../../src/app/api/analyses/route";
import { GET as GET_REPORT } from "../../src/app/api/analyses/[reportId]/route";

function multipartRequest(
  entries: readonly { name: string; content: Uint8Array }[] | undefined,
  filename = "sample.zip",
): Request {
  const formData = new FormData();
  if (entries !== undefined) {
    formData.append(
      "file",
      new File([new Uint8Array(createZip(entries))], filename, {
        type: "application/zip",
      }),
    );
  }
  return new Request("http://localhost/api/analyses", {
    method: "POST",
    body: formData,
  });
}

async function responseError(response: Response) {
  return (await response.json()) as {
    error: { code: string; message: string };
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  clearStoredReports();
  resetAnalysisSlots();
});

describe("POST /api/analyses", () => {
  it("rejects new analyses when the process concurrency limit is exhausted", async () => {
    for (let index = 0; index < MAX_CONCURRENT_ANALYSIS_REQUESTS; index += 1) {
      expect(tryAcquireAnalysisSlot()).toBe(true);
    }
    expect(getActiveAnalysisRequestCount()).toBe(
      MAX_CONCURRENT_ANALYSIS_REQUESTS,
    );
    expect(tryAcquireAnalysisSlot()).toBe(false);

    const response = await POST(
      multipartRequest([
        { name: "project/index.ts", content: Buffer.from("export {};\n") },
      ]),
    );
    expect(response.status).toBe(503);
  });

  it("returns reports by an opaque identifier and rejects invalid or expired identifiers", async () => {
    const postResponse = await POST(
      multipartRequest([
        { name: "project/index.ts", content: Buffer.from("export {};\n") },
      ]),
    );
    expect(postResponse.status).toBe(200);
    const reportId = postResponse.headers.get("X-Analysis-Report-ID");
    expect(reportId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    if (reportId === null) throw new Error("Missing report identifier");

    const getResponse = await GET_REPORT(
      new Request(`http://localhost/api/analyses/${reportId}`),
      { params: Promise.resolve({ reportId }) },
    );
    expect(getResponse.status).toBe(200);

    const invalidResponse = await GET_REPORT(
      new Request("http://localhost/api/analyses/not-a-uuid"),
      { params: Promise.resolve({ reportId: "../private/file" }) },
    );
    expect(invalidResponse.status).toBe(404);
  });

  it("expires, bounds, and evicts process-local reports", async () => {
    const postResponse = await POST(
      multipartRequest([
        { name: "project/index.ts", content: Buffer.from("export {};\n") },
      ]),
    );
    const result = await postResponse.json();
    clearStoredReports();

    const now = 1_000_000;
    const ids: string[] = [];
    for (
      let index = 0;
      index < REPORT_STORE_LIMITS.maxReports + 3;
      index += 1
    ) {
      ids.push(createStoredReport(result, now));
    }
    expect(getStoredReportCount(now)).toBe(REPORT_STORE_LIMITS.maxReports);
    expect(getStoredReport(ids[0] ?? "", now)).toBeUndefined();

    const id = ids.at(-1);
    if (id === undefined) throw new Error("Missing report fixture");
    expect(getStoredReport(id, now)).toBeDefined();
    expect(
      getStoredReport(id, now + REPORT_STORE_LIMITS.ttlMs),
    ).toBeUndefined();
    expect(removeExpiredReports(now + REPORT_STORE_LIMITS.ttlMs)).toBe(0);
  });
  it("returns a structured error when no file is provided", async () => {
    const response = await POST(multipartRequest(undefined));

    expect(response.status).toBe(400);
    expect(await responseError(response)).toMatchObject({
      error: { code: "MISSING_UPLOAD" },
    });
  });

  it("rejects non-ZIP file names before archive processing", async () => {
    const response = await POST(
      multipartRequest(
        [{ name: "file.txt", content: Buffer.from("plain text") }],
        "file.txt",
      ),
    );

    expect(response.status).toBe(415);
    expect(await responseError(response)).toMatchObject({
      error: { code: "UNSUPPORTED_FILE" },
    });
  });

  it("rejects a request exceeding the bounded multipart allowance", async () => {
    const request = new Request("http://localhost/api/analyses", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=test",
        "content-length": String(
          PROCESSING_LIMITS.maxArchiveBytes + 128 * 1024 + 1,
        ),
      },
      body: "not read",
    });
    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(await responseError(response)).toMatchObject({
      error: { code: "ARCHIVE_TOO_LARGE" },
    });
  });

  it("rejects a file that exceeds the archive limit", async () => {
    const formData = new FormData();
    formData.append(
      "file",
      new File(
        [new Uint8Array(PROCESSING_LIMITS.maxArchiveBytes + 1)],
        "too-large.zip",
        { type: "application/zip" },
      ),
    );
    const response = await POST(
      new Request("http://localhost/api/analyses", {
        method: "POST",
        body: formData,
      }),
    );

    expect(response.status).toBe(413);
    expect(await responseError(response)).toMatchObject({
      error: { code: "ARCHIVE_TOO_LARGE" },
    });
  });

  it("rejects corrupted ZIP data without exposing internal details", async () => {
    const formData = new FormData();
    formData.append(
      "file",
      new File(
        [new Uint8Array(Buffer.from("not actually a zip"))],
        "broken.zip",
        {
          type: "application/zip",
        },
      ),
    );
    const response = await POST(
      new Request("http://localhost/api/analyses", {
        method: "POST",
        body: formData,
      }),
    );
    const body = await responseError(response);

    expect(response.status).toBe(400);
    expect(body.error.code).toBe("INVALID_ARCHIVE");
    expect(JSON.stringify(body)).not.toMatch(/stack|node_modules|\/tmp\//i);
  });

  it("returns a validated report for a valid uploaded project archive", async () => {
    const response = await POST(
      multipartRequest([
        {
          name: "project/src/index.ts",
          content: Buffer.from("// TODO: verify endpoint\nexport {};\n"),
        },
        {
          name: "project/package.json",
          content: Buffer.from('{"name":"endpoint-sample"}'),
        },
      ]),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(analysisResultSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      schemaVersion: 1,
      repository: { rootName: "project", fileCount: 2 },
      report: {
        fingerprint: {
          manifests: [expect.objectContaining({ path: "package.json" })],
        },
      },
    });
  });

  it("maps analysis failures to a generic response without a stack or path", async () => {
    vi.spyOn(analysis, "analyzeRepository").mockRejectedValue(
      new Error("failed at /srv/private/project with stack trace"),
    );
    const response = await POST(
      multipartRequest([
        { name: "project/index.ts", content: Buffer.from("export {};\n") },
      ]),
    );
    const body = await responseError(response);

    expect(response.status).toBe(500);
    expect(body.error).toEqual({
      code: "INTERNAL_ERROR",
      message: "The archive could not be analyzed. Please try again.",
    });
    expect(JSON.stringify(body)).not.toMatch(/private|stack|srv/i);
  });

  it("handles cancellation without exposing implementation details", async () => {
    const controller = new AbortController();
    const request = multipartRequest(undefined);
    const cancelledRequest = new Request(request, {
      signal: controller.signal,
    });
    controller.abort();

    const response = await POST(cancelledRequest);

    expect(response.status).toBe(499);
    expect(await responseError(response)).toMatchObject({
      error: { code: "CANCELLED" },
    });
  });
});
