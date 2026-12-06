import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";

import {
  analyzeRepository,
  executeModuleSafely,
} from "../../src/lib/analysis/orchestrator";
import { PROCESSING_LIMITS } from "../../src/lib/analysis/limits";
import type {
  AnalysisContext,
  AnalysisModule,
} from "../../src/lib/analysis/module-contract";
import {
  analysisResultSchema,
  repositorySnapshotSchema,
  type RepositorySnapshot,
} from "../../src/lib/analysis/schema";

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
});
