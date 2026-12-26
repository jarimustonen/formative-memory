# OpenClaw Associative Memory Plugin

OpenClaw plugin implementing a biologically-inspired associative memory system. Standalone repo; installs as an OpenClaw extension.

## Issue tracking

Issues live in `issues/` and are managed with [`issuectl`](https://github.com/jarimustonen/issuectl). Use the `/issue` skill or `issuectl list` from the CLI. See `.issuectl/AGENTS.md` for policy.

## Gitignored directories

- `history/` — agent scratchpad and ephemeral planning docs (not tracked)

## Versioning / openclaw SDK compat

`package.json` has four openclaw version fields with different meanings:

- `devDependencies.openclaw` — the version used for types and `pnpm test:host`.
- `openclaw.build.openclawVersion` — the same version, as metadata for hosts.
- `peerDependencies.openclaw` — oldest host package the plugin installs with.
- `openclaw.compat.pluginApi` — oldest host API; the host refuses to load the
  plugin if its own is older.

The first two move together with every update. The last two move only when the
plugin starts to need something older hosts lack, because each raise shuts
users out. CI runs the host test on both the pinned and the oldest version.
`docs/testing.md` has the steps for moving to a new OpenClaw.

Two host contracts fail silently, so check them after touching the integration:

- The context engine must declare `transcriptSemantics` and implement
  `commitTurn()`. Otherwise the host uses its own engine for the turn and only
  logs a line: no recall, no capture.
- `before_agent_reply` needs conversation access. Without it the scheduled
  consolidation never runs.

Embedding providers follow the generic contract: `getEmbeddingProvider()` from
`openclaw/plugin-sdk/embedding-providers`, with `embed(input)` and
`embedBatch(inputs)`. The older memory-specific one is gone from the host. That
subpath and `provider-auth-runtime` ship without types; ours are in
`src/openclaw-sdk.d.ts`.

## Documentation

- `docs/architecture.md` — system architecture overview
- `docs/how-memory-works.md` — how the memory system works
- `docs/glossary.md` — terminology reference
- `docs/openclaw-memory-coexistence.md` — comparison and coexistence with OpenClaw built-in memory
- `docs/testing.md` — what the test layers cover, and the OpenClaw update checklist
- `CHANGELOG.md` — what changed for users; add to it with the change itself

## Conventions

- **A failure must never look like an empty memory.** Whatever goes wrong with
  embeddings, `MemoryManager` stores the text and searches by keyword, and does
  not throw. The caller is told: the tool result, a notice in the prompt
  (`wasRecentlyDegraded`), `/memory-status`, and a message after the nightly run.
  The degraded signal lives on the manager and not in the circuit breaker,
  because one successful call resets the breaker while the last results may
  still have been incomplete.

- **The host builds a context engine per turn.** Anything that has to outlive a
  turn belongs to `MemoryWorkspace` or `TurnLedgers`, keyed by session.

- **Database changes are additive** as long as rollback to an earlier release is
  promised. 0.5.5 opens a 0.6 database because new tables are ignored and
  `SCHEMA_VERSION` did not change.
