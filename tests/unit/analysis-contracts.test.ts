import { describe, expect, it } from "vitest";

import {
  analysisResultSchema,
  moduleContributionSchema,
  repositorySnapshotSchema,
} from "../../src/lib/analysis/schema";

const validSnapshot = {
  schemaVersion: 1,
  rootName: "project",
  files: [
    {
      path: "src/index.ts",
      metadata: { sizeBytes: 18, compressedSizeBytes: 12 },
      content: {
        kind: "text",
        text: "export const app = 1;",
        bytesRead: 18,
        truncated: false,
      },
    },
  ],
  directories: ["src"],
  gitMetadata: { availability: "absent" },
  scan: {
    entriesSeen: 2,
    totalExpandedBytes: 18,
    textBytesRead: 18,
    truncated: false,
  },
  diagnostics: [],
};

const emptyContribution = (module: string) => ({
  module,
  status: "complete",
  findings: [],
  evidence: [],
  diagnostics: [],
});

const validAnalysisResult = {
  schemaVersion: 1,
  analysisId: "analysis-001",
  repository: {
    archiveName: "project.zip",
    rootName: "project",
    analyzedAt: "2026-12-06T08:30:00.000Z",
    fileCount: 1,
    directoryCount: 1,
    truncated: false,
  },
  diagnostics: [],
  modules: {
    inventory: emptyContribution("inventory"),
    languages: emptyContribution("languages"),
    frameworks: emptyContribution("frameworks"),
    dependencies: emptyContribution("dependencies"),
    todos: emptyContribution("todos"),
    imports: emptyContribution("imports"),
    "git-history": {
      ...emptyContribution("git-history"),
      status: "skipped",
      diagnostics: [
        {
          phase: "analysis",
          code: "git-metadata-absent",
          severity: "info",
          message: "No Git metadata was included in the archive.",
          module: "git-history",
        },
      ],
    },
  },
  report: {
    projectSummary:
      "project contains 1 files and 1 directories; TypeScript (1); no framework indicators were detected.",
    fingerprint: {
      fileCount: 1,
      directoryCount: 1,
      sourceFileCount: 1,
      languages: [
        {
          language: "TypeScript",
          fileCount: 1,
          percentage: 100,
          evidenceIds: [],
        },
      ],
      manifests: [],
      packageManagers: [],
      frameworks: [],
      configurations: [],
    },
    importantFindingIds: [],
    unfinishedWorkFindingIds: [],
    dependencyGraph: {
      nodes: [{ path: "src/index.ts", language: "typescript" }],
      edges: [],
    },
    architecture: {
      moduleCount: 1,
      resolvedInternalEdgeCount: 0,
      unresolvedEdgeCount: 0,
      degrees: [{ path: "src/index.ts", inDegree: 0, outDegree: 0 }],
      highlyConnectedModules: [],
      potentialHotspots: [],
      circularDependencies: [],
    },
    limitations: [],
  },
};

describe("repository snapshot schema", () => {
  it("accepts bounded text files and a ZIP with no Git metadata", () => {
    const result = repositorySnapshotSchema.safeParse(validSnapshot);

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.gitMetadata.availability).toBe("absent");
    }
  });

  it.each(["../outside.txt", "/absolute.txt", "src\\file.ts", "src//file.ts"])(
    "rejects a non-normalized file path: %s",
    (path) => {
      const result = repositorySnapshotSchema.safeParse({
        ...validSnapshot,
        files: [{ ...validSnapshot.files[0], path }],
      });

      expect(result.success).toBe(false);
    },
  );

  it("rejects duplicated paths across files and directories", () => {
    const result = repositorySnapshotSchema.safeParse({
      ...validSnapshot,
      directories: ["src", "src/index.ts"],
    });

    expect(result.success).toBe(false);
  });

  it("rejects text content beyond the configured bound", () => {
    const result = repositorySnapshotSchema.safeParse({
      ...validSnapshot,
      files: [
        {
          ...validSnapshot.files[0],
          content: {
            kind: "text",
            text: "x".repeat(1_000_001),
            bytesRead: 1,
            truncated: false,
          },
        },
      ],
    });

    expect(result.success).toBe(false);
  });
});

describe("module contribution schema", () => {
  it("requires evidence references to resolve within the owning module", () => {
    const result = moduleContributionSchema.safeParse({
      module: "todos",
      status: "complete",
      evidence: [
        {
          id: "evidence:todos:todo-1",
          source: "file",
          path: "src/index.ts",
          lineStart: 1,
          lineEnd: 1,
          excerpt: "// TODO: finish this",
        },
      ],
      findings: [
        {
          id: "finding:todos:todo-1",
          kind: "fact",
          category: "unfinished-work",
          title: "TODO marker",
          summary: "A TODO marker appears in the source.",
          evidenceIds: ["evidence:todos:todo-1"],
        },
      ],
      diagnostics: [],
    });

    expect(result.success).toBe(true);
  });

  it("rejects findings with missing evidence references", () => {
    const result = moduleContributionSchema.safeParse({
      ...emptyContribution("todos"),
      findings: [
        {
          id: "finding:todos:todo-1",
          kind: "fact",
          category: "unfinished-work",
          title: "TODO marker",
          summary: "A TODO marker appears in the source.",
          evidenceIds: ["evidence:todos:missing"],
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects evidence owned by a different module", () => {
    const result = moduleContributionSchema.safeParse({
      ...emptyContribution("todos"),
      evidence: [
        {
          id: "evidence:imports:import-1",
          source: "file",
          path: "src/index.ts",
        },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("requires partial and failed outcomes to explain their status", () => {
    const skippedWithoutReason = moduleContributionSchema.safeParse({
      ...emptyContribution("git-history"),
      status: "skipped",
    });
    const failedWithoutError = moduleContributionSchema.safeParse({
      ...emptyContribution("imports"),
      status: "failed",
      diagnostics: [
        {
          phase: "analysis",
          code: "parser-unavailable",
          severity: "warning",
          message: "The parser could not analyze a file.",
          module: "imports",
        },
      ],
    });

    expect(skippedWithoutReason.success).toBe(false);
    expect(failedWithoutError.success).toBe(false);
  });

  it("requires confidence for hypotheses and evidence for every finding", () => {
    const missingConfidence = moduleContributionSchema.safeParse({
      ...emptyContribution("frameworks"),
      findings: [
        {
          id: "finding:frameworks:framework-1",
          kind: "hypothesis",
          category: "framework",
          title: "Possible framework",
          summary: "This may be a framework project.",
          evidenceIds: ["evidence:frameworks:config-1"],
        },
      ],
    });
    const noEvidence = moduleContributionSchema.safeParse({
      ...emptyContribution("frameworks"),
      findings: [
        {
          id: "finding:frameworks:framework-1",
          kind: "fact",
          category: "framework",
          title: "Framework detected",
          summary: "A framework is present.",
          evidenceIds: [],
        },
      ],
    });

    expect(missingConfidence.success).toBe(false);
    expect(noEvidence.success).toBe(false);
  });
});

describe("analysis result schema", () => {
  it("accepts module-owned results with Git gracefully skipped", () => {
    const result = analysisResultSchema.safeParse(validAnalysisResult);

    expect(result.success).toBe(true);
  });

  it("rejects findings that reference absent evidence", () => {
    const result = analysisResultSchema.safeParse({
      ...validAnalysisResult,
      modules: {
        ...validAnalysisResult.modules,
        todos: {
          ...emptyContribution("todos"),
          findings: [
            {
              id: "finding:todos:orphan",
              kind: "fact",
              category: "unfinished-work",
              title: "TODO marker",
              summary: "A TODO marker appears in the source.",
              evidenceIds: ["evidence:todos:missing"],
            },
          ],
        },
      },
    });

    expect(result.success).toBe(false);
  });
});
