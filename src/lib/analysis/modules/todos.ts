import ts from "typescript";

import { PROCESSING_LIMITS } from "../limits";
import type { AnalysisModule } from "../module-contract";
import { moduleDiagnostic } from "../module-contract";
import type { Evidence, Finding } from "../schema";
import { fileEvidence, createFinding, moduleContribution } from "../evidence";
import { compareStableText } from "../stable-id";

interface TodoMatch {
  marker: "TODO" | "FIXME" | "HACK" | "XXX" | "BUG";
  line: number;
  comment: string;
  occurrence: number;
}

export interface TodoData {
  findingIds: string[];
}

const markerPattern = /\b(TODO|FIXME|HACK|XXX|BUG)\b/gi;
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

function extension(path: string): string {
  const index = path.lastIndexOf(".");
  return index < 0 ? "" : path.slice(index).toLowerCase();
}

function matchesInComment(
  comment: string,
  line: number,
  output: TodoMatch[],
): void {
  markerPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = markerPattern.exec(comment)) !== null) {
    const marker = match[1]?.toUpperCase();
    if (
      marker !== "TODO" &&
      marker !== "FIXME" &&
      marker !== "HACK" &&
      marker !== "XXX" &&
      marker !== "BUG"
    ) {
      continue;
    }
    output.push({
      marker,
      line,
      comment: comment.trim().slice(0, 500),
      occurrence: output.length,
    });
  }
}

function scanJavaScriptComments(
  path: string,
  text: string,
  output: TodoMatch[],
): void {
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
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    const token = scanner.getToken();
    if (
      token !== ts.SyntaxKind.SingleLineCommentTrivia &&
      token !== ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      continue;
    }
    const start = scanner.getTokenPos();
    const tokenText = scanner.getTokenText();
    const startLine = sourceFile.getLineAndCharacterOfPosition(start).line + 1;
    let lineStart = 0;
    let lineNumber = startLine;
    while (lineStart <= tokenText.length) {
      const newline = tokenText.indexOf("\n", lineStart);
      const lineEnd = newline < 0 ? tokenText.length : newline;
      const line = tokenText.slice(lineStart, lineEnd);
      matchesInComment(
        line.replace(/^\s*(?:\/[/*]|[*])\s?/, "").replace(/\*\/\s*$/, ""),
        lineNumber,
        output,
      );
      if (newline < 0) break;
      lineStart = newline + 1;
      lineNumber += 1;
    }
  }
}

function scanOtherComments(
  path: string,
  text: string,
  output: TodoMatch[],
): void {
  const ext = extension(path);
  const blockStyle =
    cStyleExtensions.has(ext) || /\.(?:html?|xml|svg|md|markdown)$/i.test(path);
  const hashStyle = hashCommentExtensions.has(ext);
  let inBlock = false;
  let inHtmlComment = false;

  let lineStart = 0;
  let lineNumber = 1;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    if (blockStyle) {
      let cursor = 0;
      while (cursor < line.length) {
        if (inHtmlComment) {
          const end = line.indexOf("-->", cursor);
          const commentEnd = end < 0 ? line.length : end;
          matchesInComment(line.slice(cursor, commentEnd), lineNumber, output);
          if (end < 0) break;
          inHtmlComment = false;
          cursor = end + 3;
          continue;
        }
        if (inBlock) {
          const end = line.indexOf("*/", cursor);
          const commentEnd = end < 0 ? line.length : end;
          matchesInComment(line.slice(cursor, commentEnd), lineNumber, output);
          if (end < 0) break;
          inBlock = false;
          cursor = end + 2;
          continue;
        }

        const lineComment = line.indexOf("//", cursor);
        const blockComment = line.indexOf("/*", cursor);
        const htmlComment = line.indexOf("<!--", cursor);
        const candidates = [lineComment, blockComment, htmlComment].filter(
          (position) => position >= 0,
        );
        const start = candidates.length === 0 ? -1 : Math.min(...candidates);
        if (start < 0) break;
        if (start === htmlComment) {
          inHtmlComment = true;
          cursor = start + 4;
        } else if (start === blockComment) {
          inBlock = true;
          cursor = start + 2;
        } else {
          matchesInComment(line.slice(start + 2), lineNumber, output);
          break;
        }
      }
    } else if (hashStyle) {
      const commentStart = line.indexOf("#");
      if (commentStart >= 0) {
        matchesInComment(line.slice(commentStart + 1), lineNumber, output);
      }
    } else if (/\.(?:sql|lua)$/i.test(path)) {
      const commentStart = line.indexOf("--");
      if (commentStart >= 0) {
        matchesInComment(line.slice(commentStart + 2), lineNumber, output);
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
    lineNumber += 1;
  }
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
    let limitReached = false;

    for (const file of [...context.snapshot.files].sort((left, right) =>
      compareStableText(left.path, right.path),
    )) {
      context.assertWithinDeadline();
      if (file.content.kind !== "text") {
        continue;
      }
      if (file.content.truncated) {
        diagnostics.push(
          moduleDiagnostic(
            "todos",
            "source-content-truncated",
            "Only part of this file was available, so additional unfinished-work markers may be missing.",
            file.path,
          ),
        );
      }
      const matches: TodoMatch[] = [];
      if (jsExtensions.has(extension(file.path))) {
        scanJavaScriptComments(file.path, file.content.text, matches);
      } else {
        scanOtherComments(file.path, file.content.text, matches);
      }

      for (const match of matches) {
        context.assertWithinDeadline();
        if (findings.length >= PROCESSING_LIMITS.maxTodoFindings) {
          limitReached = true;
          break;
        }
        const commentExcerpt = match.comment.slice(0, 500);
        const itemEvidence = fileEvidence(
          "todos",
          file.path,
          `todo:${file.path}:${match.line}:${match.marker}:${match.occurrence}:${commentExcerpt}`,
          match.line,
          commentExcerpt,
        );
        evidence.push(itemEvidence);
        findings.push(
          createFinding("todos", {
            identity: `todo:${file.path}:${match.line}:${match.marker}:${match.occurrence}:${commentExcerpt}`,
            kind: "fact",
            category: "unfinished-work",
            title: `${match.marker} marker`,
            summary: `${match.marker} appears in a comment in ${file.path} at line ${match.line}; the marker alone does not establish severity or current relevance.`,
            severity: severityFor(match.marker),
            evidenceIds: [itemEvidence.id],
          }),
        );
      }
      if (limitReached) {
        break;
      }
    }

    if (limitReached) {
      diagnostics.push(
        moduleDiagnostic(
          "todos",
          "todo-finding-limit",
          `Unfinished-work findings were capped at ${PROCESSING_LIMITS.maxTodoFindings}.`,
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
