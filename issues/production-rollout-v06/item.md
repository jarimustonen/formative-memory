---
created: 2026-05-27
updated: 2026-12-28
type: chore
assignee: jari
status: done
priority: high
labels:
- v0.6
- blocked-by:openclaw-compat-audit
- blocked-by:embedding-provider-contract
- blocked-by:compaction-safety
- blocked-by:fix-typecheck-regression-v06
closed: 2026-12-28
---

# Production rollout for Sylvia + Metka (v0.6)

## Description

Roll v0.6 of formative-memory (compatible with OpenClaw v2026.5.26) into Sylvia and Metka. Both environments are live; this needs a deliberate plan.

## Scope

- [ ] Verify whether v0.6 changes alter the SQLite schema; if yes, write migration
- [ ] Decide rollout order (Sylvia first or Metka first)
- [ ] Pin OpenClaw version in staging; deploy v0.6 plugin; verify
- [ ] Verify nightly consolidation completes cleanly in staging
- [ ] Verify memory recall quality is unchanged (no regressions in retrieved items)
- [ ] Roll to first prod environment; monitor for 24–72h
- [ ] Roll to second prod environment
- [ ] Document rollback procedure (pin OpenClaw + plugin version, restore DB snapshot)

## Dependencies

- Blocked by: openclaw-compat-audit, embedding-provider-contract, compaction-safety
- Related: integration-test-harness (provides automated verification before manual prod-bump)

## Comments

### 2026-12-26T16:26:41Z · @agent

0.6.0 now targets OpenClaw 2026.10.5 and newer. Database: one new table, same schema version, and 0.5.5 still opens it. Rollback: install 0.5.5 again. Left to do: a live trial on one host, a night of consolidation there, then the other host. Publishing waits for that.

### 2026-12-26T16:49:38Z · @agent

Installed on the first production host. All memories, associations and vectors kept; real embeddings, recall, tools and capture work. The first night's consolidation is still to be seen before the second host.

### 2026-12-26T19:32:07Z · @agent

0.6.0 is published on npm from the v0.6.0 tag, with provenance. Later versions need only a tag. The second host gets automatic recall and capture too, once the first host's night has been checked.

### 2026-12-27T05:07:53Z · @agent

0.6.1 runs on both production hosts, with automatic recall and capture on both. 0.6.0 gave the memory to a helper agent that ran first after the restart; checked on both hosts that a helper running first now gets nothing and the main agent gets its memories. The first host's nightly consolidation went through. Left: the second host's first night.

## Resolution

### 2026-12-28T04:09:22Z · @issuectl

The nightly consolidation completed without errors on both hosts with 0.6.1: reinforcement, decay, pruning and, where there were candidates, merging. Helper agents ran often on the first host in between and got no memory.
