# Digital Archaeologist

A web-based repository investigation tool. The current foundation includes
secure ZIP ingestion, normalized repository snapshots, and a deterministic,
evidence-backed analysis engine, and an interactive report dashboard.

## Development

```bash
npm run dev
npm run lint
npm run typecheck
npm test
npm run test:e2e
```

The Playwright suite uses Chromium. Install its browser once with
`npx playwright install chromium` if it is not already available.

## Upload and investigation

Run `npm run dev`, open `http://localhost:3000`, select or drop a `.zip`
repository archive, and choose **Start investigation**. The upload page checks
the extension and size locally, then `POST /api/analyses` validates the
multipart request, securely ingests the archive, and runs the deterministic
analysis engine. A successful response is handed to the report route without
writing report data to a database, URL, or browser storage.

The compressed archive limit is 25 MiB. ZIP processing is additionally bounded
to 10,000 entries, 20,000 directories, 100 MiB expanded content, 1 MiB per
file, 50 MiB of text, 32 path components, and the archive/snapshot/request
deadlines described below. The API bounds the complete multipart request to
the archive limit plus a fixed 128 KiB overhead before parsing form data.

Uploaded archives are never extracted to a public directory or executed.
Archive contents are processed in a private temporary directory and removed
after ingestion on success, failure, or cancellation. Analysis is local and
does not send source code to external services. The endpoint is synchronous:
there are no live backend progress events, jobs, or retries. Hosting platforms
may impose request-duration or body limits below the application limits.

The report is kept in client memory by the shared application layout so client
navigation from upload to report works without persistence. Successful reports
are additionally copied to a bounded process-local report store under an opaque
UUID. The store holds at most 20 reports for 30 minutes and is cleaned lazily.
Refreshing or opening the URL remains possible while the report is in the
same server process and has not expired; another process or instance cannot
serve the report. Report IDs are not evidence of authentication and do not
authorize access to filesystem paths. Restarting the server or deploying to
multiple instances clears or partitions the store.

## Investigation dashboard

The report route presents an excavation overview, dependency archaeology,
forgotten-work explorer, project anatomy, and a deterministic archaeological
narrative. Section navigation links to report areas; findings and framework
signals include direct links to their recorded evidence. Facts and hypotheses
remain separate, and the report displays analysis diagnostics and limitations.

The dependency canvas uses React Flow. Resolved edges connect only analyzed
JavaScript and TypeScript files. External packages and unresolved relative
imports appear as dashed opaque-reference nodes; they are not treated as
repository files. Canvas rendering is capped at 200 file nodes, 50 opaque
references, and 500 edges, while graph metrics continue to describe the full
validated report. The graph layout is a deterministic grid rather than a
semantic or force-directed layout. Selected files expose their recorded
in-degree and out-degree. Cycles and hotspots are shown only when
present in the analysis output, and a static cycle is not proof of a runtime
cycle or an architectural defect.

The unfinished-work explorer filters by marker, severity, and file path, and
renders findings in batches to avoid mounting thousands of result cards at
once. TODO markers are evidence of comment text only; their presence does not
establish that work is still needed or indicate its priority. Language counts
are extension-based, framework detections are signals rather than proof of
runtime use, and dependency details may be incomplete when analysis limits are
reached.

The archaeological narrative is assembled deterministically from the
validated `AnalysisResult`; it does not use generative AI or claim intent,
activity, or history that the analysis did not observe. The report route parses
retrieved data with the central Zod schema before rendering it. The report
handoff remains process-local and ephemeral: after refresh, a report is
available only while the same server process still holds it and its TTL has
not expired.

## Analysis and ingestion contracts

`src/lib/analysis/schema.ts` owns the Zod schemas and inferred TypeScript types.
`RepositorySnapshot` is the bounded, normalized input to `analyzeRepository` in
`src/lib/analysis/orchestrator.ts`. The deterministic engine fingerprints
languages, manifests, package managers, frameworks, and configuration files;
detects unfinished-work markers in comments; and builds a JavaScript/TypeScript
import graph with resolution and architectural metrics. Each module returns one
`ModuleContribution` containing only its own findings, evidence, and
diagnostics. `AnalysisResult` stores those contributions under `modules`;
report aggregates are derived during assembly rather than copied into canonical
findings or evidence collections.

Finding IDs use `finding:<module>:<stable-token>` and evidence IDs use
`evidence:<module>:<stable-token>`. The schemas validate ownership and require
every finding to reference evidence from the same module. Facts and hypotheses
are separate variants; hypotheses require a confidence value. Framework
indicators are hypotheses based on declared dependencies or configuration
signals, not proof of runtime usage. Python, Java, Rust, and C/C++ are
identified by file extension and common manifests, but their source code is not
semantically analyzed. Git history is always skipped: `.git` contents are not
retained in `RepositorySnapshot`, and commits, contributors, or file activity
are never inferred from timestamps.

Maven dependency manifests are scanned in one bounded pass rather than with a
backtracking extraction expression. Only complete dependency elements are
reported; malformed or incomplete XML receives a diagnostic, and dependency
details remain subject to the repository-wide cap. TODO findings are capped at
the configured per-module limit while scanning; when additional markers are
omitted, the TODO module is marked partial with a diagnostic.

JavaScript and TypeScript TODO comments use the TypeScript scanner. Other
comment formats use quote-aware lexical heuristics, not complete language
parsers. Common quoted strings, escaped quotes, Python-style triple strings,
SQL multiline strings, and YAML block scalars are handled, but language-specific
raw strings, heredocs, and unusual syntax may still be missed or misclassified.
Import analysis records literal dynamic imports only; nonliteral dynamic
imports are omitted and diagnosed. Bare package imports and bundler-specific
aliases are not resolved to files. Dependency cycles are candidates in the
statically resolved graph, not proof of a runtime cycle or an architectural
defect.

`src/lib/archive/inspect-zip.ts` exports `ingestZip`, which accepts an
`AsyncIterable<Uint8Array>` and returns a validated `RepositorySnapshot`.
Archive entries are streamed from a private temporary file; the archive is
never extracted, and uploaded content is never executed. The processor is
independent of Next.js and React.

If every entry belongs to one top-level directory, that directory becomes the
repository root and is removed from snapshot paths. Otherwise, paths remain
relative to the archive root and the archive filename supplies the root name.
An archive containing `.git/` reports Git metadata as available, but this
stage does not inspect Git history. Files under `.git/` are excluded from the
ordinary file inventory.

`src/lib/analysis/limits.ts` defines the enforced ceilings: 25 MiB compressed
archive, 10,000 ZIP entries, 20,000 snapshot directories, 100 MiB expanded
content, 1 MiB per file, 50 MiB total text, 32 path components, and separate
15-second archive, 25-second snapshot-scan, and 45-second overall deadlines.
Oversized or unreadable file content remains represented in the inventory
where possible, with a diagnostic and partial-scan status.
