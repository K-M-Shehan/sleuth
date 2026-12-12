import { posix } from "node:path";
import ts from "typescript";

import { calculateArchitecture } from "../dependency-graph";
import { fileEvidence, createFinding, moduleContribution } from "../evidence";
import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import type {
  AnalysisDiagnostic,
  Evidence,
  Finding,
  InvestigationReport,
  NormalizedRepositoryPath,
} from "../schema";
import { compareStableText, excerpt, stableToken } from "../stable-id";

type GraphData = InvestigationReport["dependencyGraph"];
type ArchitectureData = InvestigationReport["architecture"];

export interface ImportsData {
  dependencyGraph: GraphData;
  architecture: ArchitectureData;
}

interface ImportOccurrence {
  sourcePath: NormalizedRepositoryPath;
  specifier: string;
  relationship: GraphData["edges"][number]["relationship"];
  line: number;
  excerpt: string;
}

const sourceExtensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
] as const;
const sourceExtensionSet = new Set<string>(sourceExtensions);
const MAX_IMPORT_EVIDENCE = 10_000;

function getExtension(path: string): string {
  const extension = posix.extname(path).toLowerCase();
  return extension;
}

function isSourcePath(path: string): boolean {
  return sourceExtensionSet.has(getExtension(path));
}

function scriptKind(path: string): ts.ScriptKind {
  const extension = getExtension(path);
  if (extension === ".tsx" || extension === ".jsx") {
    return ts.ScriptKind.TSX;
  }
  if (extension === ".js" || extension === ".mjs" || extension === ".cjs") {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function moduleString(
  expression: ts.Expression | undefined,
): string | undefined {
  if (
    expression !== undefined &&
    (ts.isStringLiteral(expression) ||
      ts.isNoSubstitutionTemplateLiteral(expression))
  ) {
    return expression.text;
  }
  return undefined;
}

function lineExcerpt(
  text: string,
  offset: number,
  line: number,
  cache: Map<number, string>,
): string {
  const cached = cache.get(line);
  if (cached !== undefined) {
    return cached;
  }
  const previousOffset = offset === 0 ? -1 : offset - 1;
  const previousLineBreak = Math.max(
    text.lastIndexOf("\n", previousOffset),
    text.lastIndexOf("\r", previousOffset),
  );
  const lineStart = previousLineBreak + 1;
  const nextLineBreaks = [
    text.indexOf("\n", offset),
    text.indexOf("\r", offset),
  ].filter((position) => position >= 0);
  const lineEnd =
    nextLineBreaks.length === 0 ? text.length : Math.min(...nextLineBreaks);
  const result = excerpt(text.slice(lineStart, lineEnd));
  cache.set(line, result);
  return result;
}

function collectImports(
  path: NormalizedRepositoryPath,
  text: string,
  sourceFile: ts.SourceFile,
  assertWithinDeadline: () => void,
  maximumOccurrences: number,
): {
  occurrences: ImportOccurrence[];
  truncated: boolean;
  hasNonliteralDynamicImport: boolean;
} {
  const occurrences: ImportOccurrence[] = [];
  const lineExcerptCache = new Map<number, string>();
  let truncated = false;
  let hasNonliteralDynamicImport = false;
  let visitedNodes = 0;
  const add = (
    specifier: string | undefined,
    relationship: ImportOccurrence["relationship"],
    node: ts.Node,
  ) => {
    if (specifier === undefined || specifier.length === 0) {
      return;
    }
    if (occurrences.length >= maximumOccurrences) {
      truncated = true;
      return;
    }
    const nodeStart = node.getStart(sourceFile);
    const line = sourceFile.getLineAndCharacterOfPosition(nodeStart).line + 1;
    occurrences.push({
      sourcePath: path,
      specifier,
      relationship,
      line,
      excerpt: lineExcerpt(text, nodeStart, line, lineExcerptCache),
    });
  };

  const visit = (node: ts.Node): void => {
    if (truncated) {
      return;
    }
    visitedNodes += 1;
    if (visitedNodes % 256 === 0) {
      assertWithinDeadline();
    }

    if (ts.isImportDeclaration(node)) {
      add(
        moduleString(node.moduleSpecifier),
        node.importClause?.isTypeOnly ? "type-import" : "static-import",
        node,
      );
    } else if (ts.isExportDeclaration(node)) {
      add(moduleString(node.moduleSpecifier), "re-export", node);
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = moduleString(node.arguments[0]);
        if (specifier === undefined) {
          hasNonliteralDynamicImport = true;
        } else {
          add(specifier, "dynamic-import", node);
        }
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require"
      ) {
        add(moduleString(node.arguments[0]), "require", node);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      add(moduleString(node.argument.literal), "type-import", node);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { occurrences, truncated, hasNonliteralDynamicImport };
}

function sourceCandidates(base: string): string[] {
  const extension = getExtension(base);
  if (extension !== "") {
    const substitutions: Record<string, readonly string[]> = {
      ".js": [".ts", ".tsx", ".mts", ".cts"],
      ".jsx": [".tsx", ".ts"],
      ".mjs": [".mts", ".ts"],
      ".cjs": [".cts", ".ts"],
    };
    const stem = base.slice(0, -extension.length);
    return [
      base,
      ...(substitutions[extension] ?? []).map((candidate) => stem + candidate),
    ];
  }
  return [
    base,
    ...sourceExtensions.map((candidate) => `${base}${candidate}`),
    ...sourceExtensions.map((candidate) => `${base}/index${candidate}`),
  ];
}

function resolveRelativeImport(
  sourcePath: NormalizedRepositoryPath,
  specifier: string,
  graphPaths: ReadonlySet<string>,
  allSourcePaths: ReadonlySet<string>,
  graphPathMap: ReadonlyMap<string, NormalizedRepositoryPath>,
): { path?: NormalizedRepositoryPath; reason?: string } {
  if (specifier.includes("?") || specifier.includes("#")) {
    return { reason: "Query and fragment suffixes are not resolved." };
  }
  const normalized = posix.normalize(
    posix.join(posix.dirname(sourcePath), specifier),
  );
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return { reason: "Relative import resolves outside the repository root." };
  }
  for (const candidate of sourceCandidates(normalized)) {
    if (graphPaths.has(candidate)) {
      const path = graphPathMap.get(candidate);
      if (path !== undefined) {
        return { path };
      }
    }
    if (allSourcePaths.has(candidate)) {
      return {
        reason:
          "Target exists but was omitted by import-analysis resource limits.",
      };
    }
  }
  return {
    reason: "No matching JavaScript or TypeScript source file was found.",
  };
}

function edgeIdentity(edge: {
  fromPath: string;
  toPath?: string;
  specifier: string;
  relationship: string;
  resolution: string;
}): string {
  return [
    edge.fromPath,
    edge.toPath ?? "",
    edge.specifier,
    edge.relationship,
    edge.resolution,
  ].join("\0");
}

function diagnosticsForSnapshot(
  diagnostics: AnalysisDiagnostic[],
  truncated: boolean,
): void {
  if (truncated) {
    diagnostics.push(
      moduleDiagnostic(
        "imports",
        "import-analysis-limit",
        "Import analysis reached a configured file, byte, or edge limit; graph results are partial.",
      ),
    );
  }
}

export const importsModule: AnalysisModule<ImportsData> = {
  id: "imports",
  emptyData: {
    dependencyGraph: { nodes: [], edges: [] },
    architecture: {
      moduleCount: 0,
      resolvedInternalEdgeCount: 0,
      unresolvedEdgeCount: 0,
      degrees: [],
      highlyConnectedModules: [],
      potentialHotspots: [],
      circularDependencies: [],
    },
  },
  run(context) {
    const diagnostics: AnalysisDiagnostic[] = [];
    const sourceFiles = context.snapshot.files
      .filter((file) => isSourcePath(file.path))
      .sort((left, right) => compareStableText(left.path, right.path));
    const allSourcePaths = new Set(sourceFiles.map((file) => file.path));
    const selectedFiles = sourceFiles.slice(
      0,
      PROCESSING_LIMITS.maxImportFiles,
    );
    let truncated =
      sourceFiles.length > selectedFiles.length ||
      context.snapshot.scan.truncated;
    let sourceBytes = 0;
    let hasNonliteralDynamicImports = false;
    const nodes: GraphData["nodes"] = selectedFiles.map((file) => ({
      path: file.path,
      language:
        file.metadata.language ??
        ([".js", ".jsx", ".mjs", ".cjs"].includes(getExtension(file.path))
          ? "javascript"
          : "typescript"),
    }));
    const graphPaths = new Set(nodes.map((node) => node.path));
    const graphPathMap = new Map(nodes.map((node) => [node.path, node.path]));
    const occurrences: ImportOccurrence[] = [];

    for (const file of selectedFiles) {
      context.assertWithinDeadline();
      if (file.content.kind !== "text") {
        diagnostics.push(
          moduleDiagnostic(
            "imports",
            "source-content-unavailable",
            "A JavaScript or TypeScript source file could not be parsed because its text content is unavailable.",
            file.path,
          ),
        );
        continue;
      }
      if (file.content.truncated) {
        truncated = true;
        diagnostics.push(
          moduleDiagnostic(
            "imports",
            "source-content-truncated",
            "Only part of this source file was available, so import extraction may be incomplete.",
            file.path,
          ),
        );
      }
      const fileBytes = Buffer.byteLength(file.content.text, "utf8");
      if (sourceBytes + fileBytes > PROCESSING_LIMITS.maxImportSourceBytes) {
        truncated = true;
        diagnostics.push(
          moduleDiagnostic(
            "imports",
            "import-source-byte-limit",
            `Import parsing stopped after ${PROCESSING_LIMITS.maxImportSourceBytes} source bytes.`,
            file.path,
          ),
        );
        continue;
      }
      sourceBytes += fileBytes;

      const parsed = ts.createSourceFile(
        file.path,
        file.content.text,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(file.path),
      );
      const syntaxDiagnostics =
        ts.transpileModule(file.content.text, {
          fileName: file.path,
          reportDiagnostics: true,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.Latest,
            jsx: ts.JsxEmit.Preserve,
          },
        }).diagnostics ?? [];
      if (
        syntaxDiagnostics.some(
          (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
        )
      ) {
        truncated = true;
        diagnostics.push(
          moduleDiagnostic(
            "imports",
            "source-parse-error",
            "A source file contains syntax errors; import extraction may be incomplete.",
            file.path,
          ),
        );
      }
      const collected = collectImports(
        file.path,
        file.content.text,
        parsed,
        context.assertWithinDeadline,
        MAX_IMPORT_EVIDENCE - occurrences.length,
      );
      occurrences.push(...collected.occurrences);
      hasNonliteralDynamicImports ||= collected.hasNonliteralDynamicImport;
      if (collected.truncated) {
        truncated = true;
        diagnostics.push(
          moduleDiagnostic(
            "imports",
            "import-occurrence-limit",
            "Import occurrences were capped to protect graph processing resources.",
            file.path,
          ),
        );
        break;
      }
    }

    const evidence: Evidence[] = [];
    const edges: GraphData["edges"] = [];
    const seenEdges = new Set<string>();
    let edgeLimitReached = false;
    for (const occurrence of occurrences) {
      context.assertWithinDeadline();
      if (
        edges.length >=
        Math.min(PROCESSING_LIMITS.maxGraphEdges, MAX_IMPORT_EVIDENCE)
      ) {
        edgeLimitReached = true;
        truncated = true;
        break;
      }

      const isRelative =
        occurrence.specifier.startsWith("./") ||
        occurrence.specifier.startsWith("../");
      const isAbsolute = occurrence.specifier.startsWith("/");
      const resolution: GraphData["edges"][number]["resolution"] = isRelative
        ? "unresolved"
        : "external";
      const resolved = isRelative
        ? resolveRelativeImport(
            occurrence.sourcePath,
            occurrence.specifier,
            graphPaths,
            allSourcePaths,
            graphPathMap,
          )
        : undefined;
      const toPath = resolved?.path;
      const actualResolution = toPath === undefined ? resolution : "resolved";
      const reason =
        resolved?.reason ??
        (isAbsolute
          ? "Absolute or bundler-specific import paths are not resolved."
          : resolution === "external"
            ? "Non-relative module specifiers are recorded as external or opaque and are not resolved to repository files."
            : undefined);
      const key = edgeIdentity({
        fromPath: occurrence.sourcePath,
        ...(toPath === undefined ? {} : { toPath }),
        specifier: occurrence.specifier,
        relationship: occurrence.relationship,
        resolution: actualResolution,
      });
      if (seenEdges.has(key)) {
        continue;
      }
      seenEdges.add(key);

      const itemEvidence = fileEvidence(
        "imports",
        occurrence.sourcePath,
        `import:${key}`,
        occurrence.line,
        occurrence.excerpt,
      );
      evidence.push(itemEvidence);
      edges.push({
        id: `edge:${itemEvidence.id.slice("evidence:imports:".length)}`,
        fromPath: occurrence.sourcePath,
        ...(toPath === undefined ? {} : { toPath }),
        moduleSpecifier: occurrence.specifier,
        relationship: occurrence.relationship,
        resolution: actualResolution,
        line: occurrence.line,
        evidenceId: itemEvidence.id,
        ...(reason === undefined ? {} : { reason }),
      });
    }
    if (edgeLimitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "imports",
          "import-edge-limit",
          "Import edges were capped to keep graph and evidence output within configured limits.",
        ),
      );
    }
    if (hasNonliteralDynamicImports) {
      diagnostics.push(
        moduleDiagnostic(
          "imports",
          "nonliteral-dynamic-import",
          "Dynamic imports with nonliteral expressions cannot be statically resolved and are omitted from the dependency graph.",
        ),
      );
    }

    const dependencyGraph = { nodes, edges };
    const architecture = calculateArchitecture(nodes, edges);
    const findings: Finding[] = [];
    const unresolvedByFile = new Map<string, GraphData["edges"]>();
    const incomingEdges = new Map<string, GraphData["edges"]>();
    const outgoingEdges = new Map<string, GraphData["edges"]>();
    for (const edge of edges) {
      if (edge.resolution !== "unresolved") {
        if (edge.resolution === "resolved" && edge.toPath !== undefined) {
          const incoming = incomingEdges.get(edge.toPath) ?? [];
          incoming.push(edge);
          incomingEdges.set(edge.toPath, incoming);
          const outgoing = outgoingEdges.get(edge.fromPath) ?? [];
          outgoing.push(edge);
          outgoingEdges.set(edge.fromPath, outgoing);
        }
      } else {
        const sourceEdges = unresolvedByFile.get(edge.fromPath) ?? [];
        sourceEdges.push(edge);
        unresolvedByFile.set(edge.fromPath, sourceEdges);
      }
    }

    for (const [path, unresolvedEdges] of unresolvedByFile) {
      if (findings.length >= 5_000) break;
      const ids = unresolvedEdges.slice(0, 100).map((edge) => edge.evidenceId);
      findings.push(
        createFinding("imports", {
          identity: `unresolved:${path}:${stableToken(...unresolvedEdges.map((edge) => edge.moduleSpecifier).sort())}`,
          kind: "fact",
          category: "unresolved-internal-import",
          title: `Unresolved relative imports in ${path}`,
          summary: `${unresolvedEdges.length} relative import reference(s) in ${path} did not resolve to an analyzed JavaScript or TypeScript file.`,
          severity: "low",
          evidenceIds: ids,
        }),
      );
    }

    for (const cycle of architecture.circularDependencies) {
      if (findings.length >= 5_000) break;
      const members = new Set(cycle);
      const ids = [
        ...new Set(
          cycle.flatMap((path) =>
            (outgoingEdges.get(path) ?? [])
              .filter(
                (edge) => edge.toPath !== undefined && members.has(edge.toPath),
              )
              .map((edge) => edge.evidenceId),
          ),
        ),
      ].slice(0, 100);
      if (ids.length === 0) continue;
      findings.push(
        createFinding("imports", {
          identity: `cycle:${cycle.join(":")}`,
          kind: "hypothesis",
          category: "circular-dependency",
          title: "Circular dependency candidate",
          summary: `The static import graph contains a cycle spanning ${cycle.length} files. This is a graph observation and may not be problematic by itself.`,
          severity: "low",
          confidence: 0.8,
          evidenceIds: ids,
        }),
      );
    }

    for (const hotspot of architecture.potentialHotspots) {
      if (findings.length >= 5_000) break;
      const ids = (incomingEdges.get(hotspot.path) ?? [])
        .map((edge) => edge.evidenceId)
        .slice(0, 100);
      if (ids.length === 0) continue;
      findings.push(
        createFinding("imports", {
          identity: `hotspot:${hotspot.path}`,
          kind: "hypothesis",
          category: "dependency-hotspot",
          title: `Heavily referenced module: ${hotspot.path}`,
          summary: hotspot.interpretation,
          severity: "low",
          confidence: 0.5,
          evidenceIds: ids,
        }),
      );
    }

    diagnosticsForSnapshot(diagnostics, truncated);
    const cappedDiagnostics = diagnostics.slice(0, 1_000);
    return {
      contribution: moduleContribution(
        "imports",
        findings,
        evidence,
        cappedDiagnostics,
        cappedDiagnostics.length === 0 ? "complete" : "partial",
      ),
      data: { dependencyGraph, architecture },
    };
  },
};
