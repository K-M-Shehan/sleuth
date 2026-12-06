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
    findings: z.array(findingSchema).max(5000),
    evidence: z.array(evidenceSchema).max(10_000),
    diagnostics: z.array(analysisDiagnosticSchema).max(1000),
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

export const analysisResultSchema = z
  .object({
    schemaVersion: z.literal(1),
    analysisId: z.string().min(1).max(100),
    repository: z
      .object({
        archiveName: z.string().min(1).max(255),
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
          .max(PROCESSING_LIMITS.maxArchiveEntries),
        truncated: z.boolean(),
      })
      .strict(),
    modules: z.record(moduleIdSchema, moduleContributionSchema),
  })
  .strict()
  .superRefine((result, context) => {
    for (const moduleId of MODULE_IDS) {
      if (result.modules[moduleId]?.module !== moduleId) {
        context.addIssue({
          code: "custom",
          message: `Module result key "${moduleId}" must match its owner`,
          path: ["modules", moduleId, "module"],
        });
      }
    }
  });
export type AnalysisResult = z.infer<typeof analysisResultSchema>;
