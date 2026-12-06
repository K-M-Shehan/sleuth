import type { InvestigationReport, NormalizedRepositoryPath } from "./schema";
import { compareStableText } from "./stable-id";

type GraphNode = InvestigationReport["dependencyGraph"]["nodes"][number];
type GraphEdge = InvestigationReport["dependencyGraph"]["edges"][number];
type Architecture = InvestigationReport["architecture"];

export function calculateArchitecture(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): Architecture {
  const nodePaths = new Set(nodes.map((node) => node.path));
  const outgoing = new Map<
    NormalizedRepositoryPath,
    NormalizedRepositoryPath[]
  >();
  const incoming = new Map<
    NormalizedRepositoryPath,
    NormalizedRepositoryPath[]
  >();
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();

  for (const node of nodes) {
    outgoing.set(node.path, []);
    incoming.set(node.path, []);
    inDegree.set(node.path, 0);
    outDegree.set(node.path, 0);
  }

  for (const edge of edges) {
    if (
      edge.resolution !== "resolved" ||
      edge.toPath === undefined ||
      !nodePaths.has(edge.fromPath) ||
      !nodePaths.has(edge.toPath)
    ) {
      continue;
    }
    outgoing.get(edge.fromPath)?.push(edge.toPath);
    incoming.get(edge.toPath)?.push(edge.fromPath);
    outDegree.set(edge.fromPath, (outDegree.get(edge.fromPath) ?? 0) + 1);
    inDegree.set(edge.toPath, (inDegree.get(edge.toPath) ?? 0) + 1);
  }

  const degrees = nodes.map((node) => ({
    path: node.path,
    inDegree: inDegree.get(node.path) ?? 0,
    outDegree: outDegree.get(node.path) ?? 0,
  }));
  const highestDegree = [...degrees]
    .filter((degree) => degree.inDegree + degree.outDegree > 0)
    .sort(
      (left, right) =>
        right.inDegree + right.outDegree - left.inDegree - left.outDegree ||
        compareStableText(left.path, right.path),
    )
    .slice(0, 10);
  const potentialHotspots = [...degrees]
    .filter((degree) => degree.inDegree >= 3)
    .sort(
      (left, right) =>
        right.inDegree - left.inDegree ||
        compareStableText(left.path, right.path),
    )
    .slice(0, 50)
    .map((degree) => ({
      path: degree.path,
      inDegree: degree.inDegree,
      observation: `${degree.inDegree} resolved internal edges point to this module.`,
      interpretation:
        "High in-degree means many in-repository modules depend on this file; it may merit review but does not by itself indicate poor architecture.",
    }));

  const visited = new Set<NormalizedRepositoryPath>();
  const finishOrder: NormalizedRepositoryPath[] = [];
  for (const node of nodes) {
    if (visited.has(node.path)) {
      continue;
    }
    visited.add(node.path);
    const stack: { path: NormalizedRepositoryPath; nextNeighbor: number }[] = [
      { path: node.path, nextNeighbor: 0 },
    ];
    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      if (current === undefined) {
        continue;
      }
      const neighbors = outgoing.get(current.path) ?? [];
      const next = neighbors[current.nextNeighbor];
      if (next === undefined) {
        stack.pop();
        finishOrder.push(current.path);
        continue;
      }
      current.nextNeighbor += 1;
      if (visited.has(next)) {
        continue;
      }
      visited.add(next);
      stack.push({ path: next, nextNeighbor: 0 });
    }
  }

  const assigned = new Set<NormalizedRepositoryPath>();
  const circularDependencies: NormalizedRepositoryPath[][] = [];
  for (const start of finishOrder.reverse()) {
    if (assigned.has(start)) {
      continue;
    }
    const component: NormalizedRepositoryPath[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        continue;
      }
      component.push(current);
      for (const source of incoming.get(current) ?? []) {
        if (!assigned.has(source)) {
          assigned.add(source);
          stack.push(source);
        }
      }
    }
    const onlyMember = component[0];
    const hasSelfLoop =
      component.length === 1 &&
      onlyMember !== undefined &&
      (outgoing.get(onlyMember) ?? []).includes(onlyMember);
    if (component.length > 1 || hasSelfLoop) {
      circularDependencies.push(
        component.sort((left, right) => compareStableText(left, right)),
      );
    }
  }

  circularDependencies.sort((left, right) =>
    compareStableText(left[0] ?? "", right[0] ?? ""),
  );

  return {
    moduleCount: nodes.length,
    resolvedInternalEdgeCount: edges.filter(
      (edge) =>
        edge.resolution === "resolved" &&
        edge.toPath !== undefined &&
        nodePaths.has(edge.fromPath) &&
        nodePaths.has(edge.toPath),
    ).length,
    unresolvedEdgeCount: edges.filter(
      (edge) => edge.resolution === "unresolved",
    ).length,
    degrees,
    highlyConnectedModules: highestDegree.map((degree) => degree.path),
    potentialHotspots,
    circularDependencies,
  };
}
