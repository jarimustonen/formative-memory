# Compaction-safety: consolidation timing measurements

Companion notes for `@compaction-safety` (v0.6). Records the measurement
called for by the issue scope ("measure `delegateCompactionToRuntime`
synchronous-phase duration on representative data sets") and the
chunk-vs-longer-timeout decision that follows from it.

Date: 2026-05-28 · Node v26 · plugin 0.5.5 · `node:sqlite` `DatabaseSync`.

## What was actually on the timeout-risk path

`ContextEngine.compact()` (`src/context-engine.ts`) only calls
`delegateCompactionToRuntime(params)` — a thin hand-off to the host. The host
owns its own compaction timeout/abort (OpenClaw `compactWithSafetyTimeout`,
default 900 s, configurable via `agents.defaults.compaction.timeoutSeconds`),
which the v0.6 compat audit confirmed landed upstream (`f0061ddc`,
`bcde7b13`). So the plugin's `compact()` is **not** the long-pole.

The long-running, plugin-owned work is the **nightly consolidation cron**
(`runConsolidation`), which runs inside the host's `before_agent_reply`
heartbeat hook. It has two cost centres:

1. **Pre-merge synchronous transaction** — catch-up decay, reinforcement,
   decay, associations, temporal transitions, pruning, and the clock advance.
   All deterministic SQLite work in one `BEGIN IMMEDIATE` transaction. This is
   the "synchronous-phase duration" the issue asks about: while it runs it
   blocks the event loop (`node:sqlite` is synchronous).
2. **Async merge phase** — LLM-bound (`callLlm` per pair). This is the
   genuinely unbounded part; it is what the new `AbortSignal` deadline guards.

## Measured: pre-merge synchronous phase

`runConsolidation({ db })` with no merge producer (merge skipped), measured via
`result.timings.preMergeSyncMs`. Median of 3 runs, memories seeded with a mix
of strengths and near-duplicates, decay due on all rows (worst case):

| Memories | Pre-merge sync phase (median) |
|---------:|------------------------------:|
|      100 |   2 ms |
|    1 000 |  12 ms |
|    5 000 |  66 ms |
|   10 000 | 132 ms |

Roughly linear at ~13 µs/memory. Even a 10 k-memory store — well above any
current Sylvia/Metka working set — finishes the synchronous phase in ~0.13 s,
three-plus orders of magnitude under the host's 900 s compaction budget and
comfortably under the 30 s `before_compaction`/`after_compaction` void-hook
default. `getMergeSources`/`getMergeTargets` are additionally capped
(`maxCount` 500 / 1 000), so the candidate scan does not grow without bound.

## `before_compaction` / `after_compaction` listeners

Confirmed (grep) the plugin registers **no** `before_compaction` /
`after_compaction` hook listeners — only `before_agent_reply` (cron
consolidation + temporal) and `gateway:startup` (cron reconciliation). So the
30 s compaction-hook default does not apply to any plugin code. If such a
listener is ever added it must stay well under 30 s.

## Decision: explicit deadline + existing chunking, not a rewrite

We did **not** restructure consolidation into externally-chunked passes. The
synchronous phase is already small and bounded (table above + `maxCount`
caps), and the async merge phase is naturally incremental (per-pair, each in
its own transaction). Instead:

- **Self-imposed abort deadline.** Both consolidation entry points
  (`/memory-sleep` and the cron `before_agent_reply` handler) now pass
  `AbortSignal.timeout(resolveConsolidationTimeoutMs(config))`. This honors the
  operator-facing `agents.defaults.compaction.timeoutSeconds` (the issue's
  "explicit longer timeout" lever) and falls back to the host's 900 s default.
  The deadline makes the merge phase stop cleanly *before* the host races the
  hook out and our work would otherwise keep running unbounded with nothing
  awaiting it. See `src/abort.ts`.
- **Crash-safe clock advance (idempotency).** `last_consolidation_at` is now
  advanced *inside* the pre-merge transaction, atomically with decay. A
  process death or abort during the async merge phase therefore cannot cause
  the next run to re-apply catch-up decay (which would silently corrupt memory
  strengths over time). An aborted/contended run leaves the DB consistent and
  the next cron tick resumes cleanly. See `runConsolidation` in
  `src/consolidation.ts`.

## SQLite contention (the audit's open caveat)

The audit kept `@compaction-safety` at `high` partly on the SQLITE_BUSY risk:
the plugin's consolidation and the host's compaction can touch the same DB
concurrently. `node:sqlite` is synchronous, so true concurrent contention only
arises **cross-process** (the host runs in its own process) and cannot be
reproduced with in-process async tests. The relevant guarantees we *can* test
and have locked in:

- `PRAGMA busy_timeout = 5000` (`src/db.ts`) absorbs brief contention.
- When a writer holds the lock past that window, consolidation **fails
  gracefully** — the command/handler returns an error string instead of
  throwing, the pre-merge transaction rolls back atomically, the clock is not
  advanced, and stored memories are intact. The next run redoes the work with
  no double-decay. Covered by
  `tests/integration/consolidation-safety.test.ts`.

## Reproducing

The throwaway measurement script seeds N memories and reads
`result.timings.preMergeSyncMs`; numbers above are from Node v26 on the build
host. Re-measure if the decay/pruning step set changes materially or if the
`maxCount` caps are raised.
