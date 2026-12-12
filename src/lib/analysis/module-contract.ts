import { performance } from "node:perf_hooks";

import type {
  AnalysisDiagnostic,
  ModuleContribution,
  ModuleId,
  NormalizedRepositoryPath,
  RepositorySnapshot,
} from "./schema";

export interface ParsedDependency {
  name: string;
  version?: string;
  line?: number;
}

export type DependencyEcosystem =
  "javascript" | "python" | "java" | "rust" | "cpp";

export interface ParsedManifest {
  path: NormalizedRepositoryPath;
  ecosystem: DependencyEcosystem;
  packageManager?: string;
  dependencies: ParsedDependency[];
  truncated: boolean;
}

export interface PackageManagerEvidence {
  name: string;
  ecosystem: DependencyEcosystem;
  path: NormalizedRepositoryPath;
  excerpt: string;
}

export interface ManifestIndex {
  manifests: ParsedManifest[];
  packageManagers: PackageManagerEvidence[];
  diagnostics: AnalysisDiagnostic[];
}

export interface AnalysisContext {
  snapshot: RepositorySnapshot;
  manifestIndex: ManifestIndex;
  deadlineAt: number;
  signal?: AbortSignal;
  assertWithinDeadline: () => void;
}

export interface ModuleExecution<Data> {
  contribution: ModuleContribution;
  data: Data;
}

export interface AnalysisModule<Data> {
  id: ModuleId;
  emptyData: Data;
  run: (
    context: AnalysisContext,
  ) => ModuleExecution<Data> | Promise<ModuleExecution<Data>>;
}

export function createDeadlineAssertion(deadlineAt: number) {
  return () => {
    if (performance.now() > deadlineAt) {
      throw new Error("Analysis deadline exceeded");
    }
  };
}

export function moduleDiagnostic(
  module: ModuleId,
  code: string,
  message: string,
  path?: AnalysisDiagnostic["path"],
): AnalysisDiagnostic;
export function moduleDiagnostic(
  module: ModuleId,
  code: string,
  severity: AnalysisDiagnostic["severity"],
  message: string,
  path?: AnalysisDiagnostic["path"],
): AnalysisDiagnostic;
export function moduleDiagnostic(
  module: ModuleId,
  code: string,
  messageOrSeverity: string,
  pathOrMessage?: string | AnalysisDiagnostic["path"],
  maybePath?: AnalysisDiagnostic["path"],
): AnalysisDiagnostic {
  const severityValues = ["info", "warning", "error"] as const;
  const isSeverity = severityValues.includes(
    messageOrSeverity as (typeof severityValues)[number],
  );
  const severity = isSeverity
    ? (messageOrSeverity as AnalysisDiagnostic["severity"])
    : "warning";
  const message = isSeverity
    ? typeof pathOrMessage === "string"
      ? pathOrMessage
      : ""
    : messageOrSeverity;
  const path = isSeverity
    ? maybePath
    : (pathOrMessage as AnalysisDiagnostic["path"] | undefined);
  return {
    phase: "analysis",
    code,
    severity,
    message,
    module,
    ...(path === undefined ? {} : { path }),
  };
}

export function emptyContribution(
  module: ModuleId,
  status: ModuleContribution["status"] = "complete",
  diagnostics: AnalysisDiagnostic[] = [],
): ModuleContribution {
  return { module, status, findings: [], evidence: [], diagnostics };
}
