"use client";

import {
  Archive,
  ArrowRight,
  Check,
  FileArchive,
  FileCode2,
  FileSearch,
  FolderTree,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";

import { useAnalysisResult } from "@/components/analysis-result-provider";
import { Button } from "@/components/ui/button";
import { PROCESSING_LIMITS } from "@/lib/analysis/limits";
import type { AnalysisResult } from "@/lib/analysis/types";

type UploadError = {
  code: string;
  message: string;
};

const investigationAreas = [
  {
    icon: FolderTree,
    title: "Project structure",
    description: "Languages, frameworks, manifests, and configuration signals.",
  },
  {
    icon: FileCode2,
    title: "Unfinished work",
    description: "TODO, FIXME, HACK, XXX, and BUG notes in source comments.",
  },
  {
    icon: FileSearch,
    title: "Dependency trails",
    description: "JavaScript and TypeScript imports, resolutions, and cycles.",
  },
];

const analysisStages = [
  "Inspecting archive",
  "Mapping project structure",
  "Investigating unfinished work",
  "Tracing dependencies",
  "Assembling archaeological report",
];

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MiB`;
}

function parseApiError(value: unknown): UploadError {
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null &&
    "code" in value.error &&
    "message" in value.error &&
    typeof value.error.code === "string" &&
    typeof value.error.message === "string"
  ) {
    return { code: value.error.code, message: value.error.message };
  }
  return {
    code: "INTERNAL_ERROR",
    message: "The analysis could not be completed. Please try again.",
  };
}

function countFindings(result: AnalysisResult): number {
  return Object.values(result.modules).reduce(
    (total, module) => total + module.findings.length,
    0,
  );
}

export default function Home() {
  const router = useRouter();
  const { setResult, handoffId } = useAnalysisResult();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [result, setLocalResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<UploadError | null>(null);

  const maxBytes = PROCESSING_LIMITS.maxArchiveBytes;

  function chooseFile(candidate: File | undefined) {
    if (candidate === undefined) return;
    setError(null);
    setLocalResult(null);
    if (!candidate.name.toLowerCase().endsWith(".zip")) {
      setFile(null);
      setError({
        code: "UNSUPPORTED_FILE",
        message: "This tool accepts ZIP archives only. Choose a .zip file.",
      });
      return;
    }
    if (candidate.size > maxBytes) {
      setFile(null);
      setError({
        code: "ARCHIVE_TOO_LARGE",
        message: `This archive is ${formatBytes(candidate.size)}. The limit is ${formatBytes(maxBytes)}.`,
      });
      return;
    }
    setFile(candidate);
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    chooseFile(event.currentTarget.files?.[0]);
    event.currentTarget.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    chooseFile(event.dataTransfer.files[0]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (file === null || submittingRef.current) return;
    submittingRef.current = true;
    setIsAnalyzing(true);
    setError(null);
    setLocalResult(null);
    const controller = new AbortController();
    requestRef.current = controller;

    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/analyses", {
        method: "POST",
        body,
        signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(parseApiError(payload));
        return;
      }
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("analysisId" in payload) ||
        typeof payload.analysisId !== "string"
      ) {
        setError({
          code: "INVALID_RESPONSE",
          message: "The server returned an invalid report. Please retry.",
        });
        return;
      }
      const analysis = payload as AnalysisResult;
      const reportId = response.headers.get("X-Analysis-Report-ID");
      if (reportId === null) {
        setError({
          code: "INVALID_RESPONSE",
          message:
            "The server returned an invalid report handoff. Please retry.",
        });
        return;
      }
      setResult(analysis, reportId);
      setLocalResult(analysis);
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        return;
      }
      setError({
        code: "NETWORK_ERROR",
        message:
          "The connection was interrupted. Check your network and retry.",
      });
    } finally {
      requestRef.current = null;
      submittingRef.current = false;
      setIsAnalyzing(false);
    }
  }

  function cancelAnalysis() {
    requestRef.current?.abort();
  }

  function removeFile() {
    setFile(null);
    setError(null);
    setLocalResult(null);
    if (inputRef.current !== null) inputRef.current.value = "";
  }

  function openReport() {
    if (result !== null && handoffId !== null) {
      router.push(`/analyses/${encodeURIComponent(handoffId)}`);
    }
  }

  return (
    <main className="min-h-screen bg-[#f5f2eb] text-[#20231f]">
      <header className="mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-5 sm:px-8 lg:px-12">
        <Link
          href="/"
          className="flex items-center gap-3"
          aria-label="Sleuth home"
        >
          <span className="flex size-10 items-center justify-center rounded-full bg-[#26392f] text-[#f4f0e7]">
            <Archive aria-hidden="true" size={19} strokeWidth={1.7} />
          </span>
          <h1 className="font-serif text-lg font-semibold tracking-tight">
            Sleuth
          </h1>
        </Link>
        <span className="hidden items-center gap-2 text-xs font-medium tracking-[0.16em] text-[#697168] uppercase sm:flex">
          <span className="size-1.5 rounded-full bg-[#a16c3e]" />
          Private, ephemeral analysis
        </span>
      </header>

      <div className="mx-auto grid w-full max-w-7xl gap-12 px-5 pt-10 pb-20 sm:px-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(400px,0.95fr)] lg:gap-16 lg:px-12 lg:pt-20">
        <section className="flex flex-col justify-center">
          <div className="mb-6 flex items-center gap-3 text-xs font-medium tracking-[0.2em] text-[#8e633f] uppercase">
            <span className="h-px w-8 bg-[#a16c3e]" />
            Repository field notes · 01
          </div>
          <h2 className="max-w-2xl font-serif text-5xl leading-[1.03] font-medium tracking-[-0.045em] text-[#20231f] sm:text-6xl lg:text-7xl">
            Every codebase
            <br />
            has a <span className="text-[#8b6846] italic">story.</span>
          </h2>
          <p className="mt-6 max-w-xl font-serif text-2xl leading-snug text-[#566057] sm:text-[1.7rem]">
            Uncover it.
          </p>
          <p className="mt-5 max-w-xl text-base leading-7 text-[#596158]">
            A careful investigation of your project&apos;s structure,
            technology, unfinished work, and JavaScript or TypeScript
            dependencies—with evidence attached to every finding.
          </p>

          <div className="mt-10 grid gap-5 border-t border-[#d6d2c8] pt-6 sm:grid-cols-3">
            {investigationAreas.map(
              ({ icon: Icon, title, description }, index) => (
                <article key={title} className="max-w-[15rem]">
                  <div className="mb-4 flex items-center gap-3">
                    <span className="font-mono text-[0.65rem] text-[#a16c3e]">
                      0{index + 1}
                    </span>
                    <Icon
                      aria-hidden="true"
                      size={16}
                      className="text-[#657065]"
                    />
                  </div>
                  <h2 className="text-sm font-semibold text-[#30372f]">
                    {title}
                  </h2>
                  <p className="mt-2 text-xs leading-5 text-[#6b7169]">
                    {description}
                  </p>
                </article>
              ),
            )}
          </div>
        </section>

        <section className="flex items-center">
          <div className="w-full rounded-2xl border border-[#d8d3c8] bg-[#fbfaf6] p-5 shadow-[0_24px_70px_-48px_rgba(27,36,29,0.42)] sm:p-8">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <p className="font-mono text-[0.68rem] tracking-[0.18em] text-[#8a6c4a] uppercase">
                  Begin an investigation
                </p>
                <h2 className="mt-2 font-serif text-2xl font-medium tracking-tight">
                  Bring a project archive
                </h2>
                <a
                  href="/lantern-ledger-demo.zip"
                  download
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#39513f] underline underline-offset-4"
                >
                  Try the synthetic sample archive
                  <ArrowRight aria-hidden="true" size={13} />
                </a>
              </div>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-[#ded9cf] text-[#697166]">
                <FileArchive aria-hidden="true" size={19} />
              </span>
            </div>

            <form onSubmit={submit}>
              <input
                ref={inputRef}
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                className="sr-only"
                aria-label="Choose a ZIP archive"
                onChange={onFileChange}
                data-testid="archive-input"
              />

              {!isAnalyzing && result === null && (
                <div
                  onDragEnter={(event) => {
                    event.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragOver={(event) => event.preventDefault()}
                  onDragLeave={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget as Node | null,
                      )
                    ) {
                      setIsDragging(false);
                    }
                  }}
                  onDrop={onDrop}
                  className={`rounded-xl border border-dashed px-5 py-9 text-center transition-colors sm:px-8 ${
                    isDragging
                      ? "border-[#627765] bg-[#edf0e9]"
                      : "border-[#c9c8bd] bg-[#f8f7f1]"
                  }`}
                  data-testid="drop-zone"
                >
                  {file === null ? (
                    <>
                      <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#e8ebe3] text-[#49604e]">
                        <Upload aria-hidden="true" size={20} />
                      </span>
                      <p className="mt-4 text-sm font-semibold text-[#313a32]">
                        Drop your project ZIP here
                      </p>
                      <p className="mt-1 text-xs text-[#73786f]">
                        or choose a file from your device
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        className="mt-5 h-10 border-[#c9c8bd] bg-[#fbfaf6] px-4 text-[#30372f] hover:bg-[#eceee7]"
                        onClick={() => inputRef.current?.click()}
                      >
                        Choose ZIP archive
                      </Button>
                      <p className="mt-4 font-mono text-[0.68rem] text-[#85877e]">
                        ZIP format · up to {formatBytes(maxBytes)}
                      </p>
                    </>
                  ) : (
                    <div className="flex flex-col items-center">
                      <span className="flex size-12 items-center justify-center rounded-full bg-[#e8ebe3] text-[#49604e]">
                        <FileArchive aria-hidden="true" size={20} />
                      </span>
                      <p className="mt-4 max-w-full truncate text-sm font-semibold text-[#30372f]">
                        {file.name}
                      </p>
                      <p className="mt-1 font-mono text-xs text-[#73786f]">
                        {formatBytes(file.size)}
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          className="h-9 border-[#c9c8bd] bg-[#fbfaf6] px-3 text-xs text-[#30372f]"
                          onClick={() => inputRef.current?.click()}
                        >
                          Replace file
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-9 px-3 text-xs text-[#74786f]"
                          onClick={removeFile}
                        >
                          <X aria-hidden="true" />
                          Remove
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isAnalyzing && (
                <div
                  className="rounded-xl border border-[#d8d3c8] bg-[#f8f7f1] p-5 sm:p-6"
                  aria-live="polite"
                  data-testid="analysis-loading"
                >
                  <div className="flex items-center gap-3">
                    <LoaderCircle
                      aria-hidden="true"
                      className="animate-spin text-[#526b57]"
                      size={20}
                    />
                    <div>
                      <p className="text-sm font-semibold text-[#30372f]">
                        Investigation in progress
                      </p>
                      <p className="mt-1 text-xs text-[#73786f]">
                        The server processes this as one request; exact stage
                        progress is not streamed.
                      </p>
                    </div>
                  </div>
                  <div className="mt-6 space-y-3 border-l border-[#d3d5ca] pl-4">
                    {analysisStages.map((stage, index) => (
                      <p
                        key={stage}
                        className="flex items-center gap-2 text-xs text-[#687068]"
                      >
                        <span className="font-mono text-[0.65rem] text-[#9a7954]">
                          0{index + 1}
                        </span>
                        {stage}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {error !== null && (
                <div
                  role="alert"
                  className="mt-4 rounded-lg border border-[#d8b8aa] bg-[#fbf0eb] px-4 py-3"
                  data-testid="upload-error"
                >
                  <p className="text-sm font-semibold text-[#853c2d]">
                    {error.message}
                  </p>
                  {error.code === "INVALID_ARCHIVE" && (
                    <p className="mt-1 text-xs leading-5 text-[#79584f]">
                      Confirm that the file is a complete ZIP archive and try
                      exporting it again.
                    </p>
                  )}
                </div>
              )}

              {result !== null && (
                <div
                  className="mt-4 rounded-xl border border-[#cbd4c8] bg-[#f0f3ec] p-5"
                  data-testid="analysis-success"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#344d3a]">
                    <Check aria-hidden="true" size={17} />
                    Investigation complete
                  </div>
                  <p className="mt-1 font-serif text-lg">
                    {result.repository.rootName}
                  </p>
                  <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                    <SummaryItem
                      label="Files"
                      value={result.repository.fileCount}
                    />
                    <SummaryItem
                      label="Language families"
                      value={result.report.fingerprint.languages.length}
                    />
                    <SummaryItem
                      label="Findings"
                      value={countFindings(result)}
                    />
                    <SummaryItem
                      label="Resolved imports"
                      value={
                        result.report.architecture.resolvedInternalEdgeCount
                      }
                    />
                  </div>
                  <p className="mt-3 text-xs text-[#566057]">
                    Languages:{" "}
                    {result.report.fingerprint.languages
                      .map(({ language }) => language)
                      .join(", ") || "none detected"}
                  </p>
                  <p className="mt-3 text-xs text-[#6e756a]">
                    {result.report.architecture.unresolvedEdgeCount} unresolved
                    internal import(s)
                  </p>
                </div>
              )}

              {!isAnalyzing && result === null && (
                <Button
                  type="submit"
                  disabled={file === null}
                  className="mt-4 h-12 w-full justify-between rounded-lg bg-[#2b4033] px-5 text-sm text-[#faf8f1] hover:bg-[#364e3e]"
                >
                  Start investigation
                  <ArrowRight aria-hidden="true" size={17} />
                </Button>
              )}

              {isAnalyzing && (
                <Button
                  type="button"
                  variant="outline"
                  className="mt-4 h-11 w-full border-[#c9c8bd] bg-transparent"
                  onClick={cancelAnalysis}
                >
                  Cancel analysis
                </Button>
              )}

              {result !== null && (
                <Button
                  type="button"
                  className="mt-4 h-12 w-full justify-between rounded-lg bg-[#2b4033] px-5 text-sm text-[#faf8f1] hover:bg-[#364e3e]"
                  onClick={openReport}
                  data-testid="view-report"
                >
                  View analysis report
                  <ArrowRight aria-hidden="true" size={17} />
                </Button>
              )}
            </form>

            <div className="mt-6 flex flex-col gap-3 border-t border-[#e1ddd3] pt-5 text-[0.7rem] leading-5 text-[#777a71] sm:flex-row sm:items-start">
              <ShieldCheck
                aria-hidden="true"
                size={16}
                className="mt-0.5 shrink-0 text-[#687966]"
              />
              <p>
                Archives are inspected in a private temporary location, never
                extracted publicly or executed. Uploaded files are not retained
                after processing.
              </p>
            </div>
          </div>
        </section>
      </div>

      <footer className="mx-auto flex w-full max-w-7xl flex-col gap-2 border-t border-[#d6d2c8] px-5 py-5 text-[0.68rem] text-[#777a71] sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-12">
        <span>Every codebase has a story. Uncover it.</span>
        <span className="inline-flex items-center gap-2 font-mono">
          <LockKeyhole aria-hidden="true" size={12} />
          {formatBytes(maxBytes)} maximum upload
        </span>
      </footer>
    </main>
  );
}

function SummaryItem({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-[#d9dfd4] bg-[#f8faf6] px-3 py-2">
      <p className="font-mono text-base text-[#314638]">{value}</p>
      <p className="mt-1 text-[0.65rem] text-[#747b70]">{label}</p>
    </div>
  );
}
