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

class AnalysisCancelledError extends Error {
  constructor() {
    super("Analysis was cancelled");
    this.name = "AnalysisCancelledError";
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
    if (context.signal?.aborted) throw new AnalysisCancelledError();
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
    const signal = context.signal;
    const cancellationPromise =
      signal === undefined
        ? undefined
        : new Promise<never>((_resolve, reject) => {
            const onAbort = () =>
              reject(signal.reason ?? new AnalysisCancelledError());
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener("abort", onAbort, { once: true });
            }
          });
    const execution = await Promise.race(
      cancellationPromise === undefined
        ? [executionPromise, deadlinePromise]
        : [executionPromise, deadlinePromise, cancellationPromise],
    );
    context.assertWithinDeadline();
    if (context.signal?.aborted) throw new AnalysisCancelledError();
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
    if (
      error instanceof AnalysisCancelledError ||
      context.signal?.aborted ||
      (error instanceof Error && error.message === "Analysis was cancelled")
    ) {
      return failureExecution(
        module,
        "analysis-cancelled",
        "The analysis was cancelled.",
      );
    }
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

function updateHashField(
  hash: ReturnType<typeof createHash>,
  label: string,
  value: string,
): void {
  const labelBytes = Buffer.byteLength(label, "utf8");
  const valueBytes = Buffer.byteLength(value, "utf8");
  hash.update(`${labelBytes}:${label}${valueBytes}:`);
  hash.update(value);
}

function snapshotAnalysisId(snapshot: RepositorySnapshot): string {
  const hash = createHash("sha256");
  const add = (label: string, value: string | number | boolean) =>
    updateHashField(hash, label, String(value));

  add("format", "repository-snapshot-v2");
  add("schemaVersion", snapshot.schemaVersion);
  add("rootName", snapshot.rootName);
  add("git.availability", snapshot.gitMetadata.availability);
  add("git.reason.present", snapshot.gitMetadata.reason !== undefined);
  if (snapshot.gitMetadata.reason !== undefined) {
    add("git.reason", snapshot.gitMetadata.reason);
  }
  add("scan.entriesSeen", snapshot.scan.entriesSeen);
  add("scan.totalExpandedBytes", snapshot.scan.totalExpandedBytes);
  add("scan.textBytesRead", snapshot.scan.textBytesRead);
  add("scan.truncated", snapshot.scan.truncated);

  const files = [...snapshot.files].sort((a, b) =>
    compareStableText(a.path, b.path),
  );
  add("files.count", files.length);
  for (const file of files) {
    add("file.path", file.path);
    add("file.sizeBytes", file.metadata.sizeBytes);
    add("file.compressedSizeBytes", file.metadata.compressedSizeBytes);
    add("file.extension.present", file.metadata.extension !== undefined);
    if (file.metadata.extension !== undefined) {
      add("file.extension", file.metadata.extension);
    }
    add("file.language.present", file.metadata.language !== undefined);
    if (file.metadata.language !== undefined) {
      add("file.language", file.metadata.language);
    }
    add("file.content.kind", file.content.kind);
    if (file.content.kind === "text") {
      add("file.content.text", file.content.text);
      add("file.content.bytesRead", file.content.bytesRead);
      add("file.content.truncated", file.content.truncated);
    } else if (file.content.kind === "binary") {
      add("file.content.detection", file.content.detection);
      add("file.content.bytesInspected", file.content.bytesInspected);
    } else {
      add("file.content.reason", file.content.reason);
      add("file.content.bytesRead", file.content.bytesRead);
    }
  }

  const directories = [...snapshot.directories].sort(compareStableText);
  add("directories.count", directories.length);
  for (const directory of directories) {
    add("directory.path", directory);
  }

  const diagnostics = [...snapshot.diagnostics].sort(
    (left, right) =>
      compareStableText(left.phase, right.phase) ||
      compareStableText(left.module ?? "", right.module ?? "") ||
      compareStableText(left.path ?? "", right.path ?? "") ||
      compareStableText(left.code, right.code) ||
      compareStableText(left.severity, right.severity) ||
      compareStableText(left.message, right.message),
  );
  add("diagnostics.count", diagnostics.length);
  for (const diagnostic of diagnostics) {
    add("diagnostic.phase", diagnostic.phase);
    add("diagnostic.code", diagnostic.code);
    add("diagnostic.severity", diagnostic.severity);
    add("diagnostic.message", diagnostic.message);
    add("diagnostic.path.present", diagnostic.path !== undefined);
    if (diagnostic.path !== undefined) {
      add("diagnostic.path", diagnostic.path);
    }
    add("diagnostic.module.present", diagnostic.module !== undefined);
    if (diagnostic.module !== undefined) {
      add("diagnostic.module", diagnostic.module);
    }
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
  signal?: AbortSignal;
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
  if (options.signal?.aborted) throw new AnalysisCancelledError();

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
    ...(options.signal === undefined ? {} : { signal: options.signal }),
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
