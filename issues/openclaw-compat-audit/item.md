---
created: 2026-05-27
updated: 2026-05-28
type: task
assignee: jari
status: done
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocks:embedding-provider-contract
- blocks:compaction-safety
- blocks:codex-harness-compat
- blocks:production-rollout-v06
commits:
- hash: 436ad98
  summary: add static-analysis compat audit for v2026.5.26
- hash: 268247a
  summary: tighten audit per llm-review (conditional priorities, expanded live verification)
- hash: e51259d
  summary: link compat audit from AGENTS.md
closed: 2026-05-28
---

# Compat audit: plugin on OpenClaw v2026.5.26 (Sylvia + Metka)

## Description

Verify whether the formative-memory plugin loads and operates on OpenClaw v2026.5.26 in both Sylvia and Metka production-equivalent environments. This is the gate for all other v0.6 work — outcomes here decide priorities for embedding-provider-contract, compaction-safety, and codex-harness-compat.

## Scope

- [ ] Install OpenClaw v2026.5.26 in a Sylvia-like environment
- [ ] Install OpenClaw v2026.5.26 in a Metka-like environment
- [ ] Boot the plugin; record load-time errors
- [ ] Run store → recall → consolidate happy path; record runtime errors
- [ ] List concrete breakages observed (with stack traces / logs)
- [ ] For each breakage: map to one of the existing v0.6 child issues, or open a new one

## Success criteria

- A short written report (in repo, not homebase) listing what works, what breaks, and the breakage-to-issue mapping.
- All v0.6 child issues have their priority confirmed or adjusted based on findings.

## Dependencies

- Blocks: embedding-provider-contract, compaction-safety, codex-harness-compat, production-rollout-v06
