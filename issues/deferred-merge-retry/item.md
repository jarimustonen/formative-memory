---
created: 2026-05-28
updated: 2026-12-26
type: improvement
assignee: jari
status: open
priority: normal
epic: peculiarly-subdued-cherry
labels: [v0.6]
---

# Deterministic retry of merges deferred by an aborted consolidation

## Description

## Context

Spun off from the `@compaction-safety` panel review (2026-05-28).

`runConsolidation` advances `last_consolidation_at` inside the pre-merge transaction (the idempotency fix that prevents double-decay). A consequence: when the async merge phase is cut short (host compaction/hook deadline → AbortSignal), the un-merged delta sources are NOT retried on the next run via the delta query — they only re-qualify when one of the pair is next *exposed* (retrieved).

## Problem

For heavy users whose nightly consolidation repeatedly hits the deadline, near-duplicate memories can accumulate and persist longer than intended. The current "self-healing on next exposure" is real but unbounded for cold/archival memories that are rarely retrieved. Silent quality drift — no error, no log.

## Possible direction (needs design)

Introduce a separate `last_merge_attempted_at` clock (distinct from the decay checkpoint) so aborted/deferred merges can be retried deterministically on the next run without re-applying decay. This is a data-model change: new state key, migration consideration, and a merge-delta query that combines two windows. Deserves its own plan.

## Decision deferred

The current trade-off (lost-merge < double-decay) is acceptable for v0.6. Revisit if production merge-rate telemetry shows starvation.

## Comments

### 2026-12-26T16:26:41Z · @agent

Still open in 0.6.0. Merging that fails because the language model is unavailable is now reported, but the pairs are likewise not queued for the next night.
