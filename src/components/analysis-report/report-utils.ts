import type { AnalysisResult, Evidence, Finding } from "@/lib/analysis/types";

export function getAllFindings(result: AnalysisResult): Finding[] {
  return Object.values(result.modules).flatMap((module) => module.findings);
}

export function getFindingMap(result: AnalysisResult): Map<string, Finding> {
  return new Map(
    getAllFindings(result).map((finding) => [finding.id, finding]),
  );
}

export function getEvidenceMap(result: AnalysisResult): Map<string, Evidence> {
  return new Map(
    Object.values(result.modules)
      .flatMap((module) => module.evidence)
      .map((evidence) => [evidence.id, evidence]),
  );
}

export function getUnfinishedWork(result: AnalysisResult): Finding[] {
  const findings = getFindingMap(result);
  return result.report.unfinishedWorkFindingIds.flatMap((id) => {
    const finding = findings.get(id);
    return finding === undefined ? [] : [finding];
  });
}
