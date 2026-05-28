---
created: 2026-05-27
updated: 2026-05-28
type: feature
assignee: jari
status: done
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
- blocks:production-rollout-v06
commits:
- hash: '07366e6'
  summary: abort-safe + crash-idempotent consolidation, deadline wiring, timings, regression tests
- hash: f1533f1
  summary: panel-review fixes — abort classification, GC-in-finally, clock-read-in-txn race, timeout guards, regression tests
- hash: 9da4785
  summary: re-review fix — surface GC failures except when masking a merge error
- hash: 018696f
  summary: fix pre-existing index.test.ts timeouts (mock slow SDK auth resolver) — unblocks full suite
closed: 2026-05-28
---

# Compaction safety & resilience (timeouts, AbortSignal, rollback)

## Description

OpenClaw v2026.5.19 (openclaw#84153 + openclaw#84083) introduced default timeouts for compaction hooks and plugin-owned context-engine compaction. The plugin's nightly consolidation may exceed these and be cut off mid-flight, leaving DB state inconsistent.

## Scope

- [ ] Measure delegateCompactionToRuntime synchronous-phase duration on representative data sets
- [ ] Measure before_compaction / after_compaction hook completion times (if plugin registers these — currently grep shows no listeners; verify)
- [ ] Decide: split compaction into smaller chunks, or configure explicit longer timeout via agents.defaults.compaction.timeoutSeconds
- [ ] Add AbortSignal support to delegateCompactionToRuntime paths
- [ ] Add transaction-rollback / idempotency for partial completion
- [ ] Add tests covering timeout / abort behavior

## Risk

Highest silent-failure risk in the v0.6 milestone — a DB left half-consolidated may not surface in logs but corrupts memory state over time.

## Dependencies

- Blocked by: openclaw-compat-audit
- Blocks: production-rollout-v06
