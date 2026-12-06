import { posix } from "node:path";

import { PROCESSING_LIMITS } from "./limits";
import {
  repositorySnapshotSchema,
  normalizedRepositoryPathSchema,
  type AnalysisDiagnostic,
  type GitMetadataAvailability,
  type NormalizedRepositoryPath,
  type RepositoryFile,
  type RepositoryScanSummary,
  type RepositorySnapshot,
} from "./schema";

export interface SnapshotEntryDescriptor {
  path: NormalizedRepositoryPath;
  kind: "file" | "directory";
}

export interface SnapshotSourceEntry extends SnapshotEntryDescriptor {
  sizeBytes: number;
  compressedSizeBytes: number;
  content?: RepositoryFile["content"];
}

export interface RepositoryRoot {
  rootName: string;
  stripPrefix: NormalizedRepositoryPath | undefined;
}

export interface SnapshotBuildOptions {
  archiveName: string;
  entries: readonly SnapshotSourceEntry[];
  scan: RepositoryScanSummary;
  diagnostics: readonly AnalysisDiagnostic[];
  maxDirectoryCount?: number;
}

export class SnapshotBuildError extends Error {
  constructor(
    readonly code: "DIRECTORY_COUNT_LIMIT" | "INVALID_SNAPSHOT",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SnapshotBuildError";
  }
}

function archiveLabel(archiveName: string): string {
  const basename = archiveName.split(/[\\/]/).at(-1) ?? "";
  const withoutExtension = basename.replace(/\.zip$/i, "");
  const safeName = withoutExtension
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 255);

  return safeName !== "" && safeName !== "." && safeName !== ".."
    ? safeName
    : "repository";
}

export function detectRepositoryRoot(
  entries: readonly SnapshotEntryDescriptor[],
  archiveName: string,
): RepositoryRoot {
  const topLevelComponents = new Set(
    entries.map((entry) => entry.path.split("/")[0] ?? ""),
  );

  if (topLevelComponents.size === 1) {
    const [onlyComponent] = topLevelComponents;
    const isRootDirectory =
      onlyComponent !== undefined &&
      onlyComponent !== ".git" &&
      (entries.some(
        (entry) => entry.path === onlyComponent && entry.kind === "directory",
      ) ||
        entries.some((entry) => entry.path.startsWith(`${onlyComponent}/`)));

    if (onlyComponent !== undefined && isRootDirectory) {
      return {
        rootName: onlyComponent,
        stripPrefix: normalizedRepositoryPathSchema.parse(onlyComponent),
      };
    }
  }

  return {
    rootName: archiveLabel(archiveName),
    stripPrefix: undefined,
  };
}

export function getRepositoryRelativePath(
  path: NormalizedRepositoryPath,
  root: RepositoryRoot,
): string {
  if (root.stripPrefix === undefined) {
    return path;
  }
  if (path === root.stripPrefix) {
    return "";
  }
  return path.slice(root.stripPrefix.length + 1);
}

export function isGitMetadataPath(
  repositoryPath: string,
  kind: SnapshotEntryDescriptor["kind"],
): boolean {
  return repositoryPath === ".git"
    ? kind === "directory"
    : repositoryPath.startsWith(".git/");
}

function languageForExtension(
  extension: string | undefined,
): "javascript" | "typescript" | undefined {
  if (
    extension === ".js" ||
    extension === ".jsx" ||
    extension === ".mjs" ||
    extension === ".cjs"
  ) {
    return "javascript";
  }
  if (
    extension === ".ts" ||
    extension === ".tsx" ||
    extension === ".mts" ||
    extension === ".cts"
  ) {
    return "typescript";
  }
  return undefined;
}

export function buildRepositorySnapshot(
  options: SnapshotBuildOptions,
): RepositorySnapshot {
  const root = detectRepositoryRoot(options.entries, options.archiveName);
  const filePaths = new Set<NormalizedRepositoryPath>();
  const directoryPaths = new Set<NormalizedRepositoryPath>();
  const files: RepositoryFile[] = [];
  const maxDirectoryCount =
    options.maxDirectoryCount ?? PROCESSING_LIMITS.maxDirectoryCount;
  let gitMetadataAvailability: GitMetadataAvailability = "absent";

  const addDirectory = (path: string) => {
    const normalizedPath = normalizedRepositoryPathSchema.parse(path);
    if (directoryPaths.has(normalizedPath)) {
      return;
    }
    directoryPaths.add(normalizedPath);
    if (directoryPaths.size > maxDirectoryCount) {
      throw new SnapshotBuildError(
        "DIRECTORY_COUNT_LIMIT",
        "Repository contains too many directories",
      );
    }
  };

  for (const entry of options.entries) {
    const repositoryPath = getRepositoryRelativePath(entry.path, root);
    if (isGitMetadataPath(repositoryPath, entry.kind)) {
      gitMetadataAvailability = "available";
      continue;
    }
    if (repositoryPath === "") {
      continue;
    }

    if (entry.kind === "directory") {
      addDirectory(repositoryPath);
      continue;
    }

    if (entry.content === undefined) {
      throw new SnapshotBuildError(
        "INVALID_SNAPSHOT",
        `Missing classified content for ${repositoryPath}`,
      );
    }

    const normalizedPath = normalizedRepositoryPathSchema.parse(repositoryPath);
    filePaths.add(normalizedPath);
    const extensionCandidate = posix.extname(repositoryPath).toLowerCase();
    const extension = /^\.[a-z0-9][a-z0-9._+-]{0,30}$/.test(extensionCandidate)
      ? extensionCandidate
      : undefined;
    const language = languageForExtension(extension);

    files.push({
      path: normalizedPath,
      metadata: {
        sizeBytes: entry.sizeBytes,
        compressedSizeBytes: entry.compressedSizeBytes,
        ...(extension === undefined ? {} : { extension }),
        ...(language === undefined ? {} : { language }),
      },
      content: entry.content,
    });

    let parent = posix.dirname(repositoryPath);
    while (parent !== ".") {
      addDirectory(parent);
      parent = posix.dirname(parent);
    }
  }

  for (const filePath of filePaths) {
    if (directoryPaths.has(filePath)) {
      throw new SnapshotBuildError(
        "INVALID_SNAPSHOT",
        `File conflicts with a directory path: ${filePath}`,
      );
    }
  }

  const diagnostics = options.diagnostics.map((diagnostic) => {
    if (diagnostic.path === undefined) {
      return diagnostic;
    }
    const repositoryPath = getRepositoryRelativePath(diagnostic.path, root);
    if (repositoryPath === "") {
      const withoutPath = { ...diagnostic };
      delete withoutPath.path;
      return withoutPath;
    }
    return {
      ...diagnostic,
      path: normalizedRepositoryPathSchema.parse(repositoryPath),
    };
  });

  return repositorySnapshotSchema.parse({
    schemaVersion: 1,
    rootName: root.rootName,
    files,
    directories: [...directoryPaths].sort(),
    gitMetadata: { availability: gitMetadataAvailability },
    scan: options.scan,
    diagnostics,
  });
}
