# 60–90 second Sleuth walkthrough

**0:00–0:10 — Introduce the investigation.** Open Sleuth and say: “Every
codebase has a story. Sleuth inspects a ZIP locally and attaches evidence to
what it reports. It never runs uploaded scripts.”

**0:10–0:25 — Upload the example.** Use the synthetic Lantern Ledger archive.
Point out the explicit ZIP size limit and the private, temporary processing
model. Start analysis; explain that analysis is synchronous, so the interface
shows an indeterminate loading state rather than invented percentages.

**0:25–0:40 — Read the overview.** Show the TypeScript and Python extension
signals, package manifests, React/Express/Vite signals, and module statuses.
Clarify that framework signals indicate declarations/configuration, not proof
of runtime use.

**0:40–0:58 — Follow dependencies.** Select the catalog registry and show its
resolved internal relationships. Point out the external package references,
the unresolved legacy reader, and the cycle candidate. Mention that graph
metrics describe the full analysis even if the canvas caps rendering.

**0:58–1:12 — Open evidence.** In Forgotten work, filter or select a FIXME or
TODO item. Open the evidence detail to show the file path, line, and actual
comment excerpt behind the finding.

**1:12–1:25 — Close with the report.** Separate observed facts from possible
interpretations, then note that report storage is ephemeral and
process-local. No AI-generated narrative or Git history is presented.
