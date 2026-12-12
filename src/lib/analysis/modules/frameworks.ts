import { posix } from "node:path";

import type { AnalysisFingerprint, Evidence, Finding } from "../schema";
import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisModule } from "../module-contract";
import type { DependencyEcosystem } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import {
  archiveEvidence,
  createFinding,
  moduleContribution,
} from "../evidence";
import { compareStableText } from "../stable-id";

type FrameworkRecord = AnalysisFingerprint["frameworks"][number];

export interface FrameworkData {
  frameworks: FrameworkRecord[];
}

interface FrameworkRule {
  name: string;
  ecosystem: DependencyEcosystem;
  dependencies: (name: string) => boolean;
}

const frameworkRules: readonly FrameworkRule[] = [
  {
    name: "React",
    ecosystem: "javascript",
    dependencies: (name) => name === "react",
  },
  {
    name: "Next.js",
    ecosystem: "javascript",
    dependencies: (name) => name === "next",
  },
  {
    name: "Vue",
    ecosystem: "javascript",
    dependencies: (name) => name === "vue",
  },
  {
    name: "Nuxt",
    ecosystem: "javascript",
    dependencies: (name) => name === "nuxt",
  },
  {
    name: "Angular",
    ecosystem: "javascript",
    dependencies: (name) => name === "@angular/core",
  },
  {
    name: "Svelte",
    ecosystem: "javascript",
    dependencies: (name) => name === "svelte",
  },
  {
    name: "SvelteKit",
    ecosystem: "javascript",
    dependencies: (name) => name === "@sveltejs/kit",
  },
  {
    name: "Astro",
    ecosystem: "javascript",
    dependencies: (name) => name === "astro",
  },
  {
    name: "Remix",
    ecosystem: "javascript",
    dependencies: (name) => name.startsWith("@remix-run/"),
  },
  {
    name: "NestJS",
    ecosystem: "javascript",
    dependencies: (name) => name === "@nestjs/core",
  },
  {
    name: "Express",
    ecosystem: "javascript",
    dependencies: (name) => name === "express",
  },
  {
    name: "Fastify",
    ecosystem: "javascript",
    dependencies: (name) => name === "fastify",
  },
  {
    name: "Electron",
    ecosystem: "javascript",
    dependencies: (name) => name === "electron",
  },
  {
    name: "Django",
    ecosystem: "python",
    dependencies: (name) => name.toLowerCase() === "django",
  },
  {
    name: "Flask",
    ecosystem: "python",
    dependencies: (name) => name.toLowerCase() === "flask",
  },
  {
    name: "FastAPI",
    ecosystem: "python",
    dependencies: (name) => name.toLowerCase() === "fastapi",
  },
  {
    name: "Spring Boot",
    ecosystem: "java",
    dependencies: (name) => /spring-boot-starter/i.test(name),
  },
  {
    name: "Actix Web",
    ecosystem: "rust",
    dependencies: (name) => name === "actix-web",
  },
  { name: "Axum", ecosystem: "rust", dependencies: (name) => name === "axum" },
  {
    name: "Rocket",
    ecosystem: "rust",
    dependencies: (name) => name === "rocket",
  },
  {
    name: "Qt",
    ecosystem: "cpp",
    dependencies: (name) => /^qt(?:6)?$/i.test(name),
  },
];

function frameworkConfig(path: string): string | undefined {
  const basename = posix.basename(path).toLowerCase();
  if (basename.startsWith("next.config.")) return "Next.js";
  if (basename.startsWith("nuxt.config.")) return "Nuxt";
  if (basename.startsWith("vite.config.")) return "Vite";
  if (basename.startsWith("angular.json")) return "Angular";
  if (basename.startsWith("svelte.config.")) return "Svelte";
  if (basename.startsWith("astro.config.")) return "Astro";
  return undefined;
}

export const frameworksModule: AnalysisModule<FrameworkData> = {
  id: "frameworks",
  emptyData: { frameworks: [] },
  run(context) {
    const detected = new Map<
      string,
      {
        ecosystem: DependencyEcosystem;
        confidence: number;
        rationale: string;
        evidenceIds: string[];
      }
    >();
    const evidence: Evidence[] = [];
    let evidenceLimitReached = false;

    const addDetection = (
      name: string,
      ecosystem: DependencyEcosystem,
      confidence: number,
      rationale: string,
      path: Parameters<typeof archiveEvidence>[1],
      identity: string,
    ) => {
      if (evidence.length >= PROCESSING_LIMITS.maxEvidencePerModule) {
        evidenceLimitReached = true;
        return;
      }
      const itemEvidence = archiveEvidence(
        "frameworks",
        path,
        identity,
        rationale,
      );
      evidence.push(itemEvidence);
      const current = detected.get(name) ?? {
        ecosystem,
        confidence,
        rationale,
        evidenceIds: [],
      };
      current.confidence = Math.max(current.confidence, confidence);
      current.evidenceIds.push(itemEvidence.id);
      detected.set(name, current);
    };

    for (const manifest of context.manifestIndex.manifests) {
      context.assertWithinDeadline();
      for (const dependency of manifest.dependencies) {
        context.assertWithinDeadline();
        for (const rule of frameworkRules) {
          if (
            rule.ecosystem === manifest.ecosystem &&
            rule.dependencies(dependency.name)
          ) {
            addDetection(
              rule.name,
              rule.ecosystem,
              0.75,
              `${manifest.path} declares ${dependency.name}; a declared dependency does not prove that the framework is used at runtime.`,
              manifest.path,
              `dependency:${rule.name}:${manifest.path}:${dependency.name}`,
            );
          }
        }
      }
    }

    for (const file of [...context.snapshot.files].sort((left, right) =>
      compareStableText(left.path, right.path),
    )) {
      context.assertWithinDeadline();
      const framework = frameworkConfig(file.path);
      if (framework === undefined) {
        continue;
      }
      addDetection(
        framework,
        "javascript",
        0.9,
        `Configuration file ${file.path} is present; its presence suggests a ${framework} setup but does not establish runtime usage.`,
        file.path,
        `config:${framework}:${file.path}`,
      );
    }

    const frameworks: FrameworkData["frameworks"] = [];
    const findings: Finding[] = [];
    for (const [name, detection] of [...detected.entries()].sort(
      ([left], [right]) => compareStableText(left, right),
    )) {
      const record: FrameworkRecord = {
        name,
        ecosystem: detection.ecosystem,
        confidence: detection.confidence,
        rationale: detection.rationale,
        evidenceIds: [...new Set(detection.evidenceIds)].slice(0, 100),
      };
      frameworks.push(record);
      findings.push(
        createFinding("frameworks", {
          identity: `framework:${name}`,
          kind: "hypothesis",
          category: "framework-detection",
          title: `Possible ${name} usage`,
          summary: detection.rationale,
          severity: "low",
          confidence: detection.confidence,
          evidenceIds: record.evidenceIds,
        }),
      );
    }

    const diagnostics = [];
    if (context.snapshot.scan.truncated) {
      diagnostics.push(
        moduleDiagnostic(
          "frameworks",
          "partial-snapshot",
          "Framework indicators may be incomplete because the repository snapshot is partial.",
        ),
      );
    }
    if (context.manifestIndex.diagnostics.length > 0) {
      diagnostics.push(
        moduleDiagnostic(
          "frameworks",
          "manifest-scan-partial",
          "Framework detection may be incomplete because one or more dependency manifests could not be fully parsed.",
        ),
      );
    }
    if (evidenceLimitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "frameworks",
          "evidence-limit",
          "Additional framework indicators were omitted after reaching the evidence limit.",
        ),
      );
    }
    return {
      contribution: moduleContribution(
        "frameworks",
        findings,
        evidence,
        diagnostics,
        diagnostics.length === 0 ? "complete" : "partial",
      ),
      data: { frameworks: frameworks.slice(0, 100) },
    };
  },
};
