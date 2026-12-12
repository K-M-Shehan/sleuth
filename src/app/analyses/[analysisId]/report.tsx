"use client";

import {
  ArrowLeft,
  Archive,
  CheckCircle2,
  CircleAlert,
  FileCode2,
  FileText,
  GitBranch,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import { useAnalysisResult } from "@/components/analysis-result-provider";
import type { AnalysisResult } from "@/lib/analysis/types";

function findingCount(modules: AnalysisResult["modules"]): number {
  return Object.values(modules).reduce(
    (total, module) => total + module.findings.length,
    0,
  );
}

export default function AnalysisReport() {
  const { analysisId } = useParams<{ analysisId: string }>();
  const { result: inMemoryResult, handoffId } = useAnalysisResult();
  const [result, setResult] = useState<AnalysisResult | null>(
    handoffId === analysisId ? inMemoryResult : null,
  );
  const [isLoading, setIsLoading] = useState(result === null);

  useEffect(() => {
    if (handoffId === analysisId && inMemoryResult !== null) {
      return;
    }
    let cancelled = false;
    void fetch(`/api/analyses/${encodeURIComponent(analysisId)}`, {
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) return undefined;
        const payload: unknown = await response.json();
        return payload as AnalysisResult;
      })
      .then((payload) => {
        if (!cancelled) {
          setResult(payload ?? null);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [analysisId, handoffId, inMemoryResult]);

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] text-sm text-[#667066]">
        Opening the field report…
      </main>
    );
  }

  if (result === null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] px-5 text-[#20231f]">
        <section className="max-w-lg rounded-2xl border border-[#d8d3c8] bg-[#fbfaf6] p-8 text-center">
          <Archive
            aria-hidden="true"
            className="mx-auto text-[#687966]"
            size={28}
          />
          <h1 className="mt-5 font-serif text-2xl">
            This field report is not in this session
          </h1>
          <p className="mt-3 text-sm leading-6 text-[#687068]">
            This report is unavailable or expired. Reports are kept in this
            server process for a short time and are not available after refresh
            in another process or instance.
          </p>
          <Link
            href="/"
            className="mt-6 inline-flex items-center gap-2 text-sm font-medium text-[#39513f] underline underline-offset-4"
          >
            <ArrowLeft aria-hidden="true" size={15} />
            Return to upload
          </Link>
        </section>
      </main>
    );
  }

  const findings = Object.values(result.modules)
    .flatMap((module) => module.findings)
    .slice(0, 12);
  const evidenceById = new Map(
    Object.values(result.modules)
      .flatMap((module) => module.evidence)
      .map((evidence) => [evidence.id, evidence]),
  );

  return (
    <main className="min-h-screen bg-[#f5f2eb] text-[#20231f]">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Link href="/" className="flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-full bg-[#26392f] text-[#f4f0e7]">
            <Archive aria-hidden="true" size={17} />
          </span>
          <span className="font-serif font-semibold">
            Digital Archaeologist
          </span>
        </Link>
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-xs font-medium text-[#596158] hover:text-[#26392f]"
        >
          <ArrowLeft aria-hidden="true" size={14} />
          New investigation
        </Link>
      </header>

      <div className="mx-auto max-w-6xl px-5 pt-9 pb-20 sm:px-8">
        <div className="border-b border-[#d6d2c8] pb-8">
          <p className="font-mono text-xs tracking-[0.18em] text-[#8e633f] uppercase">
            Archaeological report · {result.analysisId.slice(-8)}
          </p>
          <h1 className="mt-4 font-serif text-4xl font-medium tracking-tight sm:text-5xl">
            {result.repository.rootName}
          </h1>
          <p className="mt-4 max-w-3xl text-sm leading-6 text-[#626960]">
            {result.report.projectSummary}
          </p>
        </div>

        <section
          className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          aria-label="Investigation summary"
        >
          <ReportStat
            icon={<FileText aria-hidden="true" size={17} />}
            label="Files analysed"
            value={result.repository.fileCount}
          />
          <ReportStat
            icon={<FileCode2 aria-hidden="true" size={17} />}
            label="Languages detected"
            value={
              result.report.fingerprint.languages
                .map(({ language }) => language)
                .join(", ") || "None detected"
            }
          />
          <ReportStat
            icon={<CircleAlert aria-hidden="true" size={17} />}
            label="Findings"
            value={findingCount(result.modules)}
          />
          <ReportStat
            icon={<GitBranch aria-hidden="true" size={17} />}
            label="Internal imports"
            value={`${result.report.architecture.resolvedInternalEdgeCount} resolved · ${result.report.architecture.unresolvedEdgeCount} unresolved`}
          />
        </section>

        <section className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(260px,0.6fr)]">
          <div>
            <div className="flex items-end justify-between border-b border-[#d6d2c8] pb-3">
              <div>
                <p className="font-mono text-[0.65rem] tracking-[0.16em] text-[#8e633f] uppercase">
                  Evidence register
                </p>
                <h2 className="mt-2 font-serif text-2xl">Notable findings</h2>
              </div>
              <span className="font-mono text-xs text-[#777a71]">
                {findings.length} shown
              </span>
            </div>
            {findings.length === 0 ? (
              <p className="py-8 text-sm text-[#687068]">
                No findings were reported by the completed analysis modules.
              </p>
            ) : (
              <ol className="divide-y divide-[#dedacf]">
                {findings.map((finding) => {
                  const evidence = evidenceById.get(
                    finding.evidenceIds[0] ?? "",
                  );
                  return (
                    <li key={finding.id} className="py-5">
                      <div className="flex items-start gap-3">
                        <CheckCircle2
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[#73816f]"
                          size={17}
                        />
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-[#30372f]">
                              {finding.title}
                            </h3>
                            <span className="rounded-full border border-[#d9d4c9] px-2 py-0.5 font-mono text-[0.6rem] text-[#777a71]">
                              {finding.category}
                            </span>
                          </div>
                          <p className="mt-2 text-sm leading-6 text-[#626960]">
                            {finding.summary}
                          </p>
                          {evidence !== undefined && (
                            <p className="mt-3 font-mono text-xs text-[#8a6c4a]">
                              {"path" in evidence
                                ? evidence.path
                                : "Archive metadata"}
                              {"lineStart" in evidence &&
                                evidence.lineStart !== undefined &&
                                ` · line ${evidence.lineStart}`}
                            </p>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <aside className="space-y-7">
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <p className="font-mono text-[0.65rem] tracking-[0.16em] text-[#8e633f] uppercase">
                Module status
              </p>
              <ul className="mt-4 space-y-3">
                {Object.values(result.modules).map((module) => (
                  <li
                    key={module.module}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-[#4c554c]">
                      {module.module.replace("-", " ")}
                    </span>
                    <span
                      className={`font-mono uppercase ${
                        module.status === "failed"
                          ? "text-[#9b493a]"
                          : module.status === "partial"
                            ? "text-[#9a6b39]"
                            : "text-[#607560]"
                      }`}
                    >
                      {module.status}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <p className="font-mono text-[0.65rem] tracking-[0.16em] text-[#8e633f] uppercase">
                Analysis limits
              </p>
              <ul className="mt-4 space-y-2 text-xs leading-5 text-[#687068]">
                {result.report.limitations.slice(0, 5).map((limitation) => (
                  <li key={limitation}>— {limitation}</li>
                ))}
              </ul>
            </div>
          </aside>
        </section>
      </div>
    </main>
  );
}

function ReportStat({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-4">
      <div className="flex items-center gap-2 text-[#7b806f]">
        {icon}
        <span className="text-xs">{label}</span>
      </div>
      <p className="mt-3 font-serif text-xl text-[#30372f]">{value}</p>
    </div>
  );
}
