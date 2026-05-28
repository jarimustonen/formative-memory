# OpenClaw Associative Memory Plugin

OpenClaw plugin implementing a biologically-inspired associative memory system. Standalone repo; installs as an OpenClaw extension.

## Issue tracking

Issues live in `issues/` and are managed with [`issuectl`](https://github.com/jarimustonen/issuectl). Use the `/issue` skill or `issuectl list` from the CLI. See `.issuectl/AGENTS.md` for policy.

## Gitignored directories

- `history/` — agent scratchpad and ephemeral planning docs (not tracked)

## Versioning / openclaw SDK compat

`package.json` has four distinct openclaw version fields. They are NOT
interchangeable — bumping them together when you only need one causes
needless breaking changes for downstream hosts:

- `devDependencies.openclaw` — version installed for local typecheck/build.
- `openclaw.build.openclawVersion` — built-with marker, mostly metadata.
- `peerDependencies.openclaw` — minimum host package version consumers may
  install with.
- `openclaw.compat.pluginApi` — minimum **runtime** host API the plugin
  requires; the host rejects loading if its API is older.

Type-only imports (`import type { ... } from "openclaw/plugin-sdk/types"`)
are erased at compile time and produce no runtime reference. They only
require bumping the **dev** fields, never `peerDependencies` or
`compat.pluginApi`. Verify with `grep -l "openclaw/plugin-sdk/<subpath>" dist/*.js`
after `pnpm build` — no match means the import is dev-only.

## Documentation

- `docs/architecture.md` — system architecture overview
- `docs/how-memory-works.md` — how the memory system works
- `docs/glossary.md` — terminology reference
- `docs/openclaw-memory-coexistence.md` — comparison and coexistence with OpenClaw built-in memory
- `docs/v0.6/compat-audit.md` — v0.6 milestone gate: static-analysis compat audit for OpenClaw v2026.5.26 (live boot still pending)
- `docs/v0.6/codex-applicability.md` — v0.6 decision: Codex harness path is not applicable to Sylvia/Metka (both run deepseek, no codex harness plugin)
- `docs/integration-test-strategy.md` — integration test harness strategy + pin-bump checklist

## Conventions

- **Workspace `"."` placeholder** — `getWorkspace(".")` in `src/index.ts` means "no preference" and aliases to whatever directory was already bound by an earlier caller. Commands and ctx-less factory invocations rely on this. If you add a new caller that needs a specific workspace path, pass it through — don't hardcode a different default string, or the fail-fast mismatch check in `getWorkspace` will reject legitimate caller combinations.
