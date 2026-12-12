import ts from "typescript";

import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import type { Evidence, Finding } from "../schema";
import { fileEvidence, createFinding, moduleContribution } from "../evidence";
import { compareStableText, excerpt } from "../stable-id";

interface TodoMatch {
  marker: "TODO" | "FIXME" | "HACK" | "XXX" | "BUG";
  line: number;
  comment: string;
  occurrence: number;
}

export interface TodoData {
  findingIds: string[];
}

interface ScanBudget {
  remaining: number;
  occurrence: number;
}

interface LineState {
  line: number;
  lineStart: number;
  lineEnd: number;
}

type TodoVisitor = (match: TodoMatch) => void;

const jsExtensions = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
]);
const cStyleExtensions = new Set([
  ".java",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".cxx",
  ".hh",
  ".hpp",
  ".hxx",
  ".rs",
  ".go",
  ".swift",
  ".kt",
]);
const hashCommentExtensions = new Set([
  ".py",
  ".pyi",
  ".sh",
  ".bash",
  ".yml",
  ".yaml",
  ".toml",
  ".ini",
  ".cfg",
  ".txt",
  ".cmake",
]);
const tripleStringExtensions = new Set([
  ".java",
  ".kt",
  ".py",
  ".pyi",
  ".swift",
  ".toml",
]);

function extension(path: string): string {
  const index = path.lastIndexOf(".");
  return index < 0 ? "" : path.slice(index).toLowerCase();
}

function lineEndAt(text: string, start: number): number {
  const lf = text.indexOf("\n", start);
  const cr = text.indexOf("\r", start);
  if (lf < 0) return cr < 0 ? text.length : cr;
  return cr < 0 ? lf : Math.min(lf, cr);
}

function advanceLine(text: string, index: number, state: LineState): number {
  const next =
    text[index] === "\r" && text[index + 1] === "\n" ? index + 2 : index + 1;
  state.line += 1;
  state.lineStart = next;
  state.lineEnd = lineEndAt(text, next);
  return next;
}

function isWordCharacter(character: string | undefined): boolean {
  if (character === undefined) return false;
  const code = character.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    character === "_"
  );
}

function markerAt(
  text: string,
  index: number,
  end: number,
): TodoMatch["marker"] | undefined {
  const initial = text[index]?.toUpperCase();
  const candidates =
    initial === "T"
      ? (["TODO"] as const)
      : initial === "F"
        ? (["FIXME"] as const)
        : initial === "H"
          ? (["HACK"] as const)
          : initial === "X"
            ? (["XXX"] as const)
            : initial === "B"
              ? (["BUG"] as const)
              : [];
  for (const word of candidates) {
    const wordEnd = index + word.length;
    if (
      wordEnd <= end &&
      text.slice(index, wordEnd).toUpperCase() === word &&
      !isWordCharacter(text[index - 1]) &&
      !isWordCharacter(text[wordEnd])
    ) {
      return word;
    }
  }
  return undefined;
}

function commentExcerpt(
  text: string,
  lineStart: number,
  lineEnd: number,
  markerStart: number,
): string {
  const length = lineEnd - lineStart;
  const start =
    length <= 500
      ? lineStart
      : Math.max(lineStart, Math.min(markerStart - 200, lineEnd - 500));
  return excerpt(text.slice(start, Math.min(lineEnd, start + 500)));
}

function emitMarker(
  text: string,
  index: number,
  end: number,
  state: LineState,
  budget: ScanBudget,
  visit: TodoVisitor,
): TodoMatch["marker"] | null | undefined {
  const marker = markerAt(text, index, end);
  if (marker === undefined) return undefined;
  if (budget.remaining === 0) return null;

  visit({
    marker,
    line: state.line,
    comment: commentExcerpt(text, state.lineStart, state.lineEnd, index),
    occurrence: budget.occurrence,
  });
  budget.remaining -= 1;
  budget.occurrence += 1;
  return marker;
}

function lineStateAt(
  text: string,
  sourceFile: ts.SourceFile,
  offset: number,
): LineState {
  const { line } = sourceFile.getLineAndCharacterOfPosition(offset);
  const lineStarts = sourceFile.getLineStarts();
  const lineStart = lineStarts[line] ?? 0;
  return {
    line: line + 1,
    lineStart,
    lineEnd: lineEndAt(text, lineStart),
  };
}

function scanJavaScriptComments(
  path: string,
  text: string,
  maximum: number,
  visit: TodoVisitor,
  assertWithinDeadline: () => void,
): boolean {
  const sourceFile = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
  );
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  const budget: ScanBudget = { remaining: maximum, occurrence: 0 };
  let scannedTokens = 0;

  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    scannedTokens += 1;
    if (scannedTokens % 256 === 0) assertWithinDeadline();
    const token = scanner.getToken();
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia &&
      token !== ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue;
    }
    const start = scanner.getTokenPos();
    const tokenText = scanner.getTokenText();
    const end = start + tokenText.length;
    const state = lineStateAt(text, sourceFile, start);
    for (let index = start; index < end;) {
      if (index % 1024 === 0) assertWithinDeadline();
      if (text[index] === "\r" || text[index] === "\n") {
        index = advanceLine(text, index, state);
        continue;
      }
      const marker = emitMarker(text, index, end, state, budget, visit);
      if (marker === null) return true;
      index += marker?.length ?? 1;
    }
  }
  return false;
}

interface QuoteState {
  character: "'" | '"';
  delimiterLength: 1 | 3;
  multiline: boolean;
  doubledQuoteEscape: boolean;
  backslashEscape: boolean;
}

function makeQuoteState(
  text: string,
  index: number,
  ext: string,
): QuoteState | undefined {
  const character = text[index];
  if (character !== "'" && character !== '"') return undefined;
  const delimiterLength =
    tripleStringExtensions.has(ext) &&
    text.startsWith(character.repeat(3), index)
      ? 3
      : 1;
  const multiline =
    delimiterLength === 3 ||
    ext === ".sql" ||
    ext === ".lua" ||
    ext === ".yaml" ||
    ext === ".yml";
  return {
    character,
    delimiterLength,
    multiline,
    doubledQuoteEscape: [".sql", ".lua", ".yaml", ".yml", ".toml"].includes(
      ext,
    ),
    backslashEscape: !(ext === ".toml" && character === "'"),
  };
}

function yamlScalarIndent(
  text: string,
  index: number,
  state: LineState,
): number | undefined {
  if (text[index] !== "|" && text[index] !== ">") return undefined;
  let cursor = index + 1;
  let explicitIndent = 0;
  let sawChomping = false;
  while (cursor < state.lineEnd) {
    const character = text[cursor];
    if ((character === "+" || character === "-") && !sawChomping) {
      sawChomping = true;
      cursor += 1;
    } else if (
      character !== undefined &&
      character >= "1" &&
      character <= "9" &&
      explicitIndent === 0
    ) {
      explicitIndent = Number(character);
      cursor += 1;
    } else {
      break;
    }
  }
  while (text[cursor] === " " || text[cursor] === "\t") cursor += 1;
  if (cursor < state.lineEnd && text[cursor] !== "#") return undefined;

  let parentIndent = 0;
  while (
    state.lineStart + parentIndent < state.lineEnd &&
    (text[state.lineStart + parentIndent] === " " ||
      text[state.lineStart + parentIndent] === "\t")
  ) {
    parentIndent += 1;
  }
  return parentIndent + (explicitIndent || 1);
}

function scanOtherComments(
  path: string,
  text: string,
  maximum: number,
  visit: TodoVisitor,
  assertWithinDeadline: () => void,
): boolean {
  const ext = extension(path);
  const cStyle = cStyleExtensions.has(ext);
  const markup = /\.(?:html?|xml|svg|md|markdown)$/i.test(path);
  const hashStyle = hashCommentExtensions.has(ext);
  const sqlStyle = /\.(?:sql|lua)$/i.test(path);
  const budget: ScanBudget = { remaining: maximum, occurrence: 0 };
  const state: LineState = {
    line: 1,
    lineStart: 0,
    lineEnd: lineEndAt(text, 0),
  };
  let index = 0;
  let blockTerminator: "*/" | "-->" | undefined;
  let inLineComment = false;
  let quote: QuoteState | undefined;
  let yamlContentIndent: number | undefined;
  let yamlScalarLine = false;

  while (index < text.length) {
    if (index % 1024 === 0) assertWithinDeadline();

    if (ext === ".yaml" || ext === ".yml") {
      if (index === state.lineStart && yamlContentIndent !== undefined) {
        let indent = 0;
        while (
          state.lineStart + indent < state.lineEnd &&
          (text[state.lineStart + indent] === " " ||
            text[state.lineStart + indent] === "\t")
        ) {
          indent += 1;
        }
        const blank = indent === state.lineEnd - state.lineStart;
        if (blank || indent >= yamlContentIndent) {
          yamlScalarLine = true;
        } else {
          yamlContentIndent = undefined;
        }
      }
      if (yamlScalarLine) {
        if (text[index] === "\r" || text[index] === "\n") {
          index = advanceLine(text, index, state);
          yamlScalarLine = false;
        } else {
          index += 1;
        }
        continue;
      }
    }

    if (text[index] === "\r" || text[index] === "\n") {
      if (quote !== undefined && !quote.multiline) quote = undefined;
      index = advanceLine(text, index, state);
      inLineComment = false;
      continue;
    }

    if (blockTerminator !== undefined) {
      if (text.startsWith(blockTerminator, index)) {
        index += blockTerminator.length;
        blockTerminator = undefined;
        continue;
      }
      const marker = emitMarker(text, index, text.length, state, budget, visit);
      if (marker === null) return true;
      index += marker?.length ?? 1;
      continue;
    }

    if (inLineComment) {
      const marker = emitMarker(text, index, text.length, state, budget, visit);
      if (marker === null) return true;
      index += marker?.length ?? 1;
      continue;
    }

    if (quote !== undefined) {
      if (
        quote.backslashEscape &&
        text[index] === "\\" &&
        index + 1 < text.length
      ) {
        const escapedIndex = index + 1;
        if (text[escapedIndex] === "\r" || text[escapedIndex] === "\n") {
          index = advanceLine(text, escapedIndex, state);
        } else {
          index += 2;
        }
        continue;
      }
      if (
        quote.delimiterLength === 3 &&
        text.startsWith(quote.character.repeat(3), index)
      ) {
        index += 3;
        quote = undefined;
        continue;
      }
      if (text[index] === quote.character) {
        if (quote.doubledQuoteEscape && text[index + 1] === quote.character) {
          index += 2;
          continue;
        }
        index += 1;
        quote = undefined;
        continue;
      }
      if (!quote.multiline && (text[index] === "\r" || text[index] === "\n")) {
        quote = undefined;
        continue;
      }
      index += 1;
      continue;
    }

    const nextQuote = makeQuoteState(text, index, ext);
    if (nextQuote !== undefined) {
      quote = nextQuote;
      index += nextQuote.delimiterLength;
      continue;
    }

    if (markup && text.startsWith("<!--", index)) {
      blockTerminator = "-->";
      index += 4;
      continue;
    }
    if (cStyle && text.startsWith("/*", index)) {
      blockTerminator = "*/";
      index += 2;
      continue;
    }
    if (cStyle && text.startsWith("//", index)) {
      inLineComment = true;
      index += 2;
      continue;
    }
    if (hashStyle && text[index] === "#") {
      const requiresWhitespace =
        ext === ".yml" ||
        ext === ".yaml" ||
        ext === ".toml" ||
        ext === ".ini" ||
        ext === ".cfg" ||
        ext === ".txt" ||
        ext === ".sh" ||
        ext === ".bash";
      if (
        !requiresWhitespace ||
        index === state.lineStart ||
        /\s/.test(text[index - 1] ?? "")
      ) {
        inLineComment = true;
        index += 1;
        continue;
      }
    }
    if (
      sqlStyle &&
      text.startsWith("--", index) &&
      (index + 2 >= text.length || /\s/.test(text[index + 2] ?? ""))
    ) {
      inLineComment = true;
      index += 2;
      continue;
    }
    if (
      (ext === ".yaml" || ext === ".yml") &&
      (text[index] === "|" || text[index] === ">")
    ) {
      yamlContentIndent = yamlScalarIndent(text, index, state);
    }
    index += 1;
  }
  return false;
}

function severityFor(marker: TodoMatch["marker"]): "info" | "low" | "medium" {
  if (marker === "FIXME" || marker === "BUG") {
    return "medium";
  }
  if (marker === "HACK" || marker === "XXX") {
    return "low";
  }
  return "info";
}

export const todosModule: AnalysisModule<TodoData> = {
  id: "todos",
  emptyData: { findingIds: [] },
  run(context) {
    const findings: Finding[] = [];
    const evidence: Evidence[] = [];
    const diagnostics = [];
    const diagnosticCapacity = PROCESSING_LIMITS.maxDiagnosticsPerModule - 3;
    let diagnosticsOmitted = false;
    let limitReached = false;

    for (const file of [...context.snapshot.files].sort((left, right) =>
      compareStableText(left.path, right.path),
    )) {
      context.assertWithinDeadline();
      if (file.content.kind !== "text") continue;
      if (file.content.truncated) {
        if (diagnostics.length < diagnosticCapacity) {
          diagnostics.push(
            moduleDiagnostic(
              "todos",
              "source-content-truncated",
              "Only part of this file was available, so additional unfinished-work markers may be missing.",
              file.path,
            ),
          );
        } else {
          diagnosticsOmitted = true;
        }
      }

      const scan = jsExtensions.has(extension(file.path))
        ? scanJavaScriptComments
        : scanOtherComments;
      limitReached = scan(
        file.path,
        file.content.text,
        PROCESSING_LIMITS.maxTodoFindings - findings.length,
        (match) => {
          const itemEvidence = fileEvidence(
            "todos",
            file.path,
            `todo:${file.path}:${match.line}:${match.marker}:${match.occurrence}:${match.comment}`,
            match.line,
            match.comment,
          );
          evidence.push(itemEvidence);
          findings.push(
            createFinding("todos", {
              identity: `todo:${file.path}:${match.line}:${match.marker}:${match.occurrence}:${match.comment}`,
              kind: "fact",
              category: "unfinished-work",
              title: `${match.marker} marker`,
              summary: `${match.marker} appears in a comment in ${file.path} at line ${match.line}; the marker alone does not establish severity or current relevance.`,
              severity: severityFor(match.marker),
              evidenceIds: [itemEvidence.id],
            }),
          );
        },
        context.assertWithinDeadline,
      );
      if (limitReached) break;
    }

    if (limitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "todos",
          "todo-finding-limit",
          `Unfinished-work findings were capped at ${PROCESSING_LIMITS.maxTodoFindings}; additional markers were omitted.`,
        ),
      );
    }
    if (context.snapshot.scan.truncated) {
      diagnostics.push(
        moduleDiagnostic(
          "todos",
          "partial-snapshot",
          "Unavailable or omitted file content may contain additional unfinished-work markers.",
        ),
      );
    }
    if (diagnosticsOmitted) {
      diagnostics.push(
        moduleDiagnostic(
          "todos",
          "diagnostics-truncated",
          "Additional per-file TODO diagnostics were omitted at the configured module limit.",
        ),
      );
    }

    return {
      contribution: moduleContribution(
        "todos",
        findings,
        evidence,
        diagnostics,
        diagnostics.length === 0 ? "complete" : "partial",
      ),
      data: { findingIds: findings.map((finding) => finding.id) },
    };
  },
};
