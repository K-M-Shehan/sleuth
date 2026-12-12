"use client";

import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import { useMemo, useState } from "react";

import {
  GRAPH_RENDER_LIMITS,
  mapDependencyGraph,
  type ReportGraphNode,
  type ReportGraphNodeData,
} from "./graph-model";

function ReportNodeView({ data, selected }: NodeProps<ReportGraphNode>) {
  return (
    <div
      data-testid={`dependency-graph-${data.kind}-node`}
      className={`max-w-52 rounded-lg border px-3 py-2 shadow-sm ${
        data.kind === "reference"
          ? "border-dashed border-[#c69a6d] bg-[#fbf2e7] text-[#704b2c]"
          : "border-[#c9d1c5] bg-[#f7f8f3] text-[#30372f]"
      } ${selected ? "ring-2 ring-[#526b57] ring-offset-2" : ""}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        id="input"
        className="report-node-handle"
      />
      <p className="truncate font-mono text-[0.68rem] font-semibold">
        {data.label}
      </p>
      <p className="mt-1 text-[0.6rem] tracking-wide text-[#72776d] uppercase">
        {data.kind === "file"
          ? (data.language ?? "source")
          : `${data.resolution} import`}
      </p>
      <Handle
        type="source"
        position={Position.Right}
        id="output"
        className="report-node-handle"
      />
    </div>
  );
}

const nodeTypes: NodeTypes = { reportNode: ReportNodeView };

export default function DependencyGraphCanvas({
  graph,
  degrees,
}: {
  graph: Parameters<typeof mapDependencyGraph>[0];
  degrees: { path: string; inDegree: number; outDegree: number }[];
}) {
  const mapped = useMemo(() => mapDependencyGraph(graph), [graph]);
  const [selectedNode, setSelectedNode] = useState<ReportGraphNode | null>(
    null,
  );
  const selectedData = selectedNode?.data as ReportGraphNodeData | undefined;
  const selectedDegree =
    selectedData?.path === undefined
      ? undefined
      : degrees.find((degree) => degree.path === selectedData.path);

  return (
    <div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div
          className="h-[28rem] overflow-hidden rounded-xl border border-[#d8d3c8] bg-[#fbfaf6]"
          data-testid="dependency-graph"
        >
          <ReactFlow
            nodes={mapped.nodes}
            edges={mapped.edges}
            nodeTypes={nodeTypes}
            onNodeClick={(_event, node) =>
              setSelectedNode(node as ReportGraphNode)
            }
            fitView
            fitViewOptions={{ padding: 0.18 }}
            minZoom={0.15}
            maxZoom={1.6}
            onlyRenderVisibleElements
            proOptions={{ hideAttribution: true }}
          >
            <Background color="#d9d8ce" gap={24} size={1} />
            <Controls
              position="top-right"
              showInteractive={false}
              aria-label="Dependency graph controls"
            />
          </ReactFlow>
        </div>

        <aside
          className="min-h-36 rounded-xl border border-[#d8d3c8] bg-[#fbfaf6] p-4"
          aria-live="polite"
          data-testid="graph-selection"
        >
          <p className="font-mono text-[0.62rem] tracking-[0.15em] text-[#8e633f] uppercase">
            Selected graph item
          </p>
          {selectedData === undefined ? (
            <p className="mt-3 text-xs leading-5 text-[#687068]">
              Select a file or import reference to inspect its details.
            </p>
          ) : selectedData.kind === "file" ? (
            <>
              <h3 className="mt-3 font-mono text-xs font-semibold break-all text-[#30372f]">
                {selectedData.path}
              </h3>
              <p className="mt-2 text-xs text-[#687068]">
                {selectedData.language} source file
              </p>
              {selectedDegree !== undefined && (
                <p className="mt-2 font-mono text-[0.65rem] text-[#596158]">
                  Full report degree · In {selectedDegree.inDegree} · Out{" "}
                  {selectedDegree.outDegree}
                </p>
              )}
              <a
                href="#project-anatomy"
                className="mt-3 inline-block text-xs text-[#39513f] underline underline-offset-4"
              >
                View project anatomy
              </a>
            </>
          ) : (
            <>
              <h3 className="mt-3 font-mono text-xs font-semibold break-all text-[#704b2c]">
                {selectedData.moduleSpecifier}
              </h3>
              <p className="mt-2 text-xs leading-5 text-[#687068]">
                {selectedData.resolution} {selectedData.relationship} at line{" "}
                {selectedData.line}
              </p>
              {selectedData.fromPath !== undefined && (
                <p className="mt-2 font-mono text-[0.65rem] break-all text-[#596158]">
                  Source · {selectedData.fromPath}:{selectedData.line}
                </p>
              )}
              {selectedData.reason !== undefined && (
                <p className="mt-2 text-xs leading-5 text-[#687068]">
                  {selectedData.reason}
                </p>
              )}
            </>
          )}
        </aside>
      </div>

      <div
        className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-[#d8d3c8] bg-[#fbfaf6] p-3 text-[0.68rem] text-[#687068]"
        data-testid="graph-render-summary"
      >
        <strong className="text-[#30372f]">Rendered subset</strong>
        <span>
          {mapped.nodes.filter((node) => node.data.kind === "file").length} of{" "}
          {graph.nodes.length} file nodes
        </span>
        <span>
          {mapped.nodes.filter((node) => node.data.kind === "reference").length}{" "}
          of{" "}
          {graph.edges.filter((edge) => edge.resolution !== "resolved").length}{" "}
          opaque references
        </span>
        <span>
          {mapped.edges.length} of {graph.edges.length} edges
        </span>
        {mapped.hiddenFileNodeCount > 0 && (
          <span>{mapped.hiddenFileNodeCount} files omitted</span>
        )}
        {mapped.hiddenEdgeCount > 0 && (
          <span>{mapped.hiddenEdgeCount} edges omitted</span>
        )}
      </div>
      <p className="mt-2 text-[0.68rem] leading-5 text-[#777a71]">
        Counts above the graph describe the full analysis report. This canvas is
        capped at {GRAPH_RENDER_LIMITS.fileNodes} files,{" "}
        {GRAPH_RENDER_LIMITS.referenceNodes} opaque references, and{" "}
        {GRAPH_RENDER_LIMITS.edges} edges; omitted items are not evidence that
        the corresponding relationships are absent. External and unresolved
        references are separate, dashed nodes—not analyzed repository files.
      </p>
    </div>
  );
}
