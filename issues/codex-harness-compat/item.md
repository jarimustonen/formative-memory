---
created: 2026-05-27
updated: 2026-05-28
type: task
assignee: jari
status: in-progress
priority: normal
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
commits:
- hash: '9830325'
  summary: record Codex harness as not-applicable for Sylvia/Metka
---

# Codex harness compatibility (session key, thread projection, entry helpers)

## Description

Verify and adapt the plugin for the Codex harness path, which underwent changes in v2026.5.18 and v2026.5.22.

## Scope

- [ ] Test plugin DB state is recognizable when Codex canonicalizes session keys (v2026.5.22, openclaw#84954)
- [ ] Verify thread-level projection works correctly (v2026.5.18)
- [ ] Use session entry workflow helpers in session-lifecycle code if relevant (v2026.5.22)

## Conditional

Only critical if Sylvia or Metka uses the Codex harness path. Confirm via openclaw-compat-audit before sinking time here — if neither environment hits this code, this can be deferred to a later milestone.

## Dependencies

- Blocked by: openclaw-compat-audit (need to confirm Sylvia/Metka use Codex)
