import { posix } from "node:path";

import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import type { Evidence, Finding, NormalizedRepositoryPath } from "../schema";
import {
  archiveEvidence,
  createFinding,
  moduleContribution,
} from "../evidence";
import { compareStableText } from "../stable-id";

export interface InventoryData {
  fileCount: number;
  directoryCount: number;
  sourceFileCount: number;
  configurations: {
    path: NormalizedRepositoryPath;
    kind: string;
    evidenceId: string;
  }[];
}

const configurationRules: readonly [string, (path: string) => boolean][] = [
  [
    "TypeScript configuration",
    (path) => /^tsconfig(?:\.[^/]+)?\.json$/i.test(posix.basename(path)),
  ],
  [
    "JavaScript configuration",
    (path) => /^jsconfig\.json$/i.test(posix.basename(path)),
  ],
  [
    "Vite configuration",
    (path) => /^vite\.config\./i.test(posix.basename(path)),
  ],
  [
    "Next.js configuration",
    (path) => /^next\.config\./i.test(posix.basename(path)),
  ],
  [
    "Webpack configuration",
    (path) => /^webpack\.config\./i.test(posix.basename(path)),
  ],
  [
    "Babel configuration",
    (path) =>
      /^babel\.config\./i.test(posix.basename(path)) ||
      /^\.babelrc/i.test(posix.basename(path)),
  ],
  [
    "ESLint configuration",
    (path) =>
      /^eslint\.config\./i.test(posix.basename(path)) ||
      /^\.eslintrc/i.test(posix.basename(path)),
  ],
  [
    "Prettier configuration",
    (path) =>
      /^prettier\.config\./i.test(posix.basename(path)) ||
      /^\.prettierrc/i.test(posix.basename(path)),
  ],
  [
    "Container configuration",
    (path) =>
      /^(Dockerfile|docker-compose(?:\.[^/]*)?|compose\.ya?ml)$/i.test(
        posix.basename(path),
      ),
  ],
  [
    "Build configuration",
    (path) =>
      [
        "Makefile",
        "CMakeLists.txt",
        "pom.xml",
        "Cargo.toml",
        "pyproject.toml",
      ].includes(posix.basename(path)),
  ],
  [
    "CI configuration",
    (path) =>
      /^(?:\.github\/workflows\/.+\.ya?ml|\.gitlab-ci\.ya?ml|Jenkinsfile)$/i.test(
        path,
      ),
  ],
];

function isSupportedSource(path: string): boolean {
  return /\.(?:[cm]?js|jsx|[cm]?ts|tsx|py|pyi|java|c|h|cc|cpp|cxx|hh|hpp|hxx|rs)$/i.test(
    path,
  );
}

export const inventoryModule: AnalysisModule<InventoryData> = {
  id: "inventory",
  emptyData: {
    fileCount: 0,
    directoryCount: 0,
    sourceFileCount: 0,
    configurations: [],
  },
  run(context) {
    const { snapshot, assertWithinDeadline } = context;
    const evidence: Evidence[] = [];
    const findings: Finding[] = [];
    const configurations: InventoryData["configurations"] = [];
    const diagnostics = [];
    let configurationLimitReached = false;

    for (const file of [...snapshot.files].sort((left, right) =>
      compareStableText(left.path, right.path),
    )) {
      assertWithinDeadline();
      const rule = configurationRules.find(([, matches]) => matches(file.path));
      if (rule === undefined) {
        continue;
      }
      if (configurations.length >= PROCESSING_LIMITS.maxArchiveEntries - 1) {
        configurationLimitReached = true;
        continue;
      }
      const [kind] = rule;
      const itemEvidence = archiveEvidence(
        "inventory",
        file.path,
        `config:${file.path}:${kind}`,
        `Detected ${kind} file at ${file.path}.`,
      );
      evidence.push(itemEvidence);
      configurations.push({
        path: file.path,
        kind,
        evidenceId: itemEvidence.id,
      });
    }

    const inventoryEvidence = archiveEvidence(
      "inventory",
      undefined,
      `summary:${snapshot.rootName}:${snapshot.files.length}:${snapshot.directories.length}`,
      `Snapshot inventory contains ${snapshot.files.length} files and ${snapshot.directories.length} directories.`,
    );
    evidence.push(inventoryEvidence);

    if (snapshot.scan.truncated || snapshot.diagnostics.length > 0) {
      diagnostics.push(
        moduleDiagnostic(
          "inventory",
          "partial-snapshot",
          "Inventory statistics reflect the available snapshot; archive diagnostics indicate incomplete file content.",
        ),
      );
    }
    if (configurationLimitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "inventory",
          "configuration-limit",
          "Additional configuration files were omitted after reaching the reporting limit.",
        ),
      );
    }
    findings.push(
      createFinding("inventory", {
        identity: `inventory:${snapshot.rootName}`,
        kind: "fact",
        category: "repository-inventory",
        title: "Repository inventory",
        summary: `${snapshot.rootName} contains ${snapshot.files.length} files and ${snapshot.directories.length} directories.`,
        severity: "info",
        evidenceIds: [inventoryEvidence.id],
      }),
    );

    return {
      contribution: moduleContribution(
        "inventory",
        findings,
        evidence,
        diagnostics,
        diagnostics.length === 0 ? "complete" : "partial",
      ),
      data: {
        fileCount: snapshot.files.length,
        directoryCount: snapshot.directories.length,
        sourceFileCount: snapshot.files.filter((file) =>
          isSupportedSource(file.path),
        ).length,
        configurations: configurations.slice(
          0,
          PROCESSING_LIMITS.maxArchiveEntries,
        ),
      },
    };
  },
};
