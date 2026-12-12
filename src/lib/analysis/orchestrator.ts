import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import { PROCESSING_LIMITS } from "./limits";
import {
  analysisResultSchema,
  moduleContributionSchema,
  repositorySnapshotSchema,
} from "./schema";
import type {
  AnalysisDiagnostic,
  AnalysisResult,
  ModuleContribution,
  ModuleId,
  RepositorySnapshot,
} from "./schema";
import {
  createDeadlineAssertion,
  emptyContribution,
  moduleDiagnostic,
  type AnalysisContext,
  type AnalysisModule,
  type ManifestIndex,
  type ModuleExecution,
} from "./module-contract";
import { scanManifests } from "./manifests";
import { inventoryModule } from "./modules/inventory";
import { languagesModule, type LanguageData } from "./modules/languages";
import {
  dependenciesModule,
  type DependencyData,
} from "./modules/dependencies";
import { frameworksModule, type FrameworkData } from "./modules/frameworks";
import { todosModule } from "./modules/todos";
import { importsModule } from "./modules/imports";
import { gitHistoryModule } from "./modules/git-history";
import { compareStableText } from "./stable-id";

class AnalysisDeadlineError extends Error {
  constructor() {
    super("Analysis deadline exceeded");
    this.name = "AnalysisDeadlineError";
  }
}

function failureExecution<Data>(
  module: AnalysisModule<Data>,
  code: string,
  message: string,
): ModuleExecution<Data> {
  const diagnostic = moduleDiagnostic(module.id, code, "error", message);
  return {
    contribution: emptyContribution(module.id, "failed", [diagnostic]),
    data: module.emptyData,
  };
}

export async function executeModuleSafely<Data>(
  module: AnalysisModule<Data>,
  context: AnalysisContext,
): Promise<ModuleExecution<Data>> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    context.assertWithinDeadline();
    const remaining = context.deadlineAt - performance.now();
    if (remaining <= 0) {
      throw new AnalysisDeadlineError();
    }

    const executionPromise = Promise.resolve().then(() => module.run(context));
    const deadlinePromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new AnalysisDeadlineError()),
        remaining,
      );
    });
    const execution = await Promise.race([executionPromise, deadlinePromise]);
    context.assertWithinDeadline();
    const parsedContribution = moduleContributionSchema.safeParse(
      execution.contribution,
    );
    if (
      !parsedContribution.success ||
      parsedContribution.data.module !== module.id
    ) {
      return failureExecution(
        module,
        "invalid-module-output",
        "The module returned output that did not satisfy its contribution contract.",
      );
    }
    return { ...execution, contribution: parsedContribution.data };
  } catch (error) {
    const deadlineExceeded =
      error instanceof AnalysisDeadlineError ||
      (error instanceof Error &&
        error.message === "Analysis deadline exceeded");
    return failureExecution(
      module,
      deadlineExceeded ? "analysis-deadline-exceeded" : "module-failed",
      deadlineExceeded
        ? "The module exceeded the overall analysis deadline."
        : "The module failed; other modules will continue independently.",
    );
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

function snapshotAnalysisId(snapshot: RepositorySnapshot): string {
  const hash = createHash("sha256");
  hash.update(snapshot.rootName);
  hash.update("\0");
  hash.update(snapshot.gitMetadata.availability);
  hash.update(snapshot.gitMetadata.reason ?? "");
  hash.update("\0");
  hash.update(snapshot.scan.truncated ? "partial" : "complete");
  hash.update("\0");
  for (const file of [...snapshot.files].sort((a, b) =>
    compareStableText(a.path, b.path),
  )) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(file.metadata.sizeBytes));
    hash.update("\0");
    hash.update(String(file.metadata.compressedSizeBytes));
    hash.update("\0");
    hash.update(file.metadata.extension ?? "");
    hash.update("\0");
    hash.update(file.metadata.language ?? "");
    hash.update("\0");
    hash.update(file.content.kind);
    hash.update("\0");
    if (file.content.kind === "text") {
      hash.update(file.content.text);
    } else if (file.content.kind === "binary") {
      hash.update(file.content.detection);
      hash.update(String(file.content.bytesInspected));
    } else {
      hash.update(file.content.reason);
      hash.update(String(file.content.bytesRead));
    }
    hash.update("\0");
  }
  for (const directory of [...snapshot.directories].sort()) {
    hash.update(directory);
    hash.update("\0");
  }
  return `analysis-${hash.digest("hex").slice(0, 32)}`;
}

function fallbackManifestIndex(): ManifestIndex {
  const diagnostic: AnalysisDiagnostic = moduleDiagnostic(
    "dependencies",
    "manifest-scan-failed",
    "error",
    "Dependency manifests could not be enumerated.",
  );
  return {
    manifests: [],
    packageManagers: [],
    diagnostics: [diagnostic],
  };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function summaryText(
  rootName: string,
  fileCount: number,
  directoryCount: number,
  languages: LanguageData["languages"],
  frameworks: FrameworkData["frameworks"],
): string {
  const detectedLanguages = languages
    .slice(0, 3)
    .map((language) => `${language.language} (${language.fileCount})`);
  const languageText =
    detectedLanguages.length === 0
      ? "no supported programming languages were detected"
      : `language indicators include ${detectedLanguages.join(", ")}`;
  const frameworkText =
    frameworks.length === 0
      ? "no framework indicators were detected"
      : `possible frameworks include ${frameworks
          .slice(0, 3)
          .map((framework) => framework.name)
          .join(", ")}`;
  return `${rootName} contains ${fileCount} files and ${directoryCount} directories; ${languageText}; ${frameworkText}.`;
}

function reportLimitations(
  snapshot: RepositorySnapshot,
  dependencyData: DependencyData,
): string[] {
  const limitations = [
    "Language distribution is based on filename extensions, not full semantic language parsing.",
    "Framework detection uses declared dependencies or configuration filenames and does not prove runtime usage.",
    "Import analysis is limited to JavaScript and TypeScript; bare package imports and bundler-specific aliases are not resolved to files.",
    "Git history is skipped because Git metadata contents are not retained in RepositorySnapshot.",
  ];
  if (dependencyData.manifests.some((manifest) => manifest.truncated)) {
    limitations.push(
      "Dependency details were capped by the manifest parsing resource limit.",
    );
  }
  if (snapshot.scan.truncated) {
    limitations.push(
      "The repository snapshot is partial, so findings may omit unavailable or oversized file content.",
    );
  }
  return unique(limitations).slice(0, 50);
}

function importantFindingIds(
  modules: Record<ModuleId, ModuleContribution>,
): string[] {
  const rank = { high: 0, medium: 1, low: 2, info: 3 } as const;
  return Object.values(modules)
    .flatMap((contribution) => contribution.findings)
    .filter(
      (finding) => finding.severity === "high" || finding.severity === "medium",
    )
    .sort(
      (left, right) =>
        rank[left.severity ?? "info"] - rank[right.severity ?? "info"] ||
        compareStableText(left.id, right.id),
    )
    .slice(0, 100)
    .map((finding) => finding.id);
}

export interface AnalyzeRepositoryOptions {
  archiveName?: string;
  analyzedAt?: Date;
}

export async function analyzeRepository(
  input: RepositorySnapshot,
  options: AnalyzeRepositoryOptions = {},
): Promise<AnalysisResult> {
  const startedAt = performance.now();
  const deadlineAt = startedAt + PROCESSING_LIMITS.analysisDeadlineMs;
  const validatedSnapshot = repositorySnapshotSchema.parse(input);
  const assertWithinDeadline = createDeadlineAssertion(deadlineAt);
  assertWithinDeadline();

  let manifestIndex: ManifestIndex;
  try {
    manifestIndex = scanManifests(validatedSnapshot, assertWithinDeadline);
  } catch {
    manifestIndex = fallbackManifestIndex();
  }

  const context: AnalysisContext = {
    snapshot: validatedSnapshot,
    manifestIndex,
    deadlineAt,
    assertWithinDeadline,
  };
  const inventory = await executeModuleSafely(inventoryModule, context);
  const languages = await executeModuleSafely(languagesModule, context);
  const dependencies = await executeModuleSafely(dependenciesModule, context);
  const frameworks = await executeModuleSafely(frameworksModule, context);
  const todos = await executeModuleSafely(todosModule, context);
  const imports = await executeModuleSafely(importsModule, context);
  const gitHistory = await executeModuleSafely(gitHistoryModule, context);

  const modules: Record<ModuleId, ModuleContribution> = {
    inventory: inventory.contribution,
    languages: languages.contribution,
    frameworks: frameworks.contribution,
    dependencies: dependencies.contribution,
    todos: todos.contribution,
    imports: imports.contribution,
    "git-history": gitHistory.contribution,
  };
  const diagnostics = [
    ...validatedSnapshot.diagnostics,
    ...Object.values(modules).flatMap(
      (contribution) => contribution.diagnostics,
    ),
  ]
    .sort(
      (left, right) =>
        compareStableText(left.phase, right.phase) ||
        compareStableText(left.module ?? "", right.module ?? "") ||
        compareStableText(left.path ?? "", right.path ?? "") ||
        compareStableText(left.code, right.code) ||
        compareStableText(left.message, right.message),
    )
    .slice(0, 10_000);
  const importantIds = importantFindingIds(modules);
  const archiveName = (
    options.archiveName ?? `${validatedSnapshot.rootName}.zip`
  ).slice(0, 255);
  const analysisResult: AnalysisResult = {
    schemaVersion: 1,
    analysisId: snapshotAnalysisId(validatedSnapshot),
    repository: {
      archiveName,
      rootName: validatedSnapshot.rootName,
      analyzedAt: (options.analyzedAt ?? new Date()).toISOString(),
      fileCount: validatedSnapshot.files.length,
      directoryCount: validatedSnapshot.directories.length,
      truncated: validatedSnapshot.scan.truncated,
    },
    modules,
    diagnostics,
    report: {
      projectSummary: summaryText(
        validatedSnapshot.rootName,
        validatedSnapshot.files.length,
        validatedSnapshot.directories.length,
        languages.data.languages,
        frameworks.data.frameworks,
      ),
      fingerprint: {
        fileCount: validatedSnapshot.files.length,
        directoryCount: validatedSnapshot.directories.length,
        sourceFileCount: inventory.data.sourceFileCount,
        languages: languages.data.languages,
        manifests: dependencies.data.manifests,
        packageManagers: dependencies.data.packageManagers,
        frameworks: frameworks.data.frameworks,
        configurations: inventory.data.configurations,
      },
      importantFindingIds: importantIds,
      unfinishedWorkFindingIds: todos.data.findingIds,
      dependencyGraph: imports.data.dependencyGraph,
      architecture: imports.data.architecture,
      limitations: reportLimitations(validatedSnapshot, dependencies.data),
    },
  };

  return analysisResultSchema.parse(analysisResult);
}
