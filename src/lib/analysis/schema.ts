import { z } from "zod";

import { PROCESSING_LIMITS } from "./limits";

export const MODULE_IDS = [
  "inventory",
  "languages",
  "frameworks",
  "dependencies",
  "todos",
  "imports",
  "git-history",
] as const;

export const moduleIdSchema = z.enum(MODULE_IDS);
export type ModuleId = z.infer<typeof moduleIdSchema>;

export const moduleStatusSchema = z.enum([
  "complete",
  "partial",
  "skipped",
  "failed",
]);
export type ModuleStatus = z.infer<typeof moduleStatusSchema>;

const pathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      path
        .split("/")
        .every(
          (segment) => segment !== "" && segment !== "." && segment !== "..",
        ),
    "Path must be normalized, relative, and use POSIX separators",
  )
  .brand<"NormalizedRepositoryPath">();

export const normalizedRepositoryPathSchema = pathSchema;
export type NormalizedRepositoryPath = z.infer<typeof pathSchema>;
export const repositoryLanguageSchema = z.enum(["javascript", "typescript"]);
export type RepositoryLanguage = z.infer<typeof repositoryLanguageSchema>;

const scanDiagnosticSchema = z
  .object({
    phase: z.enum(["archive", "snapshot", "analysis"]),
    code: z.string().min(1).max(100),
    severity: z.enum(["info", "warning", "error"]),
    message: z.string().min(1).max(1000),
    path: pathSchema.optional(),
    module: moduleIdSchema.optional(),
  })
  .strict();

export const analysisDiagnosticSchema = scanDiagnosticSchema;
export type AnalysisDiagnostic = z.infer<typeof analysisDiagnosticSchema>;
export type GitMetadataAvailability = z.infer<
  typeof gitMetadataSchema
>["availability"];

const repositoryTextContentSchema = z
  .object({
    kind: z.literal("text"),
    text: z.string().max(PROCESSING_LIMITS.maxFileContentCharacters),
    bytesRead: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxTextBytesPerFile),
    truncated: z.boolean(),
  })
  .strict();

const repositoryBinaryContentSchema = z
  .object({
    kind: z.literal("binary"),
    bytesInspected: z.number().int().min(0).max(PROCESSING_LIMITS.maxFileBytes),
    detection: z.enum(["nul-byte", "invalid-utf8", "known-signature"]),
  })
  .strict();

const repositoryUnavailableContentSchema = z
  .object({
    kind: z.literal("unavailable"),
    bytesRead: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxTextBytesPerFile),
    reason: z.enum([
      "file-size-limit",
      "text-budget-exceeded",
      "unsupported-encoding",
      "read-error",
    ]),
  })
  .strict();

export const repositoryFileSchema = z
  .object({
    path: pathSchema,
    metadata: z
      .object({
        sizeBytes: z
          .number()
          .int()
          .min(0)
          .max(PROCESSING_LIMITS.maxExpandedBytes),
        compressedSizeBytes: z
          .number()
          .int()
          .min(0)
          .max(PROCESSING_LIMITS.maxArchiveBytes),
        extension: z
          .string()
          .regex(/^\.[a-z0-9][a-z0-9._+-]{0,30}$/)
          .optional(),
        language: repositoryLanguageSchema.optional(),
      })
      .strict(),
    content: z.discriminatedUnion("kind", [
      repositoryTextContentSchema,
      repositoryBinaryContentSchema,
      repositoryUnavailableContentSchema,
    ]),
  })
  .strict();
export type RepositoryFile = z.infer<typeof repositoryFileSchema>;

const gitMetadataSchema = z
  .object({
    availability: z.enum(["available", "absent", "invalid", "not-inspected"]),
    reason: z.string().min(1).max(500).optional(),
  })
  .strict();
export type GitMetadata = z.infer<typeof gitMetadataSchema>;

const repositoryScanSummarySchema = z
  .object({
    entriesSeen: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
    totalExpandedBytes: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxExpandedBytes),
    textBytesRead: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxTotalTextBytes),
    truncated: z.boolean(),
  })
  .strict();
export type RepositoryScanSummary = z.infer<typeof repositoryScanSummarySchema>;

export const repositorySnapshotSchema = z
  .object({
    schemaVersion: z.literal(1),
    rootName: z
      .string()
      .min(1)
      .max(255)
      .refine(
        (name) =>
          name !== "." &&
          name !== ".." &&
          !name.includes("/") &&
          !name.includes("\\") &&
          !/[\u0000-\u001f]/.test(name),
        "Root name must be a single safe path component",
      ),
    files: z
      .array(repositoryFileSchema)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
    directories: z.array(pathSchema).max(PROCESSING_LIMITS.maxDirectoryCount),
    gitMetadata: gitMetadataSchema,
    scan: repositoryScanSummarySchema,
    diagnostics: z
      .array(analysisDiagnosticSchema)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const seenPaths = new Set<string>();

    snapshot.files.forEach((file, index) => {
      if (seenPaths.has(file.path)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate repository path: ${file.path}`,
          path: ["files", index, "path"],
        });
      }
      seenPaths.add(file.path);
    });

    snapshot.directories.forEach((path, index) => {
      if (seenPaths.has(path)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate repository path: ${path}`,
          path: ["directories", index],
        });
      }
      seenPaths.add(path);
    });

    if (
      snapshot.gitMetadata.availability === "invalid" &&
      snapshot.gitMetadata.reason === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid Git metadata must include a reason",
        path: ["gitMetadata", "reason"],
      });
    }
  });
export interface RepositorySnapshot {
  schemaVersion: 1;
  rootName: string;
  files: RepositoryFile[];
  directories: NormalizedRepositoryPath[];
  gitMetadata: GitMetadata;
  scan: RepositoryScanSummary;
  diagnostics: AnalysisDiagnostic[];
}

const evidenceIdPattern =
  /^evidence:(inventory|languages|frameworks|dependencies|todos|imports|git-history):[a-z0-9][a-z0-9._-]{0,127}$/;
const findingIdPattern =
  /^finding:(inventory|languages|frameworks|dependencies|todos|imports|git-history):[a-z0-9][a-z0-9._-]{0,127}$/;

const evidenceBaseSchema = z.object({
  id: z.string().regex(evidenceIdPattern),
});

export const evidenceSchema = z.discriminatedUnion("source", [
  evidenceBaseSchema
    .extend({
      source: z.literal("file"),
      path: pathSchema,
      lineStart: z.number().int().positive().optional(),
      lineEnd: z.number().int().positive().optional(),
      excerpt: z
        .string()
        .max(PROCESSING_LIMITS.maxEvidenceExcerptCharacters)
        .optional(),
    })
    .strict()
    .superRefine((evidence, context) => {
      if (
        (evidence.lineStart === undefined) !==
        (evidence.lineEnd === undefined)
      ) {
        context.addIssue({
          code: "custom",
          message:
            "File evidence must provide both lineStart and lineEnd, or neither",
        });
      }
      if (
        evidence.lineStart !== undefined &&
        evidence.lineEnd !== undefined &&
        evidence.lineEnd < evidence.lineStart
      ) {
        context.addIssue({
          code: "custom",
          message: "lineEnd must be greater than or equal to lineStart",
        });
      }
    }),
  evidenceBaseSchema
    .extend({
      source: z.literal("archive-metadata"),
      path: pathSchema.optional(),
      excerpt: z
        .string()
        .max(PROCESSING_LIMITS.maxEvidenceExcerptCharacters)
        .optional(),
    })
    .strict(),
  evidenceBaseSchema
    .extend({
      source: z.literal("git-commit"),
      commitSha: z.string().regex(/^[a-f0-9]{7,64}$/i),
      excerpt: z
        .string()
        .max(PROCESSING_LIMITS.maxEvidenceExcerptCharacters)
        .optional(),
    })
    .strict(),
]);
export type Evidence = z.infer<typeof evidenceSchema>;

const findingBaseSchema = z.object({
  id: z.string().regex(findingIdPattern),
  category: z.string().min(1).max(100),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(2000),
  severity: z.enum(["info", "low", "medium", "high"]).optional(),
  evidenceIds: z.array(z.string().regex(evidenceIdPattern)).min(1).max(100),
});

export const findingSchema = z.discriminatedUnion("kind", [
  findingBaseSchema.extend({ kind: z.literal("fact") }).strict(),
  findingBaseSchema
    .extend({
      kind: z.literal("hypothesis"),
      confidence: z.number().min(0).max(1),
    })
    .strict(),
]);
export type Finding = z.infer<typeof findingSchema>;

export const moduleContributionSchema = z
  .object({
    module: moduleIdSchema,
    status: moduleStatusSchema,
    findings: z
      .array(findingSchema)
      .max(PROCESSING_LIMITS.maxFindingsPerModule),
    evidence: z
      .array(evidenceSchema)
      .max(PROCESSING_LIMITS.maxEvidencePerModule),
    diagnostics: z
      .array(analysisDiagnosticSchema)
      .max(PROCESSING_LIMITS.maxDiagnosticsPerModule),
  })
  .strict()
  .superRefine((contribution, context) => {
    const evidenceIds = new Set<string>();
    const findingIds = new Set<string>();
    const evidencePrefix = `evidence:${contribution.module}:`;
    const findingPrefix = `finding:${contribution.module}:`;

    contribution.evidence.forEach((evidence, index) => {
      if (!evidence.id.startsWith(evidencePrefix)) {
        context.addIssue({
          code: "custom",
          message: `Evidence must be owned by module "${contribution.module}"`,
          path: ["evidence", index, "id"],
        });
      }
      if (evidenceIds.has(evidence.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate evidence ID: ${evidence.id}`,
          path: ["evidence", index, "id"],
        });
      }
      evidenceIds.add(evidence.id);
    });

    contribution.findings.forEach((finding, index) => {
      if (!finding.id.startsWith(findingPrefix)) {
        context.addIssue({
          code: "custom",
          message: `Finding must be owned by module "${contribution.module}"`,
          path: ["findings", index, "id"],
        });
      }
      if (findingIds.has(finding.id)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate finding ID: ${finding.id}`,
          path: ["findings", index, "id"],
        });
      }
      findingIds.add(finding.id);

      finding.evidenceIds.forEach((evidenceId, evidenceIndex) => {
        if (!evidenceIds.has(evidenceId)) {
          context.addIssue({
            code: "custom",
            message: `Finding references evidence not owned by its module: ${evidenceId}`,
            path: ["findings", index, "evidenceIds", evidenceIndex],
          });
        }
      });
    });

    contribution.diagnostics.forEach((diagnostic, index) => {
      if (
        diagnostic.module !== undefined &&
        diagnostic.module !== contribution.module
      ) {
        context.addIssue({
          code: "custom",
          message: "Module diagnostics must match the contribution owner",
          path: ["diagnostics", index, "module"],
        });
      }
    });

    if (
      contribution.status !== "complete" &&
      contribution.diagnostics.length === 0
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Partial, skipped, and failed modules must explain their status",
        path: ["diagnostics"],
      });
    }

    if (
      contribution.status === "failed" &&
      !contribution.diagnostics.some(
        (diagnostic) => diagnostic.severity === "error",
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Failed modules must include an error diagnostic",
        path: ["diagnostics"],
      });
    }
  });
export interface ModuleContribution {
  module: ModuleId;
  status: ModuleStatus;
  findings: Finding[];
  evidence: Evidence[];
  diagnostics: AnalysisDiagnostic[];
}
export type ModuleOutcome = ModuleContribution;

const languageProfileSchema = z
  .object({
    language: z.string().min(1).max(40),
    fileCount: z.number().int().min(0).max(PROCESSING_LIMITS.maxArchiveEntries),
    percentage: z.number().min(0).max(100),
    evidenceIds: z.array(z.string().regex(evidenceIdPattern)).max(100),
  })
  .strict();

const dependencyRecordSchema = z
  .object({
    name: z.string().min(1).max(200),
    version: z.string().max(200).optional(),
    evidenceIds: z.array(z.string().regex(evidenceIdPattern)).max(5),
  })
  .strict();

const manifestRecordSchema = z
  .object({
    path: pathSchema,
    ecosystem: z.enum(["javascript", "python", "java", "rust", "cpp"]),
    packageManager: z.string().min(1).max(40).optional(),
    dependencyCount: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxManifestDependencies),
    truncated: z.boolean(),
    dependencies: z
      .array(dependencyRecordSchema)
      .max(PROCESSING_LIMITS.maxManifestDependencies),
    evidenceIds: z.array(z.string().regex(evidenceIdPattern)).max(100),
  })
  .strict();

const frameworkRecordSchema = z
  .object({
    name: z.string().min(1).max(100),
    ecosystem: z.enum(["javascript", "python", "java", "rust", "cpp"]),
    confidence: z.number().min(0).max(1),
    rationale: z.string().min(1).max(500),
    evidenceIds: z.array(z.string().regex(evidenceIdPattern)).min(1).max(100),
  })
  .strict();

const configurationRecordSchema = z
  .object({
    path: pathSchema,
    kind: z.string().min(1).max(100),
    evidenceId: z.string().regex(evidenceIdPattern),
  })
  .strict();

const packageManagerRecordSchema = z
  .object({
    name: z.string().min(1).max(40),
    ecosystem: z.enum(["javascript", "python", "java", "rust", "cpp"]),
    evidenceIds: z.array(z.string().regex(evidenceIdPattern)).min(1).max(100),
  })
  .strict();

const analysisFingerprintSchema = z
  .object({
    fileCount: z.number().int().min(0).max(PROCESSING_LIMITS.maxArchiveEntries),
    directoryCount: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxDirectoryCount),
    sourceFileCount: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
    languages: z.array(languageProfileSchema).max(20),
    manifests: z
      .array(manifestRecordSchema)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
    packageManagers: z.array(packageManagerRecordSchema).max(20),
    frameworks: z.array(frameworkRecordSchema).max(100),
    configurations: z
      .array(configurationRecordSchema)
      .max(PROCESSING_LIMITS.maxArchiveEntries),
  })
  .strict();
export type AnalysisFingerprint = z.infer<typeof analysisFingerprintSchema>;

const dependencyGraphNodeSchema = z
  .object({
    path: pathSchema,
    language: repositoryLanguageSchema,
  })
  .strict();

const dependencyGraphEdgeSchema = z
  .object({
    id: z.string().min(1).max(200),
    fromPath: pathSchema,
    toPath: pathSchema.optional(),
    moduleSpecifier: z.string().min(1).max(500),
    relationship: z.enum([
      "static-import",
      "type-import",
      "re-export",
      "dynamic-import",
      "require",
    ]),
    resolution: z.enum(["resolved", "external", "unresolved"]),
    line: z.number().int().positive(),
    evidenceId: z.string().regex(evidenceIdPattern),
    reason: z.string().min(1).max(300).optional(),
  })
  .strict()
  .superRefine((edge, context) => {
    if ((edge.resolution === "resolved") !== (edge.toPath !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "Only resolved internal edges may have a target path",
        path: ["toPath"],
      });
    }
  });

const architectureDegreeSchema = z
  .object({
    path: pathSchema,
    inDegree: z.number().int().min(0),
    outDegree: z.number().int().min(0),
  })
  .strict();

const architectureHotspotSchema = z
  .object({
    path: pathSchema,
    inDegree: z.number().int().min(0),
    observation: z.string().min(1).max(300),
    interpretation: z.string().min(1).max(500),
  })
  .strict();

const architectureMetricsSchema = z
  .object({
    moduleCount: z.number().int().min(0).max(PROCESSING_LIMITS.maxImportFiles),
    resolvedInternalEdgeCount: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxGraphEdges),
    unresolvedEdgeCount: z
      .number()
      .int()
      .min(0)
      .max(PROCESSING_LIMITS.maxGraphEdges),
    degrees: z
      .array(architectureDegreeSchema)
      .max(PROCESSING_LIMITS.maxImportFiles),
    highlyConnectedModules: z
      .array(pathSchema)
      .max(PROCESSING_LIMITS.maxImportFiles),
    potentialHotspots: z
      .array(architectureHotspotSchema)
      .max(PROCESSING_LIMITS.maxImportFiles),
    circularDependencies: z
      .array(z.array(pathSchema).min(1).max(PROCESSING_LIMITS.maxImportFiles))
      .max(PROCESSING_LIMITS.maxImportFiles),
  })
  .strict();

const investigationReportSchema = z
  .object({
    projectSummary: z.string().min(1).max(2000),
    fingerprint: analysisFingerprintSchema,
    importantFindingIds: z.array(z.string().regex(findingIdPattern)).max(100),
    unfinishedWorkFindingIds: z
      .array(z.string().regex(findingIdPattern))
      .max(PROCESSING_LIMITS.maxTodoFindings),
    dependencyGraph: z
      .object({
        nodes: z
          .array(dependencyGraphNodeSchema)
          .max(PROCESSING_LIMITS.maxImportFiles),
        edges: z
          .array(dependencyGraphEdgeSchema)
          .max(PROCESSING_LIMITS.maxGraphEdges),
      })
      .strict(),
    architecture: architectureMetricsSchema,
    limitations: z.array(z.string().min(1).max(500)).max(50),
  })
  .strict();
export type InvestigationReport = z.infer<typeof investigationReportSchema>;

export const analysisResultSchema = z
  .object({
    schemaVersion: z.literal(1),
    analysisId: z.string().min(1).max(100),
    repository: z
      .object({
        archiveName: z.string().min(1).max(255),
        rootName: z.string().min(1).max(255),
        analyzedAt: z.iso.datetime(),
        fileCount: z
          .number()
          .int()
          .min(0)
          .max(PROCESSING_LIMITS.maxArchiveEntries),
        directoryCount: z
          .number()
          .int()
          .min(0)
          .max(PROCESSING_LIMITS.maxDirectoryCount),
        truncated: z.boolean(),
      })
      .strict(),
    modules: z.record(moduleIdSchema, moduleContributionSchema),
    diagnostics: z.array(analysisDiagnosticSchema).max(10_000),
    report: investigationReportSchema,
  })
  .strict()
  .superRefine((result, context) => {
    const findingIds = new Set<string>();
    const evidenceIdsByModule = new Map<ModuleId, Set<string>>();
    for (const moduleId of MODULE_IDS) {
      if (result.modules[moduleId]?.module !== moduleId) {
        context.addIssue({
          code: "custom",
          message: `Module result key "${moduleId}" must match its owner`,
          path: ["modules", moduleId, "module"],
        });
      }
      for (const finding of result.modules[moduleId]?.findings ?? []) {
        findingIds.add(finding.id);
      }
      const ownedEvidenceIds = new Set<string>();
      for (const evidence of result.modules[moduleId]?.evidence ?? []) {
        ownedEvidenceIds.add(evidence.id);
      }
      evidenceIdsByModule.set(moduleId, ownedEvidenceIds);
    }

    if (
      result.report.fingerprint.fileCount !== result.repository.fileCount ||
      result.report.fingerprint.directoryCount !==
        result.repository.directoryCount
    ) {
      context.addIssue({
        code: "custom",
        message: "Report inventory counts must match repository metadata",
        path: ["report", "fingerprint"],
      });
    }

    for (const findingId of [
      ...result.report.importantFindingIds,
      ...result.report.unfinishedWorkFindingIds,
    ]) {
      if (!findingIds.has(findingId)) {
        context.addIssue({
          code: "custom",
          message: `Report references missing finding: ${findingId}`,
          path: ["report"],
        });
      }
    }
    for (const findingId of result.report.unfinishedWorkFindingIds) {
      if (
        !result.modules.todos?.findings.some(
          (finding) => finding.id === findingId,
        )
      ) {
        context.addIssue({
          code: "custom",
          message: `Unfinished-work ID must belong to the TODO module: ${findingId}`,
          path: ["report", "unfinishedWorkFindingIds"],
        });
      }
    }

    const graphNodes = result.report.dependencyGraph.nodes;
    const graphEdges = result.report.dependencyGraph.edges;
    const graphNodePaths = new Set<string>();
    const degreeCounts = new Map<
      string,
      { inDegree: number; outDegree: number }
    >();
    for (const [index, node] of graphNodes.entries()) {
      if (graphNodePaths.has(node.path)) {
        context.addIssue({
          code: "custom",
          message: `Dependency graph contains a duplicate node: ${node.path}`,
          path: ["report", "dependencyGraph", "nodes", index, "path"],
        });
      }
      graphNodePaths.add(node.path);
      degreeCounts.set(node.path, { inDegree: 0, outDegree: 0 });
    }
    const importEvidenceById = new Map(
      (result.modules.imports?.evidence ?? []).map((evidence) => [
        evidence.id,
        evidence,
      ]),
    );
    const edgeIdentities = new Set<string>();
    let resolvedEdgeCount = 0;
    let unresolvedEdgeCount = 0;
    for (const [index, edge] of graphEdges.entries()) {
      const identity = JSON.stringify([
        edge.fromPath,
        edge.toPath ?? null,
        edge.moduleSpecifier,
        edge.relationship,
        edge.resolution,
      ]);
      if (edgeIdentities.has(identity)) {
        context.addIssue({
          code: "custom",
          message: "Dependency graph contains a duplicate edge",
          path: ["report", "dependencyGraph", "edges", index],
        });
      }
      edgeIdentities.add(identity);

      if (edge.resolution === "resolved") {
        resolvedEdgeCount += 1;
        const outgoing = degreeCounts.get(edge.fromPath);
        const incoming =
          edge.toPath === undefined ? undefined : degreeCounts.get(edge.toPath);
        if (outgoing !== undefined) outgoing.outDegree += 1;
        if (incoming !== undefined) incoming.inDegree += 1;
      } else if (edge.resolution === "unresolved") {
        unresolvedEdgeCount += 1;
      }
    }

    if (
      result.report.architecture.moduleCount !== graphNodes.length ||
      result.report.architecture.degrees.length !== graphNodes.length ||
      result.report.architecture.resolvedInternalEdgeCount !==
        resolvedEdgeCount ||
      result.report.architecture.unresolvedEdgeCount !== unresolvedEdgeCount
    ) {
      context.addIssue({
        code: "custom",
        message: "Architecture counts must match dependency graph data",
        path: ["report", "architecture"],
      });
    }

    for (const [index, node] of graphNodes.entries()) {
      const actual = result.report.architecture.degrees[index];
      const expected = degreeCounts.get(node.path);
      if (
        actual === undefined ||
        actual.path !== node.path ||
        actual.inDegree !== expected?.inDegree ||
        actual.outDegree !== expected?.outDegree
      ) {
        context.addIssue({
          code: "custom",
          message: "Architecture degrees must match dependency graph edges",
          path: ["report", "architecture", "degrees", index],
        });
      }
    }

    const comparePath = (left: string, right: string) =>
      left < right ? -1 : left > right ? 1 : 0;
    const expectedHighlyConnected = [...degreeCounts.entries()]
      .filter(([, degree]) => degree.inDegree + degree.outDegree > 0)
      .sort(
        ([leftPath, left], [rightPath, right]) =>
          right.inDegree + right.outDegree - left.inDegree - left.outDegree ||
          comparePath(leftPath, rightPath),
      )
      .slice(0, 10)
      .map(([path]) => path);
    if (
      JSON.stringify(result.report.architecture.highlyConnectedModules) !==
      JSON.stringify(expectedHighlyConnected)
    ) {
      context.addIssue({
        code: "custom",
        message: "Highly connected modules must match graph degree metrics",
        path: ["report", "architecture", "highlyConnectedModules"],
      });
    }

    const expectedHotspots = [...degreeCounts.entries()]
      .filter(([, degree]) => degree.inDegree >= 3)
      .sort(
        ([leftPath, left], [rightPath, right]) =>
          right.inDegree - left.inDegree || comparePath(leftPath, rightPath),
      )
      .slice(0, 50)
      .map(([path, degree]) => ({ path, inDegree: degree.inDegree }));
    const actualHotspots = result.report.architecture.potentialHotspots.map(
      ({ path, inDegree }) => ({ path, inDegree }),
    );
    if (JSON.stringify(actualHotspots) !== JSON.stringify(expectedHotspots)) {
      context.addIssue({
        code: "custom",
        message: "Potential hotspots must match graph in-degree metrics",
        path: ["report", "architecture", "potentialHotspots"],
      });
    }

    const cycleIdentities = new Set<string>();
    for (const [
      cycleIndex,
      cycle,
    ] of result.report.architecture.circularDependencies.entries()) {
      const uniqueCycle = [...new Set(cycle)];
      const identity = JSON.stringify([...uniqueCycle].sort(comparePath));
      if (
        uniqueCycle.length !== cycle.length ||
        uniqueCycle.some((path) => !graphNodePaths.has(path)) ||
        cycleIdentities.has(identity)
      ) {
        context.addIssue({
          code: "custom",
          message:
            "Circular dependency candidates must contain unique graph nodes and unique cycles",
          path: ["report", "architecture", "circularDependencies", cycleIndex],
        });
      }
      cycleIdentities.add(identity);
      if (
        cycle.length === 1 &&
        !graphEdges.some(
          (edge) =>
            edge.resolution === "resolved" &&
            edge.fromPath === cycle[0] &&
            edge.toPath === cycle[0],
        )
      ) {
        context.addIssue({
          code: "custom",
          message: "A single-node cycle must have a resolved self-import edge",
          path: ["report", "architecture", "circularDependencies", cycleIndex],
        });
      }
    }

    for (const [index, edge] of graphEdges.entries()) {
      if (!evidenceIdsByModule.get("imports")?.has(edge.evidenceId)) {
        context.addIssue({
          code: "custom",
          message: `Graph edge must reference import-module evidence: ${edge.evidenceId}`,
          path: ["report", "dependencyGraph", "edges", index, "evidenceId"],
        });
      } else {
        const evidence = importEvidenceById.get(edge.evidenceId);
        if (
          evidence?.source !== "file" ||
          evidence.path !== edge.fromPath ||
          evidence.lineStart !== edge.line ||
          evidence.lineEnd !== edge.line
        ) {
          context.addIssue({
            code: "custom",
            message:
              "Graph edge evidence must identify the edge source path and line",
            path: ["report", "dependencyGraph", "edges", index, "evidenceId"],
          });
        }
      }
      if (
        !graphNodePaths.has(edge.fromPath) ||
        (edge.toPath !== undefined && !graphNodePaths.has(edge.toPath))
      ) {
        context.addIssue({
          code: "custom",
          message: "Graph edge endpoints must exist in the dependency graph",
          path: ["report", "dependencyGraph", "edges", index],
        });
      }
    }

    const reportEvidenceGroups: [ModuleId, string[]][] = [
      [
        "languages",
        result.report.fingerprint.languages.flatMap(
          (language) => language.evidenceIds,
        ),
      ],
      [
        "dependencies",
        result.report.fingerprint.manifests.flatMap((manifest) => [
          ...manifest.evidenceIds,
          ...manifest.dependencies.flatMap(
            (dependency) => dependency.evidenceIds,
          ),
        ]),
      ],
      [
        "dependencies",
        result.report.fingerprint.packageManagers.flatMap(
          (manager) => manager.evidenceIds,
        ),
      ],
      [
        "frameworks",
        result.report.fingerprint.frameworks.flatMap(
          (framework) => framework.evidenceIds,
        ),
      ],
      [
        "inventory",
        result.report.fingerprint.configurations.map(
          (configuration) => configuration.evidenceId,
        ),
      ],
    ];
    for (const [moduleId, references] of reportEvidenceGroups) {
      for (const evidenceId of references) {
        if (evidenceIdsByModule.get(moduleId)?.has(evidenceId)) {
          continue;
        }
        context.addIssue({
          code: "custom",
          message: `Fingerprint reference is not owned by ${moduleId}: ${evidenceId}`,
          path: ["report", "fingerprint"],
        });
      }
    }
  });
export type AnalysisResult = z.infer<typeof analysisResultSchema>;
