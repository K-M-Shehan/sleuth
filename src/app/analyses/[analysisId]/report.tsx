"use client";

import { Archive, ArrowLeft, RotateCw } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { useAnalysisResult } from "@/components/analysis-result-provider";
import { ReportDashboard } from "@/components/analysis-report/report-dashboard";
import { analysisResultSchema } from "@/lib/analysis/schema";
import type { AnalysisResult } from "@/lib/analysis/types";

export default function AnalysisReport({ analysisId }: { analysisId: string }) {
  const { result: inMemoryResult, handoffId } = useAnalysisResult();
  const parsedMemoryResult =
    handoffId === analysisId && inMemoryResult !== null
      ? analysisResultSchema.safeParse(inMemoryResult)
      : undefined;
  const memoryResult =
    parsedMemoryResult?.success === true ? parsedMemoryResult.data : null;
  const [remoteReport, setRemoteReport] = useState<{
    reportId: string;
    reloadToken: number;
    settled: boolean;
    result: AnalysisResult | null;
  }>(() => ({
    reportId: analysisId,
    reloadToken: 0,
    settled: false,
    result: null,
  }));
  const [reloadToken, setReloadToken] = useState(0);

  const loadReport = useCallback(
    async (signal: AbortSignal) => {
      const response = await fetch(
        `/api/analyses/${encodeURIComponent(analysisId)}`,
        {
          headers: { Accept: "application/json" },
          signal,
          cache: "no-store",
        },
      );
      if (!response.ok) return null;
      const payload: unknown = await response.json();
      const parsed = analysisResultSchema.safeParse(payload);
      return parsed.success ? parsed.data : null;
    },
    [analysisId],
  );

  useEffect(() => {
    if (memoryResult !== null) return;

    const controller = new AbortController();
    void loadReport(controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) {
          setRemoteReport({
            reportId: analysisId,
            reloadToken,
            settled: true,
            result: report,
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRemoteReport({
            reportId: analysisId,
            reloadToken,
            settled: true,
            result: null,
          });
        }
      });
    return () => controller.abort();
  }, [analysisId, loadReport, memoryResult, reloadToken]);

  const remoteStateMatches =
    remoteReport.reportId === analysisId &&
    remoteReport.reloadToken === reloadToken;
  const result =
    memoryResult ?? (remoteStateMatches ? remoteReport.result : null);
  const isLoading =
    memoryResult === null && (!remoteStateMatches || !remoteReport.settled);

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] text-sm text-[#667066]">
        Opening the Sleuth field report…
      </main>
    );
  }

  if (result === null) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f2eb] px-5 text-[#20231f]">
        <section className="max-w-lg rounded-2xl border border-[#d8d3c8] bg-[#fbfaf6] p-8 text-center">
          <p className="font-mono text-[0.62rem] tracking-[0.16em] text-[#8e633f] uppercase">
            Sleuth · field report
          </p>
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
            server process for a short time and are not available after a
            restart or from another process or instance.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-4">
            <button
              type="button"
              onClick={() => setReloadToken((token) => token + 1)}
              className="inline-flex items-center gap-2 text-sm font-medium text-[#39513f] underline underline-offset-4"
            >
              <RotateCw aria-hidden="true" size={15} />
              Retry
            </button>
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-sm font-medium text-[#39513f] underline underline-offset-4"
            >
              <ArrowLeft aria-hidden="true" size={15} />
              Return to upload
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return <ReportDashboard result={result} />;
}
