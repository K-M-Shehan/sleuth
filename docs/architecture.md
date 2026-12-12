# Sleuth architecture

## Request-to-report data flow

```mermaid
sequenceDiagram
  participant Browser
  participant API as Next.js POST /api/analyses
  participant ZIP as Secure ZIP ingestion
  participant Snapshot as RepositorySnapshot
  participant Engine as Analysis orchestrator
  participant Modules as Analysis modules
  participant Store as Process-local report store
  participant UI as Report route and dashboard

  Browser->>API: Bounded multipart ZIP upload
  API->>API: Enforce request size, concurrency slot, and deadline
  API->>ZIP: Stream archive file with cancellation signal
  ZIP->>Snapshot: Normalize paths and classify bounded contents
  Snapshot-->>ZIP: Validate snapshot with Zod
  ZIP-->>Engine: RepositorySnapshot
  Engine->>Engine: Validate snapshot and build shared manifest index
  loop Modules run sequentially
    Engine->>Modules: AnalysisContext (snapshot, manifest index, deadline, signal)
    Modules-->>Engine: ModuleContribution + module-specific data
    Engine->>Engine: Validate contribution and isolate failures
  end
  Engine->>Engine: Assemble and validate AnalysisResult
  Engine-->>API: AnalysisResult
  API->>Store: Store bounded report under random UUID
  API-->>Browser: Validated JSON + opaque report ID
  Browser->>UI: Client-memory handoff during in-app navigation
  UI->>Store: GET report on direct load/refresh when needed
  Store-->>UI: Report or unavailable/expired response
  UI->>UI: Validate report data before rendering dashboard
```

## Application boundaries

- `src/app` contains App Router page and API route adapters.
- `src/components` contains the interactive upload, report, and React Flow UI.
- `src/lib/archive` owns archive validation, streaming, content classification,
  and construction of the repository snapshot. It does not expose extracted
  files through a public directory.
- `src/lib/analysis` owns the central schemas, deterministic orchestrator,
  manifests, limits, stable IDs, graph metrics, and analysis modules. It does
  not import React, Next.js components, or browser APIs.

The App Router UI uses client components only where browser state, file
selection, drag-and-drop, cancellation, React Flow, and report navigation need
interactivity. The API uses the standard Web `Request`/`Response` route-handler
contract and Node.js functionality for ZIP inspection and private temporary
files.

## Snapshot and module contracts

`RepositorySnapshot` is the analyzer's sole repository input. Paths are
normalized relative POSIX paths; each file has bounded metadata and content
classified as text, binary, or unavailable. The snapshot also carries Git
metadata availability, scan totals, and ingestion diagnostics. The central
`repositorySnapshotSchema` is applied before analysis.

The orchestrator builds a shared `ManifestIndex`, then runs modules in a
deterministic sequence: inventory, languages, dependencies, frameworks,
unfinished-work markers, imports, and Git history. Framework detection shares
the parsed manifest index rather than independently reparsing files. Each
module returns:

- a `ModuleContribution` containing only findings, evidence, and diagnostics
  owned by that module; and
- module-specific structured data used to assemble report aggregates.

Module output is checked against the shared contribution schema. A failed
module returns a failed status and diagnostic while other modules continue.
The final `AnalysisResult` is validated again before the API returns it.
Aggregate report findings and evidence are derived from module contributions;
there is no duplicated canonical findings/evidence collection.

## Evidence and identifiers

Finding IDs use `finding:<module>:<stable-token>` and evidence IDs use
`evidence:<module>:<stable-token>`. Tokens are deterministic hashes of stable
input identity, not user secrets. Schemas check ID shape, module ownership, and
that each finding's evidence references exist in its module contribution.
File evidence is path- and line-addressed, and import graph edges identify
their evidence. The report route parses the result with the same Zod schema
before presenting it.

Stable analysis IDs fingerprint normalized snapshot inputs. Report handoff IDs
are separate random UUIDs: they locate a short-lived in-memory report and are
not authenticated user identities.

## ZIP and source safety

The upload endpoint bounds the entire multipart request before parsing form
data, checks the file extension/type/size, acquires a process-local analysis
slot, and applies a request deadline. ZIP processing streams from a private
temporary file using `yauzl`, validates entry paths and file types, and
classifies bounded text/binary content. The archive is not extracted as an
ordinary directory tree.

Sleuth never executes uploaded source, tests, scripts, package-manager
commands, or build tools. It does not send source to an external AI service.
JavaScript and TypeScript are inspected with the TypeScript Compiler API as
syntax trees; static analysis is not code execution. Files and repositories
that hit limits remain partial where possible and carry diagnostics.

## Import graph

The import module parses literal imports, exports, `require()` calls, and
literal dynamic imports in JavaScript/TypeScript files. Relative paths are
resolved against bounded source-file candidates. Non-relative package
specifiers are recorded as external/opaque references, not mapped to
repository files. Unresolved relative references remain distinct. Nonliteral
dynamic imports are omitted and diagnosed.

Architecture metrics are calculated from the full validated analysis graph.
The UI renders a deterministic, sorted subset capped at 200 file nodes, 50
opaque reference nodes, and 500 edges. It reports both rendered and full
counts and warns that omitted relationships are not evidence of absence.
Cycles are static strongly connected components; hotspots are based on
resolved in-degree.

## Resource and deployment boundaries

`src/lib/analysis/limits.ts` is the source of processing ceilings:

| Limit                           |      Value |
| ------------------------------- | ---------: |
| Compressed archive              |     25 MiB |
| Multipart overhead allowance    |    128 KiB |
| ZIP entries                     |     10,000 |
| Directories                     |     20,000 |
| Expanded content                |    100 MiB |
| One file                        |      1 MiB |
| Total text                      |     50 MiB |
| Path components                 |         32 |
| Archive processing              | 15 seconds |
| Snapshot scan                   | 25 seconds |
| Request and analysis            | 45 seconds |
| Concurrent analyses per process |          4 |
| Import-analysis source files    |      2,000 |
| Import graph edges              |     20,000 |
| Stored reports per process      |         20 |
| Report TTL                      | 30 minutes |

Import analysis also has a 20 MiB source-text budget, defined in
`PROCESSING_LIMITS.maxImportSourceBytes`.

The endpoint's multipart parser operates on a request body already bounded to
the archive limit plus overhead; it is not an unlimited streaming parser. A
request can consume memory for the body, multipart representation, report,
and analysis structures. Four is a per-process request cap, not a deployment
global. Choose a Node.js host whose body, memory, and duration limits meet or
exceed the configured requirements; `maxDuration` cannot override provider
limits.

Reports are held in client memory for uninterrupted in-app navigation and in a
bounded process-local `Map` for direct route loads and refresh. The map expires
entries lazily after 30 minutes and evicts the oldest report when capacity is
reached. Process restarts clear it; multi-instance deployments do not share
reports. No persistence or authentication layer is present.

Git history is intentionally skipped. `.git` metadata is excluded from normal
file inventory and is not retained as history input to the analyzer.
