import type {
  Evidence,
  Finding,
  ModuleContribution,
  ModuleId,
  NormalizedRepositoryPath,
} from "./schema";
import { evidenceId, findingId } from "./stable-id";

export function archiveEvidence(
  module: ModuleId,
  path: NormalizedRepositoryPath | undefined,
  identity: string,
  text: string,
): Evidence {
  return {
    id: evidenceId(module, identity),
    source: "archive-metadata",
    ...(path === undefined ? {} : { path }),
    excerpt: text.slice(0, 500),
  };
}

export function fileEvidence(
  module: ModuleId,
  path: NormalizedRepositoryPath,
  identity: string,
  line: number,
  text: string,
): Evidence {
  return {
    id: evidenceId(module, identity),
    source: "file",
    path,
    lineStart: line,
    lineEnd: line,
    excerpt: text.slice(0, 500),
  };
}

export interface FindingInput {
  identity: string;
  kind: Finding["kind"];
  category: string;
  title: string;
  summary: string;
  severity: NonNullable<Finding["severity"]>;
  evidenceIds: string[];
  confidence?: number;
}

export function createFinding(module: ModuleId, input: FindingInput): Finding {
  const base = {
    id: findingId(module, input.identity),
    category: input.category,
    title: input.title,
    summary: input.summary,
    severity: input.severity,
    evidenceIds: input.evidenceIds,
  };

  if (input.kind === "hypothesis") {
    return {
      ...base,
      kind: "hypothesis",
      confidence: input.confidence ?? 0.5,
    };
  }
  return { ...base, kind: "fact" };
}

export function moduleContribution(
  module: ModuleId,
  findings: Finding[],
  evidence: Evidence[],
  diagnostics: ModuleContribution["diagnostics"] = [],
  status: ModuleContribution["status"] = "complete",
): ModuleContribution {
  return { module, status, findings, evidence, diagnostics };
}
