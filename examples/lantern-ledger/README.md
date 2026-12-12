# Lantern Ledger

Lantern Ledger is an original synthetic project for demonstrating Sleuth. It
models a small archive team's early effort to index handwritten field records
and make them searchable across a web desk, an intake service, and a metadata
tool.

The project is intentionally incomplete in a few realistic places:

- The web desk and intake service share catalog and search modules.
- The catalog registry and normalizer import from one another, creating a
  circular dependency candidate.
- Several modules depend on the catalog registry, making it a highly
  connected module in the static graph.
- The intake service refers to a missing legacy archive reader.
- Source comments include TODO, FIXME, HACK, and BUG markers.
- `package.json` and `requirements.txt` provide JavaScript and Python
  dependency-manifest examples; a Vite config and React/Express declarations
  provide framework signals.

All source and sample records are fictional and written for this demonstration.
There are no credentials, private data, or scripts to execute. The repository
is evidence for Sleuth to inspect, not a runnable application.
