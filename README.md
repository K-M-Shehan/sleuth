# Digital Archaeologist

A web-based repository investigation tool. Stage 1 establishes the Next.js
application foundation and the validated, UI-independent analysis contracts.
Repository upload and analysis features are not implemented yet.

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

## Analysis contracts

`src/lib/analysis/schema.ts` owns the Zod schemas and inferred TypeScript types.
`RepositorySnapshot` is the bounded, normalized input expected by future
analysis modules. Each module returns one `ModuleContribution` containing only
its own findings, evidence, and diagnostics. `AnalysisResult` stores those
contributions under `modules`; it does not duplicate them in aggregate arrays.
The first dependency graph is scoped to accurate JavaScript/TypeScript import
analysis; Git history is optional and may be reported as skipped when absent.

Finding IDs use `finding:<module>:<stable-token>` and evidence IDs use
`evidence:<module>:<stable-token>`. The schemas validate ownership and require
every finding to reference evidence from the same module. Facts and hypotheses
are separate variants; hypotheses require a confidence value.

`src/lib/analysis/limits.ts` defines the resource ceilings and deadlines for
future archive and analysis stages. The upload processor and enforcement are
intentionally out of scope for Stage 1.
