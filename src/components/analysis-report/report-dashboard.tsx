"use client";

import {
  Archive,
  ArrowUpRight,
  CircleAlert,
  FileCode2,
  FileText,
  FolderTree,
  GitBranch,
  Layers3,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import type { AnalysisResult, Evidence, Finding } from "@/lib/analysis/types";

import { DependencyGraph } from "./dependency-graph";
import {
  getAllFindings,
  getEvidenceMap,
  getUnfinishedWork,
} from "./report-utils";

const navigation = [
  { href: "#excavation-overview", label: "Overview" },
  { href: "#dependency-archaeology", label: "Dependencies" },
  { href: "#forgotten-work", label: "Forgotten work" },
  { href: "#project-anatomy", label: "Project anatomy" },
  { href: "#archaeological-report", label: "Report" },
];

function evidenceLocation(evidence: Evidence): string {
  if (evidence.source === "file") {
    if (evidence.lineStart === undefined) return evidence.path;
    const lineRange =
      evidence.lineEnd === undefined || evidence.lineEnd === evidence.lineStart
        ? `${evidence.lineStart}`
        : `${evidence.lineStart}-${evidence.lineEnd}`;
    return `${evidence.path}:${lineRange}`;
  }
  if (evidence.source === "archive-metadata") {
    return evidence.path ?? "Archive metadata";
  }
  return `Git commit ${evidence.commitSha.slice(0, 8)}`;
}

function evidenceForFinding(
  finding: Finding,
  evidenceById: Map<string, Evidence>,
): Evidence[] {
  return finding.evidenceIds.flatMap((id) => {
    const evidence = evidenceById.get(id);
    return evidence === undefined ? [] : [evidence];
  });
}

export function ReportDashboard({ result }: { result: AnalysisResult }) {
  const [markerFilter, setMarkerFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [fileFilter, setFileFilter] = useState("");
  const [visibleFindingCount, setVisibleFindingCount] = useState(100);
  const allFindings = useMemo(() => getAllFindings(result), [result]);
  const findingById = useMemo(
    () => new Map(allFindings.map((finding) => [finding.id, finding])),
    [allFindings],
  );
  const facts = useMemo(
    () => allFindings.filter((finding) => finding.kind === "fact"),
    [allFindings],
  );
  const hypotheses = useMemo(
    () => allFindings.filter((finding) => finding.kind === "hypothesis"),
    [allFindings],
  );
  const keyFindings = useMemo(
    () =>
      result.report.importantFindingIds.flatMap((id) => {
        const finding = findingById.get(id);
        return finding === undefined ? [] : [finding];
      }),
    [findingById, result.report.importantFindingIds],
  );
  const evidenceById = useMemo(() => getEvidenceMap(result), [result]);
  const unfinishedWork = useMemo(() => getUnfinishedWork(result), [result]);
  const filteredFindings = useMemo(
    () =>
      unfinishedWork.filter((finding) => {
        const marker =
          finding.title.match(/^(TODO|FIXME|HACK|XXX|BUG)/)?.[0] ?? "other";
        const evidence = evidenceForFinding(finding, evidenceById);
        const paths = evidence
          .filter((item) => item.source !== "git-commit")
          .map((item) => item.path ?? "");
        return (
          (markerFilter === "all" || marker === markerFilter) &&
          (severityFilter === "all" || finding.severity === severityFilter) &&
          (fileFilter.trim() === "" ||
            paths.some((path) =>
              path.toLowerCase().includes(fileFilter.trim().toLowerCase()),
            ))
        );
      }),
    [evidenceById, fileFilter, markerFilter, severityFilter, unfinishedWork],
  );
  const shownFindings = filteredFindings.slice(0, visibleFindingCount);
  const findingTotal = allFindings.length;
  const supportedLanguageFileCount = result.report.fingerprint.languages.reduce(
    (total, language) => total + language.fileCount,
    0,
  );

  function resetFindingLimit() {
    setVisibleFindingCount(100);
  }

  return (
    <main className="min-h-screen bg-[#f5f2eb] text-[#20231f]">
      <header className="mx-auto flex max-w-7xl items-center justify-between gap-5 px-5 py-5 sm:px-8 lg:px-12">
        <Link
          href="/"
          className="flex items-center gap-3"
          aria-label="Sleuth home"
        >
          <span className="flex size-10 items-center justify-center rounded-full bg-[#26392f] text-[#f4f0e7]">
            <Archive aria-hidden="true" size={18} />
          </span>
          <span className="font-serif text-lg font-semibold">Sleuth</span>
        </Link>
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-xs font-medium text-[#596158] hover:text-[#26392f]"
        >
          <span className="hidden sm:inline">New investigation</span>
          <span className="sm:hidden">New</span>
          <ArrowUpRight aria-hidden="true" size={15} />
        </Link>
      </header>

      <div className="mx-auto max-w-7xl px-5 pb-20 sm:px-8 lg:px-12">
        <section className="border-b border-[#d6d2c8] pt-7 pb-8 sm:pt-12">
          <p className="font-mono text-[0.65rem] tracking-[0.18em] text-[#8e633f] uppercase">
            Archaeological report · {result.analysisId.slice(-8)}
          </p>
          <div className="mt-4 flex flex-wrap items-end justify-between gap-5">
            <div>
              <h1 className="font-serif text-4xl font-medium tracking-tight sm:text-6xl">
                {result.repository.rootName}
              </h1>
              <p className="mt-3 max-w-3xl text-sm leading-6 text-[#626960]">
                {result.report.projectSummary}
              </p>
            </div>
            <p className="font-mono text-[0.65rem] text-[#777a71]">
              Archive · {result.repository.archiveName}
            </p>
          </div>
        </section>

        <nav
          aria-label="Report sections"
          className="sticky top-0 z-10 -mx-5 overflow-x-auto border-b border-[#d6d2c8] bg-[#f5f2eb]/95 px-5 backdrop-blur-sm sm:-mx-8 sm:px-8 lg:-mx-12 lg:px-12"
        >
          <ul className="mx-auto flex w-max max-w-7xl min-w-full gap-6 py-3">
            {navigation.map((item, index) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  className="text-xs font-medium whitespace-nowrap text-[#596158] hover:text-[#26392f]"
                >
                  <span className="mr-2 font-mono text-[0.6rem] text-[#a16c3e]">
                    0{index + 1}
                  </span>
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <section
          id="excavation-overview"
          className="scroll-mt-20 pt-10"
          aria-labelledby="overview-title"
        >
          <SectionHeading
            eyebrow="01 · Excavation overview"
            title="What the archive contains"
            id="overview-title"
          />
          <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <OverviewMetric
              id="metric-files"
              icon={<FileText aria-hidden="true" size={17} />}
              label="Files"
              value={result.repository.fileCount}
            />
            <OverviewMetric
              id="metric-directories"
              icon={<FolderTree aria-hidden="true" size={17} />}
              label="Directories"
              value={result.repository.directoryCount}
            />
            <OverviewMetric
              id="metric-findings"
              icon={<CircleAlert aria-hidden="true" size={17} />}
              label="Findings"
              value={findingTotal}
            />
            <OverviewMetric
              id="metric-resolved-imports"
              icon={<GitBranch aria-hidden="true" size={17} />}
              label="Resolved imports"
              value={result.report.architecture.resolvedInternalEdgeCount}
            />
            <OverviewMetric
              id="metric-unresolved-imports"
              icon={<FileCode2 aria-hidden="true" size={17} />}
              label="Unresolved relative imports"
              value={result.report.architecture.unresolvedEdgeCount}
            />
          </div>

          <div className="mt-7 grid gap-7 lg:grid-cols-[minmax(0,1.3fr)_minmax(17rem,0.7fr)]">
            <div>
              <h3 className="font-serif text-xl">Language signals</h3>
              {result.report.fingerprint.languages.length === 0 ? (
                <p className="mt-3 text-sm text-[#687068]">
                  No supported language extensions were detected.
                </p>
              ) : (
                <ul className="mt-4 space-y-3">
                  {result.report.fingerprint.languages.map((language) => (
                    <li
                      key={language.language}
                      className="grid grid-cols-[7rem_minmax(0,1fr)_5rem] items-center gap-3"
                    >
                      <span className="text-xs font-medium text-[#465047]">
                        {language.language}
                      </span>
                      <div
                        role="img"
                        aria-label={`${language.language}: ${language.percentage}%`}
                        className="h-2 overflow-hidden rounded-full bg-[#e1ded4]"
                      >
                        <div
                          className="h-full rounded-full bg-[#657b66]"
                          style={{
                            width: `${language.percentage}%`,
                          }}
                        />
                      </div>
                      <span className="text-right font-mono text-[0.65rem] text-[#777a71]">
                        {language.fileCount} · {language.percentage}%
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-[0.68rem] leading-5 text-[#777a71]">
                Counts are based on recognized file extensions
                {supportedLanguageFileCount === 0
                  ? "."
                  : ` (${supportedLanguageFileCount} files in supported language families).`}
              </p>
            </div>

            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <div className="flex items-center gap-2">
                <Layers3
                  aria-hidden="true"
                  size={16}
                  className="text-[#8e633f]"
                />
                <h3 className="font-serif text-xl">Analysis modules</h3>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-3">
                {Object.values(result.modules).map((module) => (
                  <li
                    key={module.module}
                    className="flex items-center justify-between gap-2 border-b border-[#e6e2d9] pb-2 text-[0.68rem]"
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
                            : module.status === "skipped"
                              ? "text-[#777a71]"
                              : "text-[#607560]"
                      }`}
                    >
                      {module.status}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {keyFindings.length > 0 && (
            <div className="mt-8 border-t border-[#d6d2c8] pt-5">
              <h3 className="font-serif text-xl">Notable findings</h3>
              <ul className="mt-3 grid gap-3 md:grid-cols-2">
                {keyFindings.slice(0, 6).map((finding) => (
                  <li
                    key={finding.id}
                    id={`finding-${finding.id}`}
                    className="rounded-lg border border-[#d8d3c8] bg-[#fbfaf6] p-4"
                  >
                    <h3 className="text-sm font-semibold text-[#354b39]">
                      {finding.title}
                    </h3>
                    <p className="mt-2 text-xs leading-5 text-[#687068]">
                      {finding.summary}
                    </p>
                    <EvidenceLinks
                      evidenceIds={finding.evidenceIds}
                      evidenceById={evidenceById}
                      anchorPrefix={`key-${finding.id}`}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-8 grid gap-6 border-t border-[#d6d2c8] pt-6 lg:grid-cols-2">
            <DiagnosticList result={result} />
            <div>
              <h3 className="font-serif text-xl">Analysis limitations</h3>
              <ul className="mt-3 space-y-2 text-xs leading-5 text-[#687068]">
                {result.report.limitations.map((limitation) => (
                  <li key={limitation} className="flex gap-2">
                    <span className="text-[#a16c3e]">—</span>
                    <span>{limitation}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section
          id="dependency-archaeology"
          className="mt-12 scroll-mt-20 border-t border-[#d6d2c8] pt-10"
          aria-labelledby="dependency-title"
        >
          <SectionHeading
            eyebrow="02 · Dependency archaeology"
            title="Trace the internal references"
            id="dependency-title"
          />
          <p className="mt-3 max-w-3xl text-sm leading-6 text-[#626960]">
            Resolved edges connect analyzed JavaScript or TypeScript files.
            External packages and unresolved relative paths are shown separately
            as opaque references, never as repository files.
          </p>
          <div className="mt-6">
            <DependencyGraph result={result} />
          </div>
        </section>

        <section
          id="forgotten-work"
          className="mt-12 scroll-mt-20 border-t border-[#d6d2c8] pt-10"
          aria-labelledby="forgotten-title"
        >
          <SectionHeading
            eyebrow="03 · Forgotten work explorer"
            title="Markers left in comments"
            id="forgotten-title"
          />
          <p className="mt-3 max-w-3xl text-sm leading-6 text-[#626960]">
            TODO-family markers are observations, not proof that work is
            unfinished or urgent. Severity follows the analyzer&apos;s marker
            rules and does not infer project impact.
          </p>

          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-[#596158]">
              Marker
              <select
                value={markerFilter}
                onChange={(event) => {
                  setMarkerFilter(event.currentTarget.value);
                  resetFindingLimit();
                }}
                className="mt-1.5 block h-10 w-full rounded-md border border-[#d1cec3] bg-[#fbfaf6] px-3 text-sm"
              >
                <option value="all">All markers</option>
                <option value="TODO">TODO</option>
                <option value="FIXME">FIXME</option>
                <option value="HACK">HACK</option>
                <option value="XXX">XXX</option>
                <option value="BUG">BUG</option>
              </select>
            </label>
            <label className="text-xs font-medium text-[#596158]">
              Severity
              <select
                value={severityFilter}
                onChange={(event) => {
                  setSeverityFilter(event.currentTarget.value);
                  resetFindingLimit();
                }}
                className="mt-1.5 block h-10 w-full rounded-md border border-[#d1cec3] bg-[#fbfaf6] px-3 text-sm"
              >
                <option value="all">All severities</option>
                <option value="info">Info</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </label>
            <label className="text-xs font-medium text-[#596158]">
              File path contains
              <input
                value={fileFilter}
                onChange={(event) => {
                  setFileFilter(event.currentTarget.value);
                  resetFindingLimit();
                }}
                placeholder="e.g. src/"
                className="mt-1.5 block h-10 w-full rounded-md border border-[#d1cec3] bg-[#fbfaf6] px-3 text-sm"
              />
            </label>
          </div>

          <p className="mt-4 font-mono text-[0.68rem] text-[#777a71]">
            {filteredFindings.length} of {unfinishedWork.length} findings match
          </p>
          {filteredFindings.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-[#c9c8bd] bg-[#fbfaf6] px-5 py-10 text-center">
              <p className="font-serif text-xl text-[#30372f]">
                {unfinishedWork.length === 0
                  ? "No unfinished-work markers were reported"
                  : "No markers match these filters"}
              </p>
              <p className="mt-2 text-sm text-[#687068]">
                {unfinishedWork.length === 0
                  ? "The scan found no supported TODO, FIXME, HACK, XXX, or BUG comments in available text."
                  : "Adjust the marker, severity, or path filter to broaden this view."}
              </p>
            </div>
          ) : (
            <ol className="mt-3 divide-y divide-[#dedacf]">
              {shownFindings.map((finding) => (
                <li key={finding.id} className="py-5">
                  <FindingCard finding={finding} evidenceById={evidenceById} />
                </li>
              ))}
            </ol>
          )}
          {shownFindings.length < filteredFindings.length && (
            <button
              type="button"
              onClick={() => setVisibleFindingCount((count) => count + 100)}
              className="mt-4 rounded-md border border-[#c9c8bd] px-4 py-2 text-xs font-medium text-[#39513f] hover:bg-[#eceee7]"
            >
              Show next{" "}
              {Math.min(100, filteredFindings.length - shownFindings.length)}{" "}
              findings
            </button>
          )}
        </section>

        <section
          id="project-anatomy"
          className="mt-12 scroll-mt-20 border-t border-[#d6d2c8] pt-10"
          aria-labelledby="anatomy-title"
        >
          <SectionHeading
            eyebrow="04 · Project anatomy"
            title="Technology and manifest signals"
            id="anatomy-title"
          />
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <h3 className="font-serif text-xl">Dependency manifests</h3>
              {result.report.fingerprint.manifests.length === 0 ? (
                <p className="mt-3 text-sm leading-6 text-[#687068]">
                  No recognized dependency manifests were found in the available
                  repository files.
                </p>
              ) : (
                <ul className="mt-4 divide-y divide-[#e4e0d7]">
                  {result.report.fingerprint.manifests.map((manifest) => (
                    <li
                      key={manifest.path}
                      className="py-4 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <code className="text-xs font-semibold break-all text-[#354b39]">
                          {manifest.path}
                        </code>
                        <span className="font-mono text-[0.62rem] text-[#777a71]">
                          {manifest.ecosystem}
                          {manifest.packageManager === undefined
                            ? ""
                            : ` · ${manifest.packageManager}`}
                        </span>
                      </div>
                      {manifest.dependencies.length === 0 ? (
                        <p className="mt-2 text-xs text-[#687068]">
                          No dependencies were extracted.
                        </p>
                      ) : (
                        <ul className="mt-2 flex flex-wrap gap-1.5">
                          {manifest.dependencies
                            .slice(0, 20)
                            .map((dependency) => (
                              <li
                                key={dependency.name}
                                className="rounded border border-[#e0ddd3] bg-[#f5f3ed] px-2 py-1 font-mono text-[0.62rem] text-[#596158]"
                                title={`${dependency.name}${dependency.version === undefined ? "" : ` ${dependency.version}`}`}
                              >
                                {dependency.name}
                                {dependency.version === undefined
                                  ? ""
                                  : ` ${dependency.version}`}
                              </li>
                            ))}
                        </ul>
                      )}
                      {manifest.dependencies.length > 20 && (
                        <p className="mt-2 text-[0.65rem] text-[#777a71]">
                          {manifest.dependencies.length - 20} more dependencies
                          not shown here
                        </p>
                      )}
                      {manifest.truncated && (
                        <p className="mt-2 text-[0.65rem] text-[#9a6b39]">
                          Dependency details were truncated by analysis limits.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-6">
              <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
                <h3 className="font-serif text-xl">Package managers</h3>
                {result.report.fingerprint.packageManagers.length === 0 ? (
                  <p className="mt-3 text-xs text-[#687068]">
                    No package-manager signals were reported.
                  </p>
                ) : (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {result.report.fingerprint.packageManagers.map(
                      (manager) => (
                        <li
                          key={`${manager.ecosystem}:${manager.name}`}
                          className="rounded border border-[#e0ddd3] bg-[#f5f3ed] px-2 py-1 font-mono text-[0.65rem] text-[#596158]"
                        >
                          {manager.name} · {manager.ecosystem}
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </div>
              <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
                <h3 className="font-serif text-xl">Framework signals</h3>
                {result.report.fingerprint.frameworks.length === 0 ? (
                  <p className="mt-3 text-sm leading-6 text-[#687068]">
                    No framework indicators were detected.
                  </p>
                ) : (
                  <ul className="mt-4 space-y-4">
                    {result.report.fingerprint.frameworks.map((framework) => (
                      <li
                        key={`${framework.ecosystem}:${framework.name}`}
                        className="border-l-2 border-[#b08961] pl-3"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-sm font-semibold text-[#354b39]">
                            Possible {framework.name}
                          </span>
                          <span className="font-mono text-[0.62rem] text-[#777a71]">
                            {Math.round(framework.confidence * 100)}% signal
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-5 text-[#687068]">
                          {framework.rationale}
                        </p>
                        <EvidenceLinks
                          evidenceIds={framework.evidenceIds}
                          evidenceById={evidenceById}
                          anchorPrefix={`framework-${framework.name}`}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
                <h3 className="font-serif text-xl">Configuration files</h3>
                {result.report.fingerprint.configurations.length === 0 ? (
                  <p className="mt-3 text-sm text-[#687068]">
                    No recognized configuration files were reported.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {result.report.fingerprint.configurations
                      .slice(0, 30)
                      .map((configuration) => (
                        <li
                          key={configuration.path}
                          className="flex flex-wrap justify-between gap-2 text-xs"
                        >
                          <code className="break-all text-[#354b39]">
                            {configuration.path}
                          </code>
                          <span className="text-[#777a71]">
                            {configuration.kind}
                          </span>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </section>

        <section
          id="archaeological-report"
          className="mt-12 scroll-mt-20 border-t border-[#d6d2c8] pt-10"
          aria-labelledby="report-title"
        >
          <SectionHeading
            eyebrow="05 · Archaeological report"
            title="What the evidence supports"
            id="report-title"
          />
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <NarrativeColumn
              title="Observed facts"
              description="Claims below come directly from validated inventory, language, manifest, and import results."
              findings={facts.slice(0, 8)}
              evidenceById={evidenceById}
              emptyText="No fact findings were returned by the analysis modules."
            />
            <NarrativeColumn
              title="Possible interpretations"
              description="These are explicitly marked hypotheses; they are not conclusions about intent or runtime behavior."
              findings={hypotheses.slice(0, 8)}
              evidenceById={evidenceById}
              emptyText="No hypotheses were returned by the analysis modules."
            />
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <h3 className="font-serif text-xl">Limits of this reading</h3>
              <ul className="mt-4 space-y-3 text-xs leading-5 text-[#687068]">
                {result.report.limitations.map((limitation) => (
                  <li key={limitation} className="flex gap-2">
                    <span className="font-mono text-[#a16c3e]">!</span>
                    <span>{limitation}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <p className="mt-5 text-[0.68rem] leading-5 text-[#777a71]">
            Narrative content is assembled deterministically from the report. No
            source code is executed and no AI-generated explanations are added.
          </p>
        </section>
      </div>
    </main>
  );
}

function SectionHeading({
  eyebrow,
  title,
  id,
}: {
  eyebrow: string;
  title: string;
  id: string;
}) {
  return (
    <div>
      <p className="font-mono text-[0.62rem] tracking-[0.16em] text-[#8e633f] uppercase">
        {eyebrow}
      </p>
      <h2
        id={id}
        className="mt-2 font-serif text-3xl font-medium tracking-tight"
      >
        {title}
      </h2>
    </div>
  );
}

function OverviewMetric({
  id,
  icon,
  label,
  value,
}: {
  id: string;
  icon: React.ReactNode;
  label: string;
  value: number;
}) {
  return (
    <div
      id={id}
      data-testid={id}
      className="scroll-mt-24 rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-4"
    >
      <div className="flex items-center gap-2 text-[#7b806f]">
        {icon}
        <span className="text-xs">{label}</span>
      </div>
      <p className="mt-3 font-serif text-2xl text-[#30372f]">{value}</p>
    </div>
  );
}

function DiagnosticList({ result }: { result: AnalysisResult }) {
  const diagnostics = result.diagnostics.slice(0, 10);
  return (
    <div>
      <h3 className="font-serif text-xl">Diagnostics and caveats</h3>
      {diagnostics.length === 0 ? (
        <p className="mt-3 text-xs leading-5 text-[#687068]">
          No scan or analysis diagnostics were reported.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {diagnostics.map((diagnostic, index) => (
            <li
              key={`${diagnostic.phase}:${diagnostic.code}:${diagnostic.path ?? ""}:${index}`}
              className="rounded-md border border-[#dedacf] bg-[#fbfaf6] px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`font-mono text-[0.6rem] uppercase ${
                    diagnostic.severity === "error"
                      ? "text-[#9b493a]"
                      : diagnostic.severity === "warning"
                        ? "text-[#9a6b39]"
                        : "text-[#687068]"
                  }`}
                >
                  {diagnostic.severity}
                </span>
                <span className="font-mono text-[0.6rem] text-[#777a71]">
                  {diagnostic.phase}
                  {diagnostic.module === undefined
                    ? ""
                    : ` · ${diagnostic.module}`}
                </span>
              </div>
              <p className="mt-1 text-xs leading-5 text-[#596158]">
                {diagnostic.message}
              </p>
              {diagnostic.path !== undefined && (
                <code className="mt-1 block text-[0.62rem] break-all text-[#8e633f]">
                  {diagnostic.path}
                </code>
              )}
            </li>
          ))}
          {result.diagnostics.length > diagnostics.length && (
            <li className="text-[0.65rem] text-[#777a71]">
              {result.diagnostics.length - diagnostics.length} additional
              diagnostics are available in the analysis result.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function FindingCard({
  finding,
  evidenceById,
}: {
  finding: Finding;
  evidenceById: Map<string, Evidence>;
}) {
  return (
    <article
      id={`finding-${finding.id}`}
      className="scroll-mt-24"
      data-testid="finding-card"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-[#30372f]">
          {finding.title}
        </h3>
        <span className="rounded-full border border-[#d9d4c9] px-2 py-0.5 font-mono text-[0.6rem] text-[#777a71]">
          {finding.severity ?? "unrated"}
        </span>
        <span className="rounded-full bg-[#e8ebe3] px-2 py-0.5 font-mono text-[0.6rem] text-[#526b57]">
          {finding.kind}
          {finding.kind === "hypothesis"
            ? ` · ${Math.round(finding.confidence * 100)}% confidence`
            : ""}
        </span>
        <span className="rounded-full border border-[#d9d4c9] px-2 py-0.5 font-mono text-[0.6rem] text-[#777a71]">
          {finding.category}
        </span>
      </div>
      <p className="mt-2 max-w-4xl text-sm leading-6 text-[#626960]">
        {finding.summary}
      </p>
      <EvidenceLinks
        evidenceIds={finding.evidenceIds}
        evidenceById={evidenceById}
        anchorPrefix={`todo-${finding.id}`}
      />
    </article>
  );
}

function EvidenceLinks({
  evidenceIds,
  evidenceById,
  anchorPrefix,
}: {
  evidenceIds: string[];
  evidenceById: Map<string, Evidence>;
  anchorPrefix: string;
}) {
  const [openEvidenceId, setOpenEvidenceId] = useState<string | null>(null);
  const links = evidenceIds.flatMap((id) => {
    const evidence = evidenceById.get(id);
    return evidence === undefined ? [] : [{ id, evidence }];
  });
  if (links.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2">
      {links.map(({ id, evidence }) => (
        <li key={id} className="max-w-full">
          <a
            href={`#evidence-${anchorPrefix}-${id}`}
            onClick={() => setOpenEvidenceId(id)}
            className="text-[0.65rem] break-all text-[#39513f] underline underline-offset-4"
          >
            Evidence · {evidenceLocation(evidence)}
          </a>
          <details
            id={`evidence-${anchorPrefix}-${id}`}
            open={openEvidenceId === id}
            onToggle={(event) => {
              if (!event.currentTarget.open && openEvidenceId === id) {
                setOpenEvidenceId(null);
              } else if (event.currentTarget.open) {
                setOpenEvidenceId(id);
              }
            }}
            className="mt-1 scroll-mt-24 rounded-md border-l-2 border-[#b08961] bg-[#f7f5ef] px-3 py-2"
          >
            <summary className="cursor-pointer font-mono text-[0.62rem] break-all text-[#8a6c4a]">
              {evidence.source} evidence · {evidenceLocation(evidence)}
            </summary>
            {evidence.excerpt !== undefined && (
              <pre className="mt-2 overflow-x-auto font-mono text-[0.68rem] leading-5 break-words whitespace-pre-wrap text-[#596158]">
                {evidence.excerpt}
              </pre>
            )}
            <p className="mt-1 font-mono text-[0.55rem] break-all text-[#93948a]">
              {evidence.id}
            </p>
          </details>
        </li>
      ))}
    </ul>
  );
}

function NarrativeColumn({
  title,
  description,
  findings,
  evidenceById,
  emptyText,
}: {
  title: string;
  description: string;
  findings: Finding[];
  evidenceById: Map<string, Evidence>;
  emptyText: string;
}) {
  return (
    <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
      <h3 className="font-serif text-xl">{title}</h3>
      <p className="mt-2 text-xs leading-5 text-[#687068]">{description}</p>
      {findings.length === 0 ? (
        <p className="mt-4 text-xs text-[#687068]">{emptyText}</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {findings.map((finding) => (
            <li key={finding.id} className="border-t border-[#e4e0d7] pt-3">
              <p className="text-xs font-semibold text-[#354b39]">
                {finding.title}
              </p>
              <p className="mt-1 text-xs leading-5 text-[#687068]">
                {finding.summary}
              </p>
              <EvidenceLinks
                evidenceIds={finding.evidenceIds.slice(0, 3)}
                evidenceById={evidenceById}
                anchorPrefix={`narrative-${finding.id}`}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
