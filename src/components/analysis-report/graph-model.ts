import type { Edge, Node } from "@xyflow/react";

import type { AnalysisResult } from "@/lib/analysis/types";

type DependencyGraph = AnalysisResult["report"]["dependencyGraph"];
type DependencyEdge = DependencyGraph["edges"][number];
type DependencyFileNode = DependencyGraph["nodes"][number];

export interface ReportGraphNodeData extends Record<string, unknown> {
  label: string;
  kind: "file" | "reference";
  path?: string;
  fromPath?: string;
  language?: DependencyFileNode["language"];
  moduleSpecifier?: string;
  resolution?: DependencyEdge["resolution"];
  relationship?: DependencyEdge["relationship"];
  line?: number;
  reason?: string;
}

export type ReportGraphNode = Node<ReportGraphNodeData, "reportNode">;
export type ReportGraphEdge = Edge<{
  resolution: DependencyEdge["resolution"];
  relationship: DependencyEdge["relationship"];
  moduleSpecifier: string;
  line: number;
}> &
  Record<string, unknown>;

export interface MappedDependencyGraph {
  nodes: ReportGraphNode[];
  edges: ReportGraphEdge[];
  hiddenFileNodeCount: number;
  hiddenEdgeCount: number;
}

export const GRAPH_RENDER_LIMITS = {
  fileNodes: 200,
  referenceNodes: 50,
  edges: 500,
} as const;

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function mapDependencyGraph(
  graph: DependencyGraph,
  limits: {
    fileNodes?: number;
    referenceNodes?: number;
    edges?: number;
  } = {},
): MappedDependencyGraph {
  const fileNodeLimit = limits.fileNodes ?? GRAPH_RENDER_LIMITS.fileNodes;
  const referenceNodeLimit =
    limits.referenceNodes ?? GRAPH_RENDER_LIMITS.referenceNodes;
  const edgeLimit = limits.edges ?? GRAPH_RENDER_LIMITS.edges;
  const files = [...graph.nodes]
    .sort((left, right) => compareText(left.path, right.path))
    .slice(0, fileNodeLimit);
  const filePaths = new Set(files.map((node) => node.path));
  const nodes: ReportGraphNode[] = files.map((node, index) => ({
    id: node.path,
    type: "reportNode",
    position: { x: (index % 4) * 250, y: Math.floor(index / 4) * 130 },
    data: {
      label: basename(node.path),
      kind: "file",
      path: node.path,
      language: node.language,
    },
  }));
  const edges: ReportGraphEdge[] = [];
  let referenceCount = 0;
  const sortedEdges = [...graph.edges].sort(
    (left, right) =>
      compareText(left.fromPath, right.fromPath) ||
      left.line - right.line ||
      compareText(left.id, right.id),
  );

  for (const edge of sortedEdges) {
    if (edges.length >= edgeLimit || !filePaths.has(edge.fromPath)) continue;
    if (edge.resolution === "resolved") {
      if (edge.toPath === undefined || !filePaths.has(edge.toPath)) continue;
      edges.push({
        id: edge.id,
        source: edge.fromPath,
        target: edge.toPath,
        sourceHandle: "output",
        targetHandle: "input",
        type: "smoothstep",
        label: edge.relationship,
        markerEnd: { type: "arrowclosed" },
        style: { stroke: "#526b57", strokeWidth: 1.5 },
        data: {
          resolution: edge.resolution,
          relationship: edge.relationship,
          moduleSpecifier: edge.moduleSpecifier,
          line: edge.line,
        },
      });
      continue;
    }

    if (referenceCount >= referenceNodeLimit) continue;
    const targetId = `reference:${edge.id}`;
    nodes.push({
      id: targetId,
      type: "reportNode",
      position: {
        x: 4 * 250 + 100,
        y: referenceCount * 100,
      },
      data: {
        label: edge.moduleSpecifier,
        kind: "reference",
        fromPath: edge.fromPath,
        moduleSpecifier: edge.moduleSpecifier,
        resolution: edge.resolution,
        relationship: edge.relationship,
        line: edge.line,
        ...(edge.reason === undefined ? {} : { reason: edge.reason }),
      },
    });
    referenceCount += 1;
    edges.push({
      id: edge.id,
      source: edge.fromPath,
      target: targetId,
      sourceHandle: "output",
      targetHandle: "input",
      type: "smoothstep",
      label: edge.resolution,
      markerEnd: { type: "arrowclosed" },
      style: {
        stroke: edge.resolution === "unresolved" ? "#a46a37" : "#7c8290",
        strokeWidth: 1.5,
        strokeDasharray: "5 4",
      },
      data: {
        resolution: edge.resolution,
        relationship: edge.relationship,
        moduleSpecifier: edge.moduleSpecifier,
        line: edge.line,
      },
    });
  }

  return {
    nodes,
    edges,
    hiddenFileNodeCount: graph.nodes.length - files.length,
    hiddenEdgeCount: graph.edges.length - edges.length,
  };
}
