import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";

import {
  analyzeRepository,
  executeModuleSafely,
} from "../../src/lib/analysis/orchestrator";
import { PROCESSING_LIMITS } from "../../src/lib/analysis/limits";
import { scanManifests } from "../../src/lib/analysis/manifests";
import type {
  AnalysisContext,
  AnalysisModule,
} from "../../src/lib/analysis/module-contract";
import {
  analysisResultSchema,
  repositorySnapshotSchema,
  type RepositorySnapshot,
} from "../../src/lib/analysis/schema";
import { inventoryModule } from "../../src/lib/analysis/modules/inventory";

function makeSnapshot(
  files: Record<string, string>,
  gitAvailability: RepositorySnapshot["gitMetadata"]["availability"] = "absent",
): RepositorySnapshot {
  const fileEntries = Object.entries(files).map(([path, text]) => {
    const bytes = Buffer.byteLength(text, "utf8");
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
    const language = [".js", ".jsx", ".mjs", ".cjs"].includes(extension)
      ? "javascript"
      : [".ts", ".tsx", ".mts", ".cts"].includes(extension)
        ? "typescript"
        : undefined;
    return {
      path,
      metadata: {
        sizeBytes: bytes,
        compressedSizeBytes: bytes,
        ...(extension.startsWith(".") ? { extension } : {}),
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
  for (const { path } of fileEntries) {
    const components = path.split("/");
    components.pop();
    while (components.length > 0) {
      directories.add(components.join("/"));
      components.pop();
    }
  }
  const directoryList = [...directories].sort();
  const expandedBytes = fileEntries.reduce(
    (total, file) => total + file.metadata.sizeBytes,
    0,
  );
  return repositorySnapshotSchema.parse({
    schemaVersion: 1,
    rootName: "sample",
    files: fileEntries,
    directories: directoryList,
    gitMetadata: { availability: gitAvailability },
    scan: {
      entriesSeen: fileEntries.length + directoryList.length,
      totalExpandedBytes: expandedBytes,
      textBytesRead: expandedBytes,
      truncated: false,
    },
    diagnostics: [],
  });
}

const sampleSnapshot = () =>
  makeSnapshot(
    {
      "package.json": JSON.stringify(
        {
          name: "sample",
          packageManager: "pnpm@9.0.0",
          dependencies: {
            react: "^19.0.0",
            next: "^15.0.0",
            express: "^5.0.0",
          },
        },
        null,
        2,
      ),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["src/*"] } },
      }),
      "requirements.txt": "fastapi>=0.110\nuvicorn[standard]==0.30.0\n",
      "pom.xml": [
        "<project>",
        "  <dependencies>",
        "    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter</artifactId><version>3</version></dependency>",
        "  </dependencies>",
        "</project>",
      ].join("\n"),
      "Cargo.toml": '[dependencies]\naxum = "0.7"\n',
      "CMakeLists.txt":
        "cmake_minimum_required(VERSION 3.20)\nfind_package(Qt6 REQUIRED)\n",
      "src/index.ts": [
        'import React from "react";',
        'import { feature } from "./lib/feature";',
        'import "./lib/feature";',
        'import { missing } from "./missing";',
        'import "/src/aliased";',
        'export { utility } from "./lib/utils";',
        'import type { Shared } from "./types";',
        'const load = () => import("./lazy");',
        'const common = require("./lib/feature");',
        'const text = "TODO in a string is ignored";',
        "// TODO: add user-facing tests",
        "export const app = feature + React + missing + utility + common + text + load;",
      ].join("\n"),
      "src/lib/feature.ts": [
        'import { utility } from "./utils";',
        'import { app } from "../index";',
        "export const feature = utility + app;",
        "// XXX: remove the temporary workaround",
        "/* BUG: verify this recursion path */",
      ].join("\n"),
      "src/lib/utils/index.ts": "export const utility = 1;\n",
      "src/types.ts": "export type Shared = string;\n",
      "src/lazy.ts": "export const loaded = true;\n",
      "src/consumer.ts": 'import "./lib/feature";\n',
      "src/broken.ts": "import {",
      "src/notes.py":
        '# FIXME: validate request data\ntext = "TODO is not a comment"\n',
      "README.md": "<!-- HACK: document a caveat -->\n",
      "Main.java": "class Main {}\n",
      "main.c": "int main(void) { return 0; }\n",
      "main.cpp": "int main() { return 0; }\n",
      "main.rs": "fn main() {}\n",
    },
    "available",
  );

describe("deterministic archaeological analysis", () => {
  it("fingerprints languages, manifests, package managers, configurations, and cautious framework indicators", async () => {
    const result = await analyzeRepository(sampleSnapshot(), {
      analyzedAt: new Date("2026-01-02T03:04:05.000Z"),
    });
    const fingerprint = result.report.fingerprint;

    expect(fingerprint.languages.map(({ language }) => language)).toEqual(
      expect.arrayContaining([
        "TypeScript",
        "Python",
        "Java",
        "C",
        "C++",
        "Rust",
      ]),
    );
    expect(fingerprint.manifests.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        "package.json",
        "requirements.txt",
        "pom.xml",
        "Cargo.toml",
        "CMakeLists.txt",
      ]),
    );
    expect(fingerprint.packageManagers.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["pnpm", "pip", "maven", "cargo", "cmake"]),
    );
    expect(fingerprint.frameworks.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "React",
        "Next.js",
        "Express",
        "FastAPI",
        "Spring Boot",
        "Axum",
        "Qt",
      ]),
    );
    expect(
      fingerprint.frameworks.find(({ name }) => name === "React")?.rationale,
    ).toContain("does not prove");
    expect(fingerprint.configurations.map(({ path }) => path)).toContain(
      "tsconfig.json",
    );
    expect(result.modules.dependencies.findings).toHaveLength(5);
  });

  it("detects TODO-family comments with stable paths and line-number evidence", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const findings = result.modules.todos.findings;

    expect(findings.map(({ title }) => title)).toEqual(
      expect.arrayContaining([
        "TODO marker",
        "FIXME marker",
        "HACK marker",
        "XXX marker",
        "BUG marker",
      ]),
    );
    expect(findings).toHaveLength(5);
    for (const finding of findings) {
      const evidence = result.modules.todos.evidence.find(
        (item) => item.id === finding.evidenceIds[0],
      );
      expect(evidence).toMatchObject({
        source: "file",
        path: expect.any(String),
        lineStart: expect.any(Number),
        lineEnd: expect.any(Number),
        excerpt: expect.any(String),
      });
    }
    expect(
      findings.find(({ title }) => title === "TODO marker")?.severity,
    ).toBe("info");
  });

  it("ignores comment-like strings and preserves comment lines across CR-only input", async () => {
    const snapshot = makeSnapshot({
      "src/main.c": [
        'const char *url = "https://example.com/TODO";',
        String.raw`const char *escaped = "escaped \" // FIXME";`,
        "// HACK genuine",
        "/*",
        "  XXX multiline",
        "*/",
      ].join("\r"),
      "src/app.py": [
        'message = "# TODO"',
        String.raw`quote = "escaped \" # HACK"`,
        'description = """first',
        "# BUG in multiline string",
        'last"""',
        "# FIXME genuine",
      ].join("\r"),
      "src/config.yaml": [
        'quoted: "# TODO"',
        "message: |",
        "  # FIXME in block scalar",
        "# HACK genuine",
      ].join("\r"),
      "src/query.sql": [
        "SELECT '-- TODO' AS message;",
        "SELECT 'escaped ''-- HACK' AS message;",
        "SELECT 'first",
        "-- FIXME in multiline string",
        "last';",
        "-- BUG genuine",
      ].join("\r"),
    });
    const result = await analyzeRepository(snapshot);
    const markers = result.modules.todos.findings.map((finding) => {
      const evidence = result.modules.todos.evidence.find(
        (item) => item.id === finding.evidenceIds[0],
      );
      return {
        marker: finding.title,
        path: evidence?.source === "file" ? evidence.path : undefined,
        line: evidence?.source === "file" ? evidence.lineStart : undefined,
      };
    });

    expect(markers).toEqual([
      { marker: "FIXME marker", path: "src/app.py", line: 6 },
      { marker: "HACK marker", path: "src/config.yaml", line: 4 },
      { marker: "HACK marker", path: "src/main.c", line: 3 },
      { marker: "XXX marker", path: "src/main.c", line: 5 },
      { marker: "BUG marker", path: "src/query.sql", line: 6 },
    ]);
  });

  it("enforces the TODO budget while scanning across files", async () => {
    const maximum = PROCESSING_LIMITS.maxTodoFindings;
    const snapshot = makeSnapshot({
      "a.ts": "// TODO first file\n".repeat(Math.floor(maximum / 2)),
      "b.ts": "// TODO ".repeat(maximum),
    });
    const result = await analyzeRepository(snapshot);

    expect(result.modules.todos.findings).toHaveLength(maximum);
    expect(result.modules.todos.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "todo-finding-limit" }),
      ]),
    );
    expect(result.modules.todos.status).toBe("partial");
  });

  it("builds deduplicated TypeScript import edges and reports unresolved internal references", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const graph = result.report.dependencyGraph;
    const edgesFromIndex = graph.edges.filter(
      (edge) => edge.fromPath === "src/index.ts",
    );

    expect(
      edgesFromIndex.filter((edge) => edge.moduleSpecifier === "./lib/feature"),
    ).toHaveLength(2);
    expect(edgesFromIndex).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          moduleSpecifier: "./lib/utils",
          resolution: "resolved",
          toPath: "src/lib/utils/index.ts",
        }),
        expect.objectContaining({
          moduleSpecifier: "./missing",
          resolution: "unresolved",
        }),
        expect.objectContaining({
          moduleSpecifier: "react",
          resolution: "external",
        }),
        expect.objectContaining({
          moduleSpecifier: "/src/aliased",
          resolution: "external",
        }),
        expect.objectContaining({
          relationship: "dynamic-import",
          moduleSpecifier: "./lazy",
          resolution: "resolved",
        }),
        expect.objectContaining({
          relationship: "type-import",
          moduleSpecifier: "./types",
          resolution: "resolved",
        }),
      ]),
    );
    expect(
      result.modules.imports.findings.some(
        (finding) => finding.category === "unresolved-internal-import",
      ),
    ).toBe(true);
    expect(result.modules.imports.status).toBe("partial");
  });

  it("derives degrees, dependency hotspots, and circular dependency candidates", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const graph = result.report.dependencyGraph;
    const architecture = result.report.architecture;
    const featurePath = "src/lib/feature.ts";

    expect(architecture.moduleCount).toBe(graph.nodes.length);
    expect(architecture.resolvedInternalEdgeCount).toBeGreaterThan(0);
    expect(architecture.unresolvedEdgeCount).toBe(1);
    expect(
      architecture.degrees.find(({ path }) => path === featurePath)?.inDegree,
    ).toBeGreaterThanOrEqual(3);
    expect(
      architecture.degrees.find(({ path }) => path === "src/index.ts")
        ?.outDegree,
    ).toBeGreaterThanOrEqual(4);
    expect(architecture.highlyConnectedModules).toContain(featurePath);
    expect(architecture.potentialHotspots).toContainEqual(
      expect.objectContaining({
        path: featurePath,
        inDegree: expect.any(Number),
      }),
    );
    expect(
      architecture.circularDependencies.some(
        (cycle) =>
          cycle.some((path) => path === "src/index.ts") &&
          cycle.some((path) => path === featurePath),
      ),
    ).toBe(true);
  });

  it("deduplicates identical import edges, recognizes self-imports, and excludes acyclic graphs from cycles", async () => {
    const duplicate = await analyzeRepository(
      makeSnapshot({
        "src/a.ts": 'import "./b";\nimport "./b";\n',
        "src/b.ts": "export {};\n",
      }),
    );
    const duplicateEdges = duplicate.report.dependencyGraph.edges.filter(
      (edge) =>
        edge.fromPath === "src/a.ts" &&
        edge.moduleSpecifier === "./b" &&
        edge.relationship === "static-import",
    );
    expect(duplicateEdges).toHaveLength(1);

    const selfImport = await analyzeRepository(
      makeSnapshot({ "src/self.ts": 'import "./self";\n' }),
    );
    expect(selfImport.report.dependencyGraph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromPath: "src/self.ts",
          toPath: "src/self.ts",
          resolution: "resolved",
        }),
      ]),
    );
    expect(selfImport.report.architecture.circularDependencies).toContainEqual([
      "src/self.ts",
    ]);

    const acyclic = await analyzeRepository(
      makeSnapshot({
        "src/a.ts": 'import "./b";\n',
        "src/b.ts": 'import "./c";\n',
        "src/c.ts": "export {};\n",
      }),
    );
    expect(acyclic.report.architecture.circularDependencies).toEqual([]);
  });

  it("diagnoses nonliteral dynamic imports without inventing graph edges", async () => {
    const result = await analyzeRepository(
      makeSnapshot({
        "src/index.ts":
          "const modulePath = getPath();\nconst loaded = import(modulePath);\n",
      }),
    );

    expect(result.report.dependencyGraph.edges).toEqual([]);
    expect(result.modules.imports.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "nonliteral-dynamic-import" }),
      ]),
    );
    expect(result.modules.imports.status).toBe("partial");
  });

  it("skips Git history with an explicit diagnostic and does not infer activity", async () => {
    const result = await analyzeRepository(sampleSnapshot(), {
      analyzedAt: new Date("2026-01-02T03:04:05.000Z"),
    });

    expect(result.modules["git-history"].status).toBe("skipped");
    expect(result.modules["git-history"].diagnostics[0]?.message).toContain(
      "Git metadata was detected in the archive but is not retained for historical analysis.",
    );
    expect(result.modules["git-history"].findings).toEqual([]);
    expect(result.report.projectSummary).not.toContain("contributor");
  });

  it("produces stable IDs and a Zod-validated assembled report", async () => {
    const snapshot = sampleSnapshot();
    const options = { analyzedAt: new Date("2026-01-02T03:04:05.000Z") };
    const first = await analyzeRepository(snapshot, options);
    const second = await analyzeRepository(snapshot, options);

    expect(first.analysisId).toBe(second.analysisId);
    expect(first.modules.todos.findings.map(({ id }) => id)).toEqual(
      second.modules.todos.findings.map(({ id }) => id),
    );
    expect(first.modules.imports.evidence.map(({ id }) => id)).toEqual(
      second.modules.imports.evidence.map(({ id }) => id),
    );
    expect(analysisResultSchema.safeParse(first).success).toBe(true);
  });

  it("keeps analysis IDs stable when unordered snapshot collections are reordered", async () => {
    const snapshot = repositorySnapshotSchema.parse({
      ...sampleSnapshot(),
      diagnostics: [
        {
          phase: "snapshot",
          code: "warning-a",
          severity: "warning",
          message: "First stable diagnostic.",
        },
        {
          phase: "snapshot",
          code: "warning-b",
          severity: "info",
          message: "Second stable diagnostic.",
        },
      ],
    });
    const reordered = repositorySnapshotSchema.parse({
      ...snapshot,
      files: [...snapshot.files].reverse(),
      directories: [...snapshot.directories].reverse(),
      diagnostics: [...snapshot.diagnostics].reverse(),
    });
    const options = { analyzedAt: new Date("2026-01-02T03:04:05.000Z") };

    expect((await analyzeRepository(snapshot, options)).analysisId).toBe(
      (await analyzeRepository(reordered, options)).analysisId,
    );
  });

  it("changes analysis IDs when content availability or snapshot diagnostics change", async () => {
    const snapshot = sampleSnapshot();
    const firstFile = snapshot.files[0];
    if (firstFile === undefined || firstFile.content.kind !== "text") {
      throw new Error("Expected a text fixture file");
    }
    const truncated = repositorySnapshotSchema.parse({
      ...snapshot,
      files: snapshot.files.map((file, index) =>
        index === 0
          ? {
              ...file,
              content: { ...firstFile.content, truncated: true },
            }
          : file,
      ),
    });
    const diagnostic = repositorySnapshotSchema.parse({
      ...snapshot,
      diagnostics: [
        {
          phase: "snapshot",
          code: "synthetic-scan-warning",
          severity: "warning",
          message: "A fixture diagnostic affects report contents.",
        },
      ],
    });
    const options = { analyzedAt: new Date("2026-01-02T03:04:05.000Z") };
    const baseId = (await analyzeRepository(snapshot, options)).analysisId;

    expect((await analyzeRepository(truncated, options)).analysisId).not.toBe(
      baseId,
    );
    expect((await analyzeRepository(diagnostic, options)).analysisId).not.toBe(
      baseId,
    );
  });

  it("reports malformed manifests and invalid source syntax as partial module results", async () => {
    const snapshot = makeSnapshot({
      "package.json": '{"dependencies":',
      "src/broken.ts": "import {",
    });
    const result = await analyzeRepository(snapshot);

    expect(result.modules.dependencies.status).toBe("partial");
    expect(result.modules.dependencies.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "malformed-manifest" }),
      ]),
    );
    expect(result.modules.imports.status).toBe("partial");
    expect(result.modules.imports.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "source-parse-error" }),
      ]),
    );
  });

  it("extracts valid Maven dependencies and line numbers with the bounded XML scanner", async () => {
    const snapshot = makeSnapshot({
      "pom.xml": [
        "<!-- <dependency><artifactId>ignored</artifactId></dependency> -->",
        "<project>",
        "  <dependencies>",
        "    <dependency>",
        "      <groupId>org.example</groupId>",
        "      <artifactId>sample</artifactId>",
        "      <version>1.2.3</version>",
        "    </dependency>",
        "  </dependencies>",
        "</project>",
      ].join("\r"),
    });
    const parsedManifest = scanManifests(snapshot).manifests[0];
    const result = await analyzeRepository(snapshot);
    const dependency = result.report.fingerprint.manifests[0]?.dependencies[0];

    expect(dependency).toMatchObject({
      name: "org.example:sample",
      version: "1.2.3",
    });
    expect(parsedManifest?.dependencies[0]?.line).toBe(4);
    expect(result.modules.dependencies.evidence).toContainEqual(
      expect.objectContaining({ source: "archive-metadata" }),
    );
    expect(result.modules.dependencies.diagnostics).toEqual([]);
  });

  it("bounds malformed Maven XML scanning on repeated unclosed dependency tags", async () => {
    const malformedPom =
      "<project><dependencies>" + "<dependency>".repeat(30_000);
    const snapshot = makeSnapshot({ "pom.xml": malformedPom });
    const startedAt = performance.now();
    const result = await analyzeRepository(snapshot);
    const elapsedMs = performance.now() - startedAt;
    const manifest = result.report.fingerprint.manifests[0];

    expect(elapsedMs).toBeLessThan(1_500);
    expect(manifest?.dependencies).toEqual([]);
    expect(result.modules.dependencies.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "malformed-manifest" }),
      ]),
    );
  });

  it("parses pyproject dependency arrays and reports absent Git metadata as skipped", async () => {
    const snapshot = makeSnapshot({
      "pyproject.toml": [
        "[project]",
        'name = "sample"',
        "dependencies = [",
        '  "requests>=2.31",',
        '  "django>=5.0"',
        "]",
      ].join("\n"),
    });
    const result = await analyzeRepository(snapshot);
    const manifest = result.report.fingerprint.manifests[0];

    expect(manifest?.dependencies.map(({ name }) => name)).toEqual([
      "requests",
      "django",
    ]);
    expect(manifest?.packageManager).toBeUndefined();
    expect(result.modules["git-history"].status).toBe("skipped");
    expect(result.modules["git-history"].diagnostics[0]?.message).toContain(
      "No Git metadata was included in the repository archive.",
    );
  });

  it("assembles valid results for empty and content-unavailable repositories", async () => {
    const emptyResult = await analyzeRepository(makeSnapshot({}));
    expect(emptyResult.repository.fileCount).toBe(0);
    expect(emptyResult.report.dependencyGraph).toEqual({
      nodes: [],
      edges: [],
    });
    expect(emptyResult.modules.todos.findings).toEqual([]);
    expect(analysisResultSchema.safeParse(emptyResult).success).toBe(true);

    const binaryBase = makeSnapshot({ "assets/image.png": "png-data" });
    const binaryFile = binaryBase.files[0];
    if (binaryFile === undefined) throw new Error("Expected binary fixture");
    const binarySnapshot = repositorySnapshotSchema.parse({
      ...binaryBase,
      files: [
        {
          ...binaryFile,
          content: {
            kind: "binary",
            bytesInspected: binaryFile.metadata.sizeBytes,
            detection: "known-signature",
          },
        },
      ],
      scan: { ...binaryBase.scan, textBytesRead: 0 },
    });
    const binaryResult = await analyzeRepository(binarySnapshot);
    expect(binaryResult.modules.todos.findings).toEqual([]);
    expect(binaryResult.report.dependencyGraph).toEqual({
      nodes: [],
      edges: [],
    });
    expect(analysisResultSchema.safeParse(binaryResult).success).toBe(true);

    const unavailableBase = makeSnapshot({
      "src/unavailable.ts": "export {};\n",
    });
    const unavailableFile = unavailableBase.files[0];
    if (unavailableFile === undefined) {
      throw new Error("Expected unavailable fixture");
    }
    const unavailableSnapshot = repositorySnapshotSchema.parse({
      ...unavailableBase,
      files: [
        {
          ...unavailableFile,
          content: {
            kind: "unavailable",
            bytesRead: 0,
            reason: "read-error",
          },
        },
      ],
      scan: { ...unavailableBase.scan, textBytesRead: 0, truncated: true },
    });
    const unavailableResult = await analyzeRepository(unavailableSnapshot);
    expect(unavailableResult.modules.todos.findings).toEqual([]);
    expect(unavailableResult.modules.imports.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "source-content-unavailable" }),
      ]),
    );
    expect(analysisResultSchema.safeParse(unavailableResult).success).toBe(
      true,
    );
  });

  it("validates report finding references against canonical module contributions", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const invalid = {
      ...result,
      report: {
        ...result.report,
        importantFindingIds: ["finding:todos:not-present"],
      },
    };

    expect(analysisResultSchema.safeParse(invalid).success).toBe(false);
  });

  it("rejects graph edges whose imports evidence points to another path or line", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const edge = result.report.dependencyGraph.edges[0];
    if (edge === undefined) throw new Error("Expected an import edge");

    const mismatchedPath = {
      ...result,
      modules: {
        ...result.modules,
        imports: {
          ...result.modules.imports,
          evidence: result.modules.imports.evidence.map((item) =>
            item.id === edge.evidenceId && item.source === "file"
              ? { ...item, path: "src/other.ts" }
              : item,
          ),
        },
      },
    };
    const mismatchedLine = {
      ...result,
      modules: {
        ...result.modules,
        imports: {
          ...result.modules.imports,
          evidence: result.modules.imports.evidence.map((item) =>
            item.id === edge.evidenceId && item.source === "file"
              ? {
                  ...item,
                  lineStart: (item.lineStart ?? 0) + 1,
                  lineEnd: (item.lineEnd ?? 0) + 1,
                }
              : item,
          ),
        },
      },
    };

    expect(analysisResultSchema.safeParse(mismatchedPath).success).toBe(false);
    expect(analysisResultSchema.safeParse(mismatchedLine).success).toBe(false);
  });

  it("rejects graph architecture metrics inconsistent with structured edges", async () => {
    const result = await analyzeRepository(sampleSnapshot());
    const invalidDegrees = {
      ...result,
      report: {
        ...result.report,
        architecture: {
          ...result.report.architecture,
          degrees: result.report.architecture.degrees.map((degree, index) =>
            index === 0
              ? { ...degree, outDegree: degree.outDegree + 1 }
              : degree,
          ),
        },
      },
    };
    const invalidHotspots = {
      ...result,
      report: {
        ...result.report,
        architecture: {
          ...result.report.architecture,
          potentialHotspots: [],
        },
      },
    };

    expect(analysisResultSchema.safeParse(invalidDegrees).success).toBe(false);
    expect(analysisResultSchema.safeParse(invalidHotspots).success).toBe(false);
  });

  it("isolates module failures so other module executions remain usable", async () => {
    const snapshot = makeSnapshot({ "src/index.ts": "export {};\n" });
    const context: AnalysisContext = {
      snapshot,
      manifestIndex: { manifests: [], packageManagers: [], diagnostics: [] },
      deadlineAt: performance.now() + PROCESSING_LIMITS.analysisDeadlineMs,
      assertWithinDeadline: () => {},
    };
    const failingModule: AnalysisModule<null> = {
      id: "inventory",
      emptyData: null,
      run() {
        throw new Error("synthetic module failure");
      },
    };
    const succeedingModule: AnalysisModule<null> = {
      id: "languages",
      emptyData: null,
      run() {
        return {
          contribution: {
            module: "languages",
            status: "complete",
            findings: [],
            evidence: [],
            diagnostics: [],
          },
          data: null,
        };
      },
    };
    const failed = await executeModuleSafely(failingModule, context);
    const succeeded = await executeModuleSafely(succeedingModule, context);

    expect(failed.contribution.status).toBe("failed");
    expect(failed.contribution.diagnostics[0]?.severity).toBe("error");
    expect(succeeded.contribution.status).toBe("complete");
  });

  it("rejects analysis promptly when the caller abort signal is already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      analyzeRepository(makeSnapshot({ "src/index.ts": "export {};\n" }), {
        signal: controller.signal,
      }),
    ).rejects.toThrow("Analysis was cancelled");
  });

  it("continues full orchestration and validates the report after one module fails", async () => {
    const spy = vi.spyOn(inventoryModule, "run").mockImplementation(() => {
      throw new Error("synthetic inventory failure");
    });

    try {
      const result = await analyzeRepository(
        makeSnapshot({ "src/index.ts": "export {};\n" }),
      );

      expect(result.modules.inventory.status).toBe("failed");
      expect(result.modules.languages.status).toBe("complete");
      expect(result.modules.todos.status).toBe("complete");
      expect(result.modules.imports.status).toBe("complete");
      expect(analysisResultSchema.safeParse(result).success).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
