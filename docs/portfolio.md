# Sleuth portfolio copy

## One-line project description

Sleuth is a privacy-conscious repository investigation tool that turns a ZIP
archive into a deterministic, evidence-linked report on project structure,
unfinished work, and JavaScript/TypeScript dependencies.

## CV entry

- Built a full-stack TypeScript repository analyzer with bounded ZIP ingestion,
  normalized snapshots, Zod-validated module contracts, and partial-failure
  diagnostics.
- Implemented deterministic JavaScript/TypeScript import resolution and an
  interactive React Flow graph with explicit truncation disclosure and
  evidence-linked findings.
- Hardened upload handling with request and archive limits, cancellation,
  private temporary-file cleanup, and a bounded ephemeral report handoff;
  validated with Vitest and Playwright.

## GitHub repository description

Evidence-backed ZIP repository investigations: secure ingestion, deterministic
analysis, and an interactive dependency dashboard.

## Portfolio case study

Sleuth explores a deceptively tricky question: how can a web application give
useful insight into an unfamiliar codebase without running untrusted project
files or inventing explanations? The solution is a layered pipeline. ZIP
ingestion produces a normalized, bounded snapshot; small deterministic modules
contribute their own findings, evidence, and diagnostics; Zod validates the
shared contract; and the dashboard presents observed facts separately from
hypotheses.

The project emphasizes explicit resource ceilings and honest limitations.
JavaScript/TypeScript imports are resolved statically, while unsupported
languages remain visible as inventory signals. Large graphs are capped for
browser rendering, and the UI discloses the difference between the rendered
subset and full-report metrics. Reports remain ephemeral rather than adding a
database, account system, or job infrastructure to the MVP.

## Demonstration link

Use the included [`Lantern Ledger` ZIP](../public/lantern-ledger-demo.zip) with
the local application. The repository and its intentional analysis patterns
are documented in [`examples/lantern-ledger`](../examples/lantern-ledger).
