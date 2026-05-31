---
created: 2026-05-27
updated: 2026-05-31
type: chore
assignee: jari
status: open
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
- blocked-by:embedding-provider-contract
- blocked-by:compaction-safety
- blocked-by:fix-typecheck-regression-v06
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
