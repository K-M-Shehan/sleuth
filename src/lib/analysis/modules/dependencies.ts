import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisFingerprint, Evidence, Finding } from "../schema";
import {
  archiveEvidence,
  createFinding,
  moduleContribution,
} from "../evidence";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";

type ManifestRecord = AnalysisFingerprint["manifests"][number];
type PackageManagerRecord = AnalysisFingerprint["packageManagers"][number];

export interface DependencyData {
  manifests: ManifestRecord[];
  packageManagers: PackageManagerRecord[];
}

export const dependenciesModule: AnalysisModule<DependencyData> = {
  id: "dependencies",
  emptyData: { manifests: [], packageManagers: [] },
  run(context) {
    const evidence: Evidence[] = [];
    const findings: Finding[] = [];
    const diagnostics = [...context.manifestIndex.diagnostics];
    if (context.snapshot.scan.truncated) {
      diagnostics.push(
        moduleDiagnostic(
          "dependencies",
          "partial-snapshot",
          "Dependency manifests or package-manager files may be missing from the partial snapshot.",
        ),
      );
    }
    const manifests: ManifestRecord[] = [];
    const managerEvidence = new Map<
      string,
      { ecosystem: PackageManagerRecord["ecosystem"]; evidenceIds: string[] }
    >();
    const evidenceIdsByPath = new Map<string, string>();
    let evidenceLimitReached = false;
    let findingLimitReached = false;

    const addEvidence = (
      path: Parameters<typeof archiveEvidence>[1],
      identity: string,
      text: string,
    ): string | undefined => {
      if (evidence.length >= PROCESSING_LIMITS.maxEvidencePerModule) {
        evidenceLimitReached = true;
        return undefined;
      }
      const item = archiveEvidence("dependencies", path, identity, text);
      evidence.push(item);
      return item.id;
    };

    for (const manifest of context.manifestIndex.manifests) {
      context.assertWithinDeadline();
      const manifestEvidenceId = addEvidence(
        manifest.path,
        `manifest:${manifest.path}`,
        `Recognized ${manifest.ecosystem} dependency manifest at ${manifest.path}.`,
      );
      if (manifestEvidenceId === undefined) {
        diagnostics.push(
          moduleDiagnostic(
            "dependencies",
            "evidence-limit",
            "Additional manifest details were omitted after reaching the evidence limit.",
            manifest.path,
          ),
        );
        continue;
      }
      evidenceIdsByPath.set(manifest.path, manifestEvidenceId);

      const dependencies = [];
      for (const dependency of manifest.dependencies) {
        context.assertWithinDeadline();
        const dependencyEvidenceId = addEvidence(
          manifest.path,
          `dependency:${manifest.path}:${dependency.name}:${dependency.version ?? ""}`,
          `${dependency.name}${dependency.version === undefined ? "" : ` ${dependency.version}`}`,
        );
        dependencies.push({
          name: dependency.name,
          ...(dependency.version === undefined
            ? {}
            : { version: dependency.version }),
          evidenceIds:
            dependencyEvidenceId === undefined ? [] : [dependencyEvidenceId],
        });
      }

      manifests.push({
        path: manifest.path,
        ecosystem: manifest.ecosystem,
        ...(manifest.packageManager === undefined
          ? {}
          : { packageManager: manifest.packageManager }),
        dependencyCount: dependencies.length,
        truncated:
          manifest.truncated ||
          dependencies.length < manifest.dependencies.length,
        dependencies,
        evidenceIds: [manifestEvidenceId],
      });

      if (findings.length < PROCESSING_LIMITS.maxFindingsPerModule) {
        findings.push(
          createFinding("dependencies", {
            identity: `manifest:${manifest.path}`,
            kind: "fact",
            category: "dependency-manifest",
            title: `${manifest.ecosystem} manifest detected`,
            summary: `${manifest.path} declares ${manifest.dependencies.length} recognized dependencies.`,
            severity: "info",
            evidenceIds: [manifestEvidenceId],
          }),
        );
      } else {
        findingLimitReached = true;
      }
    }

    for (const manager of context.manifestIndex.packageManagers) {
      context.assertWithinDeadline();
      const key = `${manager.ecosystem}:${manager.name}`;
      const existing = managerEvidence.get(key) ?? {
        ecosystem: manager.ecosystem,
        evidenceIds: [],
      };
      let id = evidenceIdsByPath.get(manager.path);
      if (id === undefined) {
        id = addEvidence(
          manager.path,
          `package-manager:${manager.ecosystem}:${manager.name}:${manager.path}`,
          `${manager.name} package-manager evidence: ${manager.excerpt}`,
        );
      }
      if (id !== undefined && !existing.evidenceIds.includes(id)) {
        existing.evidenceIds.push(id);
      }
      managerEvidence.set(key, existing);
    }

    const packageManagers: PackageManagerRecord[] = [
      ...managerEvidence.entries(),
    ]
      .slice(0, 20)
      .map(([key, manager]) => ({
        name: key.slice(key.indexOf(":") + 1),
        ecosystem: manager.ecosystem,
        evidenceIds: manager.evidenceIds.slice(0, 100),
      }))
      .filter((manager) => manager.evidenceIds.length > 0);

    if (evidenceLimitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "dependencies",
          "evidence-limit",
          "Some dependency or package-manager evidence was omitted at the configured evidence limit.",
        ),
      );
    }
    if (findingLimitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "dependencies",
          "finding-limit",
          `Manifest findings were capped at ${PROCESSING_LIMITS.maxFindingsPerModule}.`,
        ),
      );
    }

    const cappedDiagnostics = diagnostics.slice(0, 1_000);
    const partial =
      cappedDiagnostics.length > 0 ||
      manifests.some((manifest) => manifest.truncated);

    return {
      contribution: moduleContribution(
        "dependencies",
        findings,
        evidence,
        cappedDiagnostics,
        partial ? "partial" : "complete",
      ),
      data: { manifests, packageManagers },
    };
  },
};
