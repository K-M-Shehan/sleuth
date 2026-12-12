"use client";

import dynamic from "next/dynamic";

import type { AnalysisResult } from "@/lib/analysis/types";

const DependencyGraphCanvas = dynamic(
  () => import("./dependency-graph-canvas"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[28rem] items-center justify-center rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] text-sm text-[#687068]">
        Preparing the dependency map…
      </div>
    ),
  },
);

export function DependencyGraph({ result }: { result: AnalysisResult }) {
  const { dependencyGraph, architecture } = result.report;
  const graphIsEmpty = dependencyGraph.nodes.length === 0;

  return (
    <div>
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <GraphMetric
          label="Full report · modules"
          value={architecture.moduleCount}
        />
        <GraphMetric
          label="Full report · resolved internal edges"
          value={architecture.resolvedInternalEdgeCount}
        />
        <GraphMetric
          label="Full report · unresolved relative imports"
          value={architecture.unresolvedEdgeCount}
        />
      </div>

      {graphIsEmpty ? (
        <div
          className="rounded-xl border border-dashed border-[#c9c8bd] bg-[#fbfaf6] px-5 py-12 text-center"
          data-testid="empty-dependency-graph"
        >
          <p className="font-serif text-xl text-[#30372f]">
            No JavaScript or TypeScript modules were mapped
          </p>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-[#687068]">
            Import analysis is limited to JavaScript and TypeScript. The
            language and manifest sections may still contain useful signals.
          </p>
        </div>
      ) : (
        <DependencyGraphCanvas
          graph={dependencyGraph}
          degrees={architecture.degrees}
        />
      )}

      {(architecture.circularDependencies.length > 0 ||
        architecture.potentialHotspots.length > 0) && (
        <div className="mt-5 grid gap-5 md:grid-cols-2">
          {architecture.circularDependencies.length > 0 && (
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <h3 className="font-serif text-lg">
                Circular dependency candidates
              </h3>
              <ul className="mt-3 space-y-2 text-xs leading-5 text-[#596158]">
                {architecture.circularDependencies.slice(0, 5).map((cycle) => (
                  <li key={cycle.join("|")}>{cycle.join(" → ")}</li>
                ))}
              </ul>
              <p className="mt-3 text-[0.7rem] leading-5 text-[#777a71]">
                These are cycles in the statically resolved graph, not proof of
                a runtime cycle or an architectural defect. Cycle metrics
                describe the full report graph, including files omitted from the
                canvas.
              </p>
              {architecture.circularDependencies.length > 5 && (
                <p className="mt-2 text-[0.65rem] text-[#777a71]">
                  {architecture.circularDependencies.length - 5} additional
                  cycles are present in the report.
                </p>
              )}
            </div>
          )}
          {architecture.potentialHotspots.length > 0 && (
            <div className="rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-5">
              <h3 className="font-serif text-lg">
                Frequently referenced files
              </h3>
              <ul className="mt-3 space-y-2 text-xs leading-5 text-[#596158]">
                {architecture.potentialHotspots.slice(0, 5).map((hotspot) => (
                  <li key={hotspot.path} className="flex justify-between gap-3">
                    <code className="break-all">{hotspot.path}</code>
                    <span className="shrink-0 font-mono text-[#8e633f]">
                      {hotspot.inDegree} in
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[0.7rem] leading-5 text-[#777a71]">
                High in-degree is an observation worth reviewing, not a quality
                score. Hotspot metrics describe the full report graph.
              </p>
              {architecture.potentialHotspots.length > 5 && (
                <p className="mt-2 text-[0.65rem] text-[#777a71]">
                  {architecture.potentialHotspots.length - 5} additional
                  hotspots are present in the report.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function GraphMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-[#d8d3c8] bg-[#fbfaf6] p-4">
      <p className="text-xs text-[#687068]">{label}</p>
      <p className="mt-2 font-serif text-2xl text-[#30372f]">{value}</p>
    </div>
  );
}
