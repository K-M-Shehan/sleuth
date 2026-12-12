import { describe, expect, it } from "vitest";

import { mapDependencyGraph } from "../../src/components/analysis-report/graph-model";
import {
  getEvidenceMap,
  getFindingMap,
  getUnfinishedWork,
} from "../../src/components/analysis-report/report-utils";
import { analyzeRepository } from "../../src/lib/analysis/orchestrator";
import {
  analysisResultSchema,
  repositorySnapshotSchema,
} from "../../src/lib/analysis/schema";

async function analyzeFiles(files: Record<string, string>) {
  const repositoryFiles = Object.entries(files).map(([path, text]) => {
    const bytes = Buffer.byteLength(text, "utf8");
    const extension = path.includes(".")
      ? path.slice(path.lastIndexOf(".")).toLowerCase()
      : undefined;
    const language =
      extension !== undefined &&
      [".js", ".jsx", ".mjs", ".cjs"].includes(extension)
        ? "javascript"
        : extension !== undefined &&
            [".ts", ".tsx", ".mts", ".cts"].includes(extension)
          ? "typescript"
          : undefined;
    return {
      path,
      metadata: {
        sizeBytes: bytes,
        compressedSizeBytes: bytes,
        ...(extension === undefined ? {} : { extension }),
        ...(language === undefined ? {} : { language }),
      },
      content: {
        kind: "text" as const,
        text,
        bytesRead: bytes,
        truncated: false,
      },
    };
  });
  const directories = new Set<string>();
  for (const file of repositoryFiles) {
    const parts = file.path.split("/");
    parts.pop();
    while (parts.length > 0) {
      directories.add(parts.join("/"));
      parts.pop();
    }
  }
  const totalBytes = repositoryFiles.reduce(
    (total, file) => total + file.metadata.sizeBytes,
    0,
  );
  const snapshot = repositorySnapshotSchema.parse({
    schemaVersion: 1,
    rootName: "test-project",
    files: repositoryFiles,
    directories: [...directories],
    gitMetadata: { availability: "absent" },
    scan: {
      entriesSeen: repositoryFiles.length + directories.size,
      totalExpandedBytes: totalBytes,
      textBytesRead: totalBytes,
      truncated: false,
    },
    diagnostics: [],
  });
  const result = await analyzeRepository(snapshot, {
    analyzedAt: new Date("2026-01-02T03:04:05.000Z"),
  });
  expect(analysisResultSchema.safeParse(result).success).toBe(true);
  return result;
}

describe("report dashboard data mapping", () => {
  it("uses schema-compatible report fields for overview and finding evidence", async () => {
    const result = await analyzeFiles({
      "package.json": JSON.stringify({
        name: "test-project",
        dependencies: { react: "^19.0.0" },
      }),
      "src/index.ts": [
        'import "./feature";',
        'import "react";',
        'import "./missing";',
        "// TODO: verify the report",
      ].join("\n"),
      "src/feature.ts": "export const feature = true;\n",
    });

    expect(result.repository.fileCount).toBe(3);
    expect(result.report.fingerprint.manifests[0]?.path).toBe("package.json");
    expect(result.report.architecture.resolvedInternalEdgeCount).toBe(1);
    expect(result.report.architecture.unresolvedEdgeCount).toBe(1);

    const findingMap = getFindingMap(result);
    const evidenceMap = getEvidenceMap(result);
    const unfinishedWork = getUnfinishedWork(result);
    expect(unfinishedWork).toHaveLength(1);
    const finding = unfinishedWork[0];
    expect(finding).toBeDefined();
    if (finding === undefined) throw new Error("Missing test finding");

    expect(findingMap.get(finding.id)).toEqual(finding);
    expect(finding.evidenceIds).toHaveLength(1);
    expect(evidenceMap.get(finding.evidenceIds[0] ?? "")).toMatchObject({
      source: "file",
      path: "src/index.ts",
      lineStart: 4,
      excerpt: "// TODO: verify the report",
    });
  });

  it("maps internal edges and keeps opaque imports distinct from repository files", async () => {
    const result = await analyzeFiles({
      "src/index.ts": [
        'import "./feature";',
        'import "react";',
        'import "./missing";',
      ].join("\n"),
      "src/feature.ts": "export {};\n",
    });
    const mapped = mapDependencyGraph(result.report.dependencyGraph);
    const fileNodes = mapped.nodes.filter((node) => node.data.kind === "file");
    const referenceNodes = mapped.nodes.filter(
      (node) => node.data.kind === "reference",
    );

    expect(fileNodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["src/index.ts", "src/feature.ts"]),
    );
    expect(referenceNodes).toHaveLength(2);
    expect(mapped.edges).toHaveLength(3);
    expect(
      mapped.edges.find((edge) => edge.data?.resolution === "resolved"),
    ).toMatchObject({
      source: "src/index.ts",
      target: "src/feature.ts",
    });
    for (const edge of mapped.edges.filter(
      (item) => item.data?.resolution !== "resolved",
    )) {
      expect(edge.target).toMatch(/^reference:/);
      expect(fileNodes.some((node) => node.id === edge.target)).toBe(false);
    }
  });

  it("supports empty repositories and caps large graphs for browser rendering", async () => {
    const emptyResult = await analyzeFiles({
      "README.md": "# No source graph\n",
    });
    expect(emptyResult.report.dependencyGraph.nodes).toEqual([]);
    expect(
      mapDependencyGraph(emptyResult.report.dependencyGraph),
    ).toMatchObject({
      nodes: [],
      edges: [],
      hiddenFileNodeCount: 0,
      hiddenEdgeCount: 0,
    });

    const files: Record<string, string> = {};
    for (let index = 0; index < 205; index += 1) {
      const current = `src/module-${String(index).padStart(3, "0")}.ts`;
      const next = `./module-${String(index + 1).padStart(3, "0")}`;
      files[current] = index === 204 ? "export {};\n" : `import "${next}";\n`;
    }
    const largeResult = await analyzeFiles(files);
    const mapped = mapDependencyGraph(largeResult.report.dependencyGraph);

    expect(largeResult.report.dependencyGraph.nodes).toHaveLength(205);
    expect(
      mapped.nodes.filter((node) => node.data.kind === "file"),
    ).toHaveLength(200);
    expect(mapped.hiddenFileNodeCount).toBe(5);
    expect(mapped.nodes.length).toBeLessThanOrEqual(250);
    expect(mapped.edges.length).toBeLessThanOrEqual(500);
    expect(mapped.hiddenEdgeCount).toBeGreaterThan(0);
  });
});
