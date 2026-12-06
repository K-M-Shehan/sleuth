import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { ArchiveIngestionError } from "../../src/lib/archive/errors";
import { ingestZip } from "../../src/lib/archive/inspect-zip";
import { normalizeArchivePath } from "../../src/lib/archive/normalize-path";
import type { IngestionLimitOverrides } from "../../src/lib/archive/types";
import { createZip, type ZipEntryFixture } from "../fixtures/zip";

describe("archive path normalization", () => {
  it("preserves safe relative POSIX paths", () => {
    expect(normalizeArchivePath("src/index.ts", false)).toBe("src/index.ts");
    expect(normalizeArchivePath("src/", true)).toBe("src");
  });

  it.each([
    "/absolute.txt",
    "C:/drive.txt",
    "C:drive-relative.txt",
    "../outside.txt",
    "src/../../outside.txt",
    "src\\file.ts",
    "src//file.ts",
    "%2e%2e/outside.txt",
    "%252e%252e%252foutside.txt",
    "nul\0byte.txt",
  ])("rejects unsafe or ambiguous paths: %s", (path) => {
    expect(() => normalizeArchivePath(path, false)).toThrow(
      ArchiveIngestionError,
    );
  });
});

describe("ZIP ingestion", () => {
  let temporaryDirectoryParent: string;

  beforeEach(async () => {
    temporaryDirectoryParent = await mkdtemp(
      join(tmpdir(), "digital-archaeologist-tests-"),
    );
  });

  afterEach(async () => {
    await rm(temporaryDirectoryParent, { recursive: true, force: true });
  });

  async function ingest(
    entries: readonly ZipEntryFixture[],
    options: {
      archiveName?: string;
      limits?: IngestionLimitOverrides;
      input?: AsyncIterable<Uint8Array>;
    } = {},
  ) {
    const archive = createZip(entries);
    return ingestZip(options.input ?? Readable.from([archive]), {
      archiveName: options.archiveName ?? "upload.zip",
      temporaryDirectoryParent,
      ...(options.limits === undefined ? {} : { limits: options.limits }),
    });
  }

  async function expectTemporaryFilesRemoved() {
    expect(await readdir(temporaryDirectoryParent)).toEqual([]);
  }

  it("detects one repository root and preserves source line endings", async () => {
    const snapshot = await ingest([
      { name: "my-project/", kind: "directory" },
      {
        name: "my-project/package.json",
        content: Buffer.from('{"name":"demo"}'),
      },
      {
        name: "my-project/src/index.ts",
        content: Buffer.from("first\r\nsecond\r\n"),
      },
    ]);

    expect(snapshot.rootName).toBe("my-project");
    expect(snapshot.files.map((file) => file.path)).toEqual([
      "package.json",
      "src/index.ts",
    ]);
    expect(snapshot.files[0]?.metadata.extension).toBe(".json");
    expect(snapshot.files[1]?.metadata.language).toBe("typescript");
    expect(snapshot.files[1]?.content).toMatchObject({
      kind: "text",
      text: "first\r\nsecond\r\n",
    });
    expect(snapshot.directories).toEqual(["src"]);
    expect(snapshot.gitMetadata.availability).toBe("absent");
    await expectTemporaryFilesRemoved();
  });

  it("keeps paths when files are at the archive root", async () => {
    const snapshot = await ingest([
      { name: "README.md", content: Buffer.from("# Project") },
      { name: "index.js", content: Buffer.from("export {};") },
    ]);

    expect(snapshot.rootName).toBe("upload");
    expect(snapshot.files.map((file) => file.path)).toEqual([
      "README.md",
      "index.js",
    ]);
    expect(snapshot.files[1]?.metadata.language).toBe("javascript");
    await expectTemporaryFilesRemoved();
  });

  it("does not strip multiple top-level directories", async () => {
    const snapshot = await ingest([
      { name: "first/index.ts", content: Buffer.from("export {};") },
      { name: "second/app.js", content: Buffer.from("export {};") },
    ]);

    expect(snapshot.rootName).toBe("upload");
    expect(snapshot.files.map((file) => file.path)).toEqual([
      "first/index.ts",
      "second/app.js",
    ]);
    expect(snapshot.directories).toEqual(["first", "second"]);
    await expectTemporaryFilesRemoved();
  });

  it.each([
    "/absolute.txt",
    "C:/drive.txt",
    "../outside.txt",
    "%2e%2e/outside.txt",
    "%252e%252e%252foutside.txt",
    "nul\0byte.txt",
  ])("rejects unsafe ZIP member names: %s", async (name) => {
    await expect(
      ingest([{ name, content: Buffer.from("not written") }]),
    ).rejects.toBeInstanceOf(ArchiveIngestionError);
    await expectTemporaryFilesRemoved();
  });

  it("rejects archive paths deeper than the configured maximum", async () => {
    await expect(
      ingest([{ name: "one/two/three/file.ts", content: Buffer.from("x") }], {
        limits: { maxPathDepth: 3 },
      }),
    ).rejects.toMatchObject({ code: "PATH_DEPTH_LIMIT" });
    await expectTemporaryFilesRemoved();
  });

  it("enforces the implicit directory-count limit", async () => {
    await expect(
      ingest(
        [
          {
            name: "project/src/nested/file.ts",
            content: Buffer.from("export {};"),
          },
        ],
        { limits: { maxDirectoryCount: 1 } },
      ),
    ).rejects.toMatchObject({ code: "DIRECTORY_COUNT_LIMIT" });
    await expectTemporaryFilesRemoved();
  });

  it("rejects Windows separator paths and never writes outside its temp area", async () => {
    const escapedName = `escaped-${Date.now()}.txt`;
    const escapedPath = join(temporaryDirectoryParent, escapedName);
    await expect(
      ingest([
        {
          name: `..\\${escapedName}`,
          content: Buffer.from("must not escape"),
        },
      ]),
    ).rejects.toBeInstanceOf(ArchiveIngestionError);

    await expect(readdir(temporaryDirectoryParent)).resolves.toEqual([]);
    await expect(access(escapedPath)).rejects.toThrow();
  });

  it("rejects duplicate normalized paths", async () => {
    await expect(
      ingest([
        { name: "same.ts", content: Buffer.from("first") },
        { name: "same.ts", content: Buffer.from("second") },
      ]),
    ).rejects.toMatchObject({ code: "DUPLICATE_PATH" });
    await expectTemporaryFilesRemoved();
  });

  it.each([
    ["symlink", "link", "UNSUPPORTED_ENTRY"],
    ["fifo", "pipe", "UNSUPPORTED_ENTRY"],
  ] as const)("rejects %s entries", async (kind, name, code) => {
    await expect(
      ingest([{ name, kind, content: Buffer.from("target") }]),
    ).rejects.toMatchObject({ code });
    await expectTemporaryFilesRemoved();
  });

  it("rejects invalid and truncated ZIP archives", async () => {
    const malformed = Buffer.from("not a ZIP archive");
    await expect(
      ingest([], { input: Readable.from([malformed]) }),
    ).rejects.toMatchObject({ code: "INVALID_ARCHIVE" });

    const valid = createZip([
      { name: "file.txt", content: Buffer.from("contents") },
    ]);
    await expect(
      ingest([], {
        input: Readable.from([valid.subarray(0, valid.length - 8)]),
      }),
    ).rejects.toMatchObject({ code: "INVALID_ARCHIVE" });
    await expectTemporaryFilesRemoved();
  });

  it("enforces entry-count limits before scanning entry content", async () => {
    const snapshotPromise = ingest(
      [
        { name: "one.txt", content: Buffer.from("1") },
        { name: "two.txt", content: Buffer.from("2") },
        { name: "three.txt", content: Buffer.from("3") },
      ],
      { limits: { maxArchiveEntries: 2 } },
    );

    await expect(snapshotPromise).rejects.toMatchObject({
      code: "ENTRY_COUNT_LIMIT",
    });

    await expectTemporaryFilesRemoved();
  });

  it("enforces the compressed upload size while streaming to disk", async () => {
    await expect(
      ingest([{ name: "file.txt", content: Buffer.from("content") }], {
        limits: { maxArchiveBytes: 32 },
      }),
    ).rejects.toMatchObject({ code: "ARCHIVE_SIZE_LIMIT" });
    await expectTemporaryFilesRemoved();
  });

  it("detects an expanded-size discrepancy even when ZIP metadata understates it", async () => {
    const snapshot = await ingest([
      {
        name: "expanded.bin",
        content: Buffer.alloc(64, 0x41),
        compression: "deflate",
        declaredSizeBytes: 16,
      },
    ]);

    expect(snapshot.files[0]?.content).toMatchObject({
      kind: "unavailable",
      reason: "read-error",
    });
    expect(snapshot.diagnostics).toContainEqual(
      expect.objectContaining({ code: "entry-size-mismatch" }),
    );
    expect(snapshot.scan.truncated).toBe(true);
    await expectTemporaryFilesRemoved();
  });

  it("rejects archives with declared expanded size beyond the hard cap", async () => {
    await expect(
      ingest(
        [
          {
            name: "expanded.bin",
            content: Buffer.alloc(64, 0x41),
            compression: "deflate",
          },
        ],
        { limits: { maxExpandedBytes: 16 } },
      ),
    ).rejects.toMatchObject({
      code: "EXPANDED_SIZE_LIMIT",
    });
    await expectTemporaryFilesRemoved();
  });

  it("keeps oversized files in the inventory and reports a partial scan", async () => {
    const snapshot = await ingest(
      [{ name: "large.ts", content: Buffer.from("123456") }],
      { limits: { maxFileBytes: 4 } },
    );

    expect(snapshot.files[0]?.content).toMatchObject({
      kind: "unavailable",
      reason: "file-size-limit",
    });
    expect(snapshot.scan).toMatchObject({
      totalExpandedBytes: 6,
      truncated: true,
    });
    expect(snapshot.diagnostics).toContainEqual(
      expect.objectContaining({ code: "file-size-limit", path: "large.ts" }),
    );
    await expectTemporaryFilesRemoved();
  });

  it("keeps binaries and invalid UTF-8 out of text content", async () => {
    const snapshot = await ingest([
      {
        name: "image.png",
        content: Buffer.from("89504e470d0a1a0a0000", "hex"),
      },
      { name: "invalid.txt", content: Buffer.from([0xff, 0xfe, 0xfd]) },
    ]);

    expect(snapshot.files[0]?.content).toMatchObject({
      kind: "binary",
      detection: "known-signature",
    });
    expect(snapshot.files[1]?.content).toMatchObject({
      kind: "binary",
      detection: "invalid-utf8",
    });
    expect(snapshot.diagnostics).toContainEqual(
      expect.objectContaining({ code: "invalid-utf8", path: "invalid.txt" }),
    );
    await expectTemporaryFilesRemoved();
  });

  it("reports when the total text budget prevents decoding a file", async () => {
    const snapshot = await ingest(
      [{ name: "readme.txt", content: Buffer.from("0123456789") }],
      { limits: { maxTotalTextBytes: 4 } },
    );

    expect(snapshot.files[0]?.content).toMatchObject({
      kind: "unavailable",
      reason: "text-budget-exceeded",
    });
    expect(snapshot.scan.truncated).toBe(true);
    await expectTemporaryFilesRemoved();
  });

  it("accepts an empty repository", async () => {
    const snapshot = await ingest([]);

    expect(snapshot.rootName).toBe("upload");
    expect(snapshot.files).toEqual([]);
    expect(snapshot.directories).toEqual([]);
    expect(snapshot.scan.entriesSeen).toBe(0);
    expect(snapshot.gitMetadata.availability).toBe("absent");
    await expectTemporaryFilesRemoved();
  });

  it("detects and excludes Git metadata without interpreting it as source", async () => {
    const snapshot = await ingest([
      { name: "repo/", kind: "directory" },
      { name: "repo/.git/", kind: "directory" },
      {
        name: "repo/.git/config",
        content: Buffer.from([0, 1, 2, 3]),
      },
      { name: "repo/src/index.ts", content: Buffer.from("export {};") },
    ]);

    expect(snapshot.gitMetadata.availability).toBe("available");
    expect(snapshot.files.map((file) => file.path)).toEqual(["src/index.ts"]);
    expect(snapshot.directories).toEqual(["src"]);
    expect(snapshot.scan.totalExpandedBytes).toBe(14);
    await expectTemporaryFilesRemoved();
  });

  it("rejects a corrupt entry checksum and cleans staged data", async () => {
    await expect(
      ingest([
        {
          name: "corrupt.txt",
          content: Buffer.from("corrupted"),
          corruptPayload: true,
        },
      ]),
    ).resolves.toMatchObject({
      scan: { truncated: true },
      files: [
        {
          content: { kind: "unavailable", reason: "read-error" },
        },
      ],
    });
    await expectTemporaryFilesRemoved();
  });

  it("records a truncated entry as unavailable", async () => {
    const snapshot = await ingest([
      {
        name: "truncated.txt",
        content: Buffer.from("truncated"),
        truncatedPayloadBytes: 3,
      },
    ]);

    expect(snapshot.scan.truncated).toBe(true);
    expect(snapshot.files[0]?.content).toMatchObject({
      kind: "unavailable",
      reason: "read-error",
    });
    await expectTemporaryFilesRemoved();
  });

  it("enforces the request deadline and removes temporary data", async () => {
    async function* delayedArchive() {
      await new Promise((resolve) => setTimeout(resolve, 100));
      yield createZip([{ name: "late.txt", content: Buffer.from("late") }]);
    }

    await expect(
      ingest([], {
        input: delayedArchive(),
        limits: { requestDeadlineMs: 20 },
      }),
    ).rejects.toMatchObject({ code: "DEADLINE_EXCEEDED" });
    await expectTemporaryFilesRemoved();
  });

  it("enforces the snapshot-scan deadline and removes temporary data", async () => {
    const entries = Array.from({ length: 1_000 }, (_, index) => ({
      name: `file-${index}.ts`,
      content: Buffer.from("x"),
    }));
    await expect(
      ingest(entries, {
        limits: { analysisDeadlineMs: 1 },
      }),
    ).rejects.toMatchObject({ code: "DEADLINE_EXCEEDED" });
    await expectTemporaryFilesRemoved();
  });

  it("cleans temporary data when the request is cancelled", async () => {
    const controller = new AbortController();
    async function* delayedArchive() {
      await new Promise((resolve) => setTimeout(resolve, 100));
      yield createZip([{ name: "cancelled.txt", content: Buffer.from("x") }]);
    }

    setTimeout(() => controller.abort(), 10);
    const cancelled = ingestZip(delayedArchive(), {
      archiveName: "upload.zip",
      temporaryDirectoryParent,
      signal: controller.signal,
    });
    await expect(cancelled).rejects.toMatchObject({ code: "CANCELLED" });
    await expectTemporaryFilesRemoved();
  });
});
