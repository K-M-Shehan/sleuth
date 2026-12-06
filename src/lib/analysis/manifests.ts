import { posix } from "node:path";

import { PROCESSING_LIMITS } from "./limits";
import type {
  AnalysisDiagnostic,
  NormalizedRepositoryPath,
  RepositorySnapshot,
} from "./schema";
import {
  moduleDiagnostic,
  type DependencyEcosystem,
  type ManifestIndex,
  type PackageManagerEvidence,
  type ParsedDependency,
  type ParsedManifest,
} from "./module-contract";
import { compareStableText } from "./stable-id";

interface ManifestParseResult {
  manifest: ParsedManifest;
  diagnostics: AnalysisDiagnostic[];
}

function* sourceLines(
  text: string,
): Generator<{ line: string; lineNumber: number }> {
  let start = 0;
  let lineNumber = 1;
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    yield {
      line: text.slice(start, end).replace(/\r$/, ""),
      lineNumber,
    };
    if (newline < 0) return;
    start = newline + 1;
    lineNumber += 1;
  }
}

function packageManagerName(value: string): string | undefined {
  const name = value.split("@", 1)[0]?.toLowerCase();
  return name && /^[a-z][a-z0-9-]{0,39}$/.test(name) ? name : undefined;
}

function uniqueDependencies(
  dependencies: ParsedDependency[],
): ParsedDependency[] {
  const seen = new Set<string>();
  return dependencies.filter((dependency) => {
    const key = dependency.name.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function parsePackageJson(
  path: NormalizedRepositoryPath,
  text: string,
  maximum: number,
  assertWithinDeadline: () => void,
): ManifestParseResult {
  const diagnostics: AnalysisDiagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      manifest: {
        path,
        ecosystem: "javascript",
        dependencies: [],
        truncated: false,
      },
      diagnostics: [
        moduleDiagnostic(
          "dependencies",
          "malformed-manifest",
          "warning",
          "package.json is not valid JSON; dependency details were skipped.",
          path,
        ),
      ],
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      manifest: {
        path,
        ecosystem: "javascript",
        dependencies: [],
        truncated: false,
      },
      diagnostics: [
        moduleDiagnostic(
          "dependencies",
          "malformed-manifest",
          "package.json must contain a JSON object.",
          path,
        ),
      ],
    };
  }

  const record = parsed as Record<string, unknown>;
  const dependencies: ParsedDependency[] = [];
  let omitted = false;
  let inspected = 0;
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const sectionValue = record[section];
    if (
      typeof sectionValue !== "object" ||
      sectionValue === null ||
      Array.isArray(sectionValue)
    ) {
      continue;
    }
    for (const [name, version] of Object.entries(sectionValue)) {
      inspected += 1;
      if (inspected % 256 === 0) assertWithinDeadline();
      if (!/^[\w@./+-]{1,200}$/.test(name)) {
        continue;
      }
      if (dependencies.length >= maximum) {
        omitted = true;
        break;
      }
      dependencies.push({
        name,
        ...(typeof version === "string" ? { version } : {}),
      });
    }
  }

  const declaredManager =
    typeof record["packageManager"] === "string"
      ? packageManagerName(record["packageManager"])
      : undefined;
  if (
    record["dependencies"] !== undefined &&
    (typeof record["dependencies"] !== "object" ||
      record["dependencies"] === null ||
      Array.isArray(record["dependencies"]))
  ) {
    diagnostics.push(
      moduleDiagnostic(
        "dependencies",
        "malformed-manifest-section",
        "The dependencies field in package.json is not an object and was ignored.",
        path,
      ),
    );
  }
  if (omitted) {
    diagnostics.push(
      moduleDiagnostic(
        "dependencies",
        "dependency-limit",
        `Dependency details were capped at ${maximum} entries.`,
        path,
      ),
    );
  }

  return {
    manifest: {
      path,
      ecosystem: "javascript",
      ...(declaredManager === undefined
        ? {}
        : { packageManager: declaredManager }),
      dependencies: uniqueDependencies(dependencies),
      truncated: omitted,
    },
    diagnostics,
  };
}

function parseRequirementLine(
  line: string,
  lineNumber: number,
): ParsedDependency | undefined {
  const trimmed = line.trim();
  if (
    trimmed === "" ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("-") ||
    trimmed.startsWith(";")
  ) {
    return undefined;
  }
  const match = trimmed.match(
    /^([A-Za-z0-9][A-Za-z0-9_.-]{0,199})(?:\[[^\]]+\])?\s*(?:(?:===|==|~=|!=|<=|>=|<|>)\s*([^;,\s]+))?/,
  );
  if (match?.[1] === undefined) {
    return undefined;
  }
  return {
    name: match[1],
    ...(match[2] === undefined ? {} : { version: match[2] }),
    line: lineNumber,
  };
}

function parseRequirements(
  path: NormalizedRepositoryPath,
  text: string,
  maximum: number,
  assertWithinDeadline: () => void,
): ManifestParseResult {
  const dependencies: ParsedDependency[] = [];
  let truncated = false;
  let malformedLines = 0;
  let inspected = 0;
  for (const { line, lineNumber } of sourceLines(text)) {
    inspected += 1;
    if (inspected % 256 === 0) assertWithinDeadline();
    const dependency = parseRequirementLine(line, lineNumber);
    if (dependency === undefined) {
      const trimmed = line.trim();
      if (
        trimmed !== "" &&
        !trimmed.startsWith("#") &&
        !trimmed.startsWith("-") &&
        !trimmed.startsWith(";") &&
        !/^https?:\/\//i.test(trimmed)
      ) {
        malformedLines += 1;
      }
      continue;
    }
    if (dependencies.length >= maximum) {
      truncated = true;
      break;
    }
    dependencies.push(dependency);
  }
  return {
    manifest: {
      path,
      ecosystem: "python",
      packageManager: "pip",
      dependencies: uniqueDependencies(dependencies),
      truncated,
    },
    diagnostics: [
      ...(truncated
        ? [
            moduleDiagnostic(
              "dependencies",
              "dependency-limit",
              `Dependency details were capped at ${maximum} entries.`,
              path,
            ),
          ]
        : []),
      ...(malformedLines > 0
        ? [
            moduleDiagnostic(
              "dependencies",
              "malformed-manifest-entry",
              `${malformedLines} requirement line(s) used unsupported or malformed syntax and were ignored.`,
              path,
            ),
          ]
        : []),
    ],
  };
}

function parseTomlLikeManifest(
  path: NormalizedRepositoryPath,
  text: string,
  ecosystem: "python" | "rust",
  maximum: number,
  assertWithinDeadline: () => void,
): ManifestParseResult {
  const dependencies: ParsedDependency[] = [];
  let section = "";
  let inProjectDependencies = false;
  let projectArrayClosed = false;
  let truncated = false;

  let inspected = 0;
  for (const { line, lineNumber } of sourceLines(text)) {
    inspected += 1;
    if (inspected % 256 === 0) assertWithinDeadline();
    const trimmed = line.trim();
    const header = trimmed.match(/^\[([^\]]+)\]$/);
    if (header?.[1] !== undefined) {
      section = header[1].toLowerCase();
      inProjectDependencies = false;
      projectArrayClosed = false;
      continue;
    }

    if (
      ecosystem === "python" &&
      section === "project" &&
      /^\s*dependencies\s*=\s*\[/.test(line)
    ) {
      inProjectDependencies = true;
      projectArrayClosed = trimmed.includes("]");
    } else if (inProjectDependencies && trimmed.includes("]")) {
      projectArrayClosed = true;
    }

    const lineDependencies: ParsedDependency[] = [];
    if (ecosystem === "python" && inProjectDependencies) {
      for (const quoted of line.matchAll(/["']([^"']+)["']/g)) {
        const dependency =
          quoted[1] === undefined
            ? undefined
            : parseRequirementLine(quoted[1], lineNumber);
        if (dependency !== undefined) {
          lineDependencies.push(dependency);
        }
      }
    } else if (
      ecosystem === "python" &&
      section === "tool.poetry.dependencies"
    ) {
      const match = line.match(/^\s*([A-Za-z0-9_.-]{1,200})\s*=\s*(.+)$/);
      if (match?.[1] !== undefined && match[1] !== "python") {
        const version = match[2]?.match(/["']([^"']+)["']/)?.[1];
        lineDependencies.push({
          name: match[1],
          ...(version === undefined ? {} : { version }),
          line: lineNumber,
        });
      }
    } else if (
      ecosystem === "rust" &&
      /^(dependencies|dev-dependencies|build-dependencies|[^.]+\.dependencies)$/.test(
        section,
      )
    ) {
      const match = line.match(/^\s*"?([A-Za-z0-9_-]{1,200})"?\s*=\s*(.+)$/);
      if (match?.[1] !== undefined) {
        const version = match[2]?.match(
          /(?:version\s*=\s*)?["']([^"']+)["']/,
        )?.[1];
        lineDependencies.push({
          name: match[1],
          ...(version === undefined ? {} : { version }),
          line: lineNumber,
        });
      }
    }

    if (projectArrayClosed) {
      inProjectDependencies = false;
      projectArrayClosed = false;
    }
    for (const dependency of lineDependencies) {
      if (dependencies.length >= maximum) {
        truncated = true;
        break;
      }
      dependencies.push(dependency);
    }
    if (truncated) {
      break;
    }
  }

  const packageManager =
    ecosystem === "python" && /\[tool\.poetry(?:\.|])/i.test(text)
      ? "poetry"
      : undefined;
  return {
    manifest: {
      path,
      ecosystem,
      ...(ecosystem === "rust" ? { packageManager: "cargo" } : {}),
      ...(packageManager === undefined ? {} : { packageManager }),
      dependencies: uniqueDependencies(dependencies),
      truncated,
    },
    diagnostics: truncated
      ? [
          moduleDiagnostic(
            "dependencies",
            "dependency-limit",
            `Dependency details were capped at ${maximum} entries.`,
            path,
          ),
        ]
      : [],
  };
}

function parsePom(
  path: NormalizedRepositoryPath,
  text: string,
  maximum: number,
  assertWithinDeadline: () => void,
): ManifestParseResult {
  const dependencies: ParsedDependency[] = [];
  let truncated = false;
  let malformed = false;
  let sawProject = false;
  const tagStack: string[] = [];
  let line = 1;
  let index = 0;
  let dependency:
    | {
        line: number;
        group?: string;
        artifact?: string;
        version?: string;
        field?: "groupid" | "artifactid" | "version";
        fieldStart?: number;
        nestedDependencies: number;
        invalid: boolean;
      }
    | undefined;

  const advance = () => {
    if (text[index] === "\r") {
      if (text[index + 1] === "\n") index += 1;
      line += 1;
    } else if (text[index] === "\n") {
      line += 1;
    }
    index += 1;
  };

  const skipThrough = (terminator: string): boolean => {
    while (index < text.length) {
      if (index % 1024 === 0) assertWithinDeadline();
      if (text.startsWith(terminator, index)) {
        for (let count = 0; count < terminator.length; count += 1) advance();
        return true;
      }
      advance();
    }
    return false;
  };

  while (index < text.length) {
    if (index % 1024 === 0) assertWithinDeadline();
    if (text[index] !== "<") {
      advance();
      continue;
    }

    const tagStart = index;
    const tagLine = line;
    if (text.startsWith("<!--", index)) {
      for (let count = 0; count < 4; count += 1) advance();
      if (!skipThrough("-->")) malformed = true;
      continue;
    }
    if (text.startsWith("<![CDATA[", index)) {
      for (let count = 0; count < 9; count += 1) advance();
      if (!skipThrough("]]>")) malformed = true;
      continue;
    }
    if (text.startsWith("<?", index)) {
      advance();
      advance();
      if (!skipThrough("?>")) malformed = true;
      continue;
    }
    if (text.startsWith("<!", index)) {
      let quote: string | undefined;
      let bracketDepth = 0;
      while (index < text.length) {
        if (index % 1024 === 0) assertWithinDeadline();
        const character = text[index];
        if (quote !== undefined) {
          if (character === quote) quote = undefined;
        } else if (character === '"' || character === "'") {
          quote = character;
        } else if (character === "[") {
          bracketDepth += 1;
        } else if (character === "]" && bracketDepth > 0) {
          bracketDepth -= 1;
        } else if (character === ">" && bracketDepth === 0) {
          advance();
          break;
        }
        advance();
      }
      continue;
    }

    advance();
    const closing = text[index] === "/";
    if (closing) advance();
    while (/\s/.test(text[index] ?? "")) advance();
    const nameStart = index;
    while (/[A-Za-z0-9_.:-]/.test(text[index] ?? "")) advance();
    if (nameStart === index) {
      malformed = true;
      continue;
    }
    const name = text.slice(nameStart, index).toLowerCase();
    let quote: string | undefined;
    let selfClosing = false;
    let foundEnd = false;
    while (index < text.length) {
      if (index % 1024 === 0) assertWithinDeadline();
      const character = text[index];
      if (quote !== undefined) {
        if (character === quote) quote = undefined;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === ">") {
        let previous = index - 1;
        while (previous > tagStart && /\s/.test(text[previous] ?? "")) {
          previous -= 1;
        }
        selfClosing = text[previous] === "/";
        advance();
        foundEnd = true;
        break;
      }
      advance();
    }
    if (!foundEnd) {
      malformed = true;
      break;
    }

    if (closing) {
      if (tagStack.pop() !== name) {
        malformed = true;
        if (dependency !== undefined) dependency.invalid = true;
      }
    } else if (!selfClosing) {
      tagStack.push(name);
    }

    if (name === "project" && !closing) sawProject = true;
    if (name === "dependency") {
      if (closing) {
        if (dependency === undefined) {
          malformed = true;
        } else if (dependency.nestedDependencies > 0) {
          dependency.nestedDependencies -= 1;
          dependency.invalid = true;
        } else {
          if (!dependency.invalid && dependency.artifact !== undefined) {
            dependencies.push({
              name:
                dependency.group === undefined
                  ? dependency.artifact
                  : `${dependency.group}:${dependency.artifact}`,
              ...(dependency.version === undefined
                ? {}
                : { version: dependency.version }),
              line: dependency.line,
            });
          }
          dependency = undefined;
        }
      } else if (dependency !== undefined) {
        dependency.invalid = true;
        dependency.nestedDependencies += 1;
      } else if (!selfClosing) {
        if (dependencies.length >= maximum) {
          tagStack.pop();
          truncated = true;
          break;
        }
        dependency = {
          line: tagLine,
          nestedDependencies: 0,
          invalid: false,
        };
      }
      continue;
    }

    if (dependency === undefined || dependency.nestedDependencies > 0) {
      continue;
    }
    if (dependency.field !== undefined) {
      if (
        closing &&
        name === dependency.field &&
        dependency.fieldStart !== undefined
      ) {
        const value = text.slice(dependency.fieldStart, tagStart).trim();
        if (value !== "") {
          if (name === "groupid" && dependency.group === undefined) {
            dependency.group = value;
          } else if (
            name === "artifactid" &&
            dependency.artifact === undefined
          ) {
            dependency.artifact = value;
          } else if (name === "version" && dependency.version === undefined) {
            dependency.version = value;
          }
        }
      } else {
        dependency.invalid = true;
      }
      delete dependency.field;
      delete dependency.fieldStart;
    }
    if (
      dependency.field === undefined &&
      !closing &&
      !selfClosing &&
      (name === "groupid" || name === "artifactid" || name === "version")
    ) {
      dependency.field = name;
      dependency.fieldStart = index;
    }
  }
  if (dependency !== undefined) malformed = true;
  malformed ||= !sawProject || (!truncated && tagStack.length > 0);
  return {
    manifest: {
      path,
      ecosystem: "java",
      packageManager: "maven",
      dependencies: uniqueDependencies(dependencies),
      truncated,
    },
    diagnostics: [
      ...(malformed
        ? [
            moduleDiagnostic(
              "dependencies",
              "malformed-manifest",
              "pom.xml is malformed or incomplete; parsed dependency entries may be partial.",
              path,
            ),
          ]
        : []),
      ...(truncated
        ? [
            moduleDiagnostic(
              "dependencies",
              "dependency-limit",
              `Dependency details were capped at ${maximum} entries.`,
              path,
            ),
          ]
        : []),
    ],
  };
}

function parseCmake(
  path: NormalizedRepositoryPath,
  text: string,
  maximum: number,
): ManifestParseResult {
  const dependencies: ParsedDependency[] = [];
  const expression =
    /\b(?:find_package|FetchContent_Declare)\s*\(\s*([^\s)]+)/gi;
  let match: RegExpExecArray | null;
  let truncated = false;
  let scanned = 0;
  let line = 1;
  while ((match = expression.exec(text)) !== null) {
    const name = match[1];
    if (name === undefined) {
      continue;
    }
    if (dependencies.length >= maximum) {
      truncated = true;
      break;
    }
    const start = match.index;
    while (scanned < start) {
      if (text[scanned] === "\n") line += 1;
      scanned += 1;
    }
    dependencies.push({
      name,
      line,
    });
  }
  return {
    manifest: {
      path,
      ecosystem: "cpp",
      packageManager: "cmake",
      dependencies: uniqueDependencies(dependencies),
      truncated,
    },
    diagnostics: [],
  };
}

function detectManifest(
  fileName: string,
):
  | { kind: "package-json"; ecosystem: "javascript" }
  | { kind: "requirements"; ecosystem: "python" }
  | { kind: "pyproject"; ecosystem: "python" }
  | { kind: "cargo"; ecosystem: "rust" }
  | { kind: "pom"; ecosystem: "java" }
  | { kind: "cmake"; ecosystem: "cpp" }
  | undefined {
  const basename = posix.basename(fileName).toLowerCase();
  if (basename === "package.json") {
    return { kind: "package-json", ecosystem: "javascript" };
  }
  if (
    basename === "requirements.txt" ||
    /^requirements-[a-z0-9_-]+\.txt$/.test(basename)
  ) {
    return { kind: "requirements", ecosystem: "python" };
  }
  if (basename === "pyproject.toml") {
    return { kind: "pyproject", ecosystem: "python" };
  }
  if (basename === "cargo.toml") {
    return { kind: "cargo", ecosystem: "rust" };
  }
  if (basename === "pom.xml") {
    return { kind: "pom", ecosystem: "java" };
  }
  if (basename === "cmakelists.txt") {
    return { kind: "cmake", ecosystem: "cpp" };
  }
  return undefined;
}

function managerFromLockfile(
  path: NormalizedRepositoryPath,
): { name: string; ecosystem: DependencyEcosystem } | undefined {
  const basename = posix.basename(path).toLowerCase();
  if (basename === "package-lock.json" || basename === "npm-shrinkwrap.json") {
    return { name: "npm", ecosystem: "javascript" };
  }
  if (basename === "yarn.lock") {
    return { name: "yarn", ecosystem: "javascript" };
  }
  if (basename === "pnpm-lock.yaml") {
    return { name: "pnpm", ecosystem: "javascript" };
  }
  if (basename === "bun.lock" || basename === "bun.lockb") {
    return { name: "bun", ecosystem: "javascript" };
  }
  if (basename === "poetry.lock") {
    return { name: "poetry", ecosystem: "python" };
  }
  if (basename === "uv.lock") {
    return { name: "uv", ecosystem: "python" };
  }
  if (basename === "pipfile.lock") {
    return { name: "pipenv", ecosystem: "python" };
  }
  if (basename === "cargo.lock") {
    return { name: "cargo", ecosystem: "rust" };
  }
  if (basename === "mvnw" || basename === "mvnw.cmd") {
    return { name: "maven", ecosystem: "java" };
  }
  if (basename === "vcpkg.json" || basename === "vcpkg-configuration.json") {
    return { name: "vcpkg", ecosystem: "cpp" };
  }
  return undefined;
}

function declaredPackageManager(
  manifest: ParsedManifest,
  path: NormalizedRepositoryPath,
): PackageManagerEvidence | undefined {
  return manifest.packageManager === undefined
    ? undefined
    : {
        name: manifest.packageManager,
        ecosystem: manifest.ecosystem,
        path,
        excerpt: `packageManager: ${manifest.packageManager}`,
      };
}

export function scanManifests(
  snapshot: RepositorySnapshot,
  assertWithinDeadline: () => void = () => {},
): ManifestIndex {
  const manifests: ParsedManifest[] = [];
  const packageManagers: PackageManagerEvidence[] = [];
  const diagnostics: AnalysisDiagnostic[] = [];
  let dependencyCount = 0;
  const files = [...snapshot.files].sort((left, right) =>
    compareStableText(left.path, right.path),
  );

  for (const file of files) {
    assertWithinDeadline();
    const recognized = detectManifest(file.path);
    const lockfileManager = managerFromLockfile(file.path);
    if (lockfileManager !== undefined) {
      packageManagers.push({
        ...lockfileManager,
        path: file.path,
        excerpt: posix.basename(file.path),
      });
    }
    if (recognized === undefined) {
      continue;
    }
    if (file.content.kind !== "text") {
      diagnostics.push(
        moduleDiagnostic(
          "dependencies",
          "manifest-content-unavailable",
          "A recognized manifest is present, but its text content is unavailable.",
          file.path,
        ),
      );
      manifests.push({
        path: file.path,
        ecosystem: recognized.ecosystem,
        dependencies: [],
        truncated: false,
      });
      continue;
    }

    const remaining = Math.max(
      0,
      PROCESSING_LIMITS.maxManifestDependencies - dependencyCount,
    );
    let result: ManifestParseResult;
    switch (recognized.kind) {
      case "package-json":
        result = parsePackageJson(
          file.path,
          file.content.text,
          remaining,
          assertWithinDeadline,
        );
        break;
      case "requirements":
        result = parseRequirements(
          file.path,
          file.content.text,
          remaining,
          assertWithinDeadline,
        );
        break;
      case "pyproject":
        result = parseTomlLikeManifest(
          file.path,
          file.content.text,
          "python",
          remaining,
          assertWithinDeadline,
        );
        break;
      case "cargo":
        result = parseTomlLikeManifest(
          file.path,
          file.content.text,
          "rust",
          remaining,
          assertWithinDeadline,
        );
        break;
      case "pom":
        result = parsePom(
          file.path,
          file.content.text,
          remaining,
          assertWithinDeadline,
        );
        break;
      case "cmake":
        result = parseCmake(file.path, file.content.text, remaining);
        break;
    }
    manifests.push(result.manifest);
    diagnostics.push(...result.diagnostics);
    dependencyCount += result.manifest.dependencies.length;
    const declaredManager = declaredPackageManager(result.manifest, file.path);
    if (declaredManager !== undefined) {
      packageManagers.push(declaredManager);
    }
  }

  if (manifests.some((manifest) => manifest.truncated)) {
    diagnostics.push(
      moduleDiagnostic(
        "dependencies",
        "dependency-limit",
        "The repository-wide dependency detail limit was reached.",
      ),
    );
    for (const manifest of manifests) {
      if (manifest.dependencies.length > 0) {
        manifest.truncated = true;
      }
    }
  }

  const uniqueManagers = new Map<string, PackageManagerEvidence>();
  for (const manager of packageManagers) {
    const key = `${manager.ecosystem}:${manager.name}:${manager.path}`;
    uniqueManagers.set(key, manager);
  }

  const validatedDiagnostics = diagnostics
    .slice(0, 1_000)
    .map((diagnostic) => ({
      ...diagnostic,
      module: "dependencies" as const,
    }));

  return {
    manifests: manifests.slice(0, PROCESSING_LIMITS.maxArchiveEntries),
    packageManagers: [...uniqueManagers.values()],
    diagnostics: validatedDiagnostics,
  };
}
