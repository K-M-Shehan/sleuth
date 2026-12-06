import type { AnalysisDiagnostic, Evidence, Finding } from "../schema";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import {
  archiveEvidence,
  createFinding,
  moduleContribution,
} from "../evidence";
import { compareStableText } from "../stable-id";

export interface LanguageData {
  languages: {
    language: string;
    fileCount: number;
    percentage: number;
    evidenceIds: string[];
  }[];
}

const languageByExtension: Readonly<Record<string, string>> = {
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".py": "Python",
  ".pyi": "Python",
  ".java": "Java",
  ".c": "C",
  ".h": "C/C++",
  ".cc": "C++",
  ".cpp": "C++",
  ".cxx": "C++",
  ".hh": "C++",
  ".hpp": "C++",
  ".hxx": "C++",
  ".rs": "Rust",
};

function getLanguage(path: string): string | undefined {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return languageByExtension[extension];
}

export const languagesModule: AnalysisModule<LanguageData> = {
  id: "languages",
  emptyData: { languages: [] },
  run(context) {
    const filesByLanguage = new Map<string, typeof context.snapshot.files>();
    for (const file of [...context.snapshot.files].sort((left, right) =>
      compareStableText(left.path, right.path),
    )) {
      context.assertWithinDeadline();
      const language = getLanguage(file.path);
      if (language === undefined) {
        continue;
      }
      const files = filesByLanguage.get(language) ?? [];
      files.push(file);
      filesByLanguage.set(language, files);
    }

    const total = [...filesByLanguage.values()].reduce(
      (count, files) => count + files.length,
      0,
    );
    const evidence: Evidence[] = [];
    const findings: Finding[] = [];
    const languages: LanguageData["languages"] = [];
    const diagnostics: AnalysisDiagnostic[] = [];

    for (const [language, files] of [...filesByLanguage.entries()].sort(
      ([left], [right]) => compareStableText(left, right),
    )) {
      const sample = files.slice(0, 100);
      const evidenceIds = sample.map((file) => {
        const itemEvidence = archiveEvidence(
          "languages",
          file.path,
          `language:${language}:${file.path}`,
          `${language} detected from the ${file.path} filename extension.`,
        );
        evidence.push(itemEvidence);
        return itemEvidence.id;
      });
      const percentage =
        total === 0 ? 0 : Math.round((files.length / total) * 10_000) / 100;
      languages.push({
        language,
        fileCount: files.length,
        percentage,
        evidenceIds,
      });
      findings.push(
        createFinding("languages", {
          identity: `language:${language}`,
          kind: "fact",
          category: "language-distribution",
          title: `${language} files detected`,
          summary: `${files.length} inventoried files use extensions associated with ${language} (${percentage}% of supported-language files).`,
          severity: "info",
          evidenceIds,
        }),
      );
    }

    if (context.snapshot.scan.truncated) {
      diagnostics.push(
        moduleDiagnostic(
          "languages",
          "partial-snapshot",
          "Language counts use file paths from a snapshot whose content scan was partial.",
        ),
      );
    }

    return {
      contribution: moduleContribution(
        "languages",
        findings,
        evidence,
        diagnostics,
        diagnostics.length === 0 ? "complete" : "partial",
      ),
      data: {
        languages: languages.slice(0, 20),
      },
    };
  },
};
