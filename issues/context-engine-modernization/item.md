---
created: 2026-05-27
updated: 2026-05-28
type: improvement
assignee: jari
status: done
priority: normal
epic: peculiarly-subdued-cherry
labels: [v0.6]
commits:
- hash: c829de7
  summary: adopt runtime ctx + declare host capabilities
- hash: 62a0057
  summary: apply review findings — fail-fast workspace, conditional capabilities
closed: 2026-05-28
---

# Context engine modernization (host capabilities, runtime context, checkpoint reuse)

## Description

Modernize the plugin's context engine code path against several upstream changes that all touch the same area.

## Scope

- [ ] Declare required host capabilities in registerContextEngine() (v2026.5.22, openclaw#84994) — likely needs-embedding-provider, needs-llm-completion
- [ ] Adopt ContextEngine factory runtime context parameter (v2026.4.29)
- [ ] Investigate context engine checkpoint reuse (v2026.5.12)
- [ ] Update to renamed compaction event names compaction_start / compaction_end (v2026.4.20)
- [ ] Verify graceful degradation when capabilities are missing

## Dependencies

- No upstream deps within v0.6 — can be developed in parallel with embedding-provider-contract / compaction-safety
- Lands before production-rollout-v06 for cleanliness, but not a strict blocker
