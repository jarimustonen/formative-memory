---
created: 2026-05-27
updated: 2026-05-28
type: task
assignee: jari
status: wontfix
priority: normal
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
commits:
- hash: '9830325'
  summary: record Codex harness as not-applicable for Sylvia/Metka
- hash: 80d5408
  summary: warn on Codex/OpenAI harness + harden applicability decision
- hash: 19f29a2
  summary: add Codex thread-projection shape contract test + file live-smoke follow-up
closed: 2026-05-28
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

## Decisions

### 2026-05-28T03:18:09Z · @agent-codex-compat

Closed wontfix (not-applicable to current deployment). Verified on haapa 2026-05-28: Sylvia (openclaw-jari) and Metka (openclaw-piialiisa) both run image ghcr.io/openclaw/openclaw:2026.4.24 with agent model deepseek/deepseek-v4-flash and no per-agent overrides; the openai provider plugin is not enabled and no Codex harness is allowlisted. The Codex harness selects only for openai/openai-codex agent providers, so it is unreachable here. 2026.4.24 also predates the v2026.5.18/v2026.5.22 Codex changes this issue targets. Rationale + re-open triggers in docs/v0.6/codex-applicability.md. Re-verify obligation handed to @production-rollout-v06 for the planned v2026.5.26 upgrade. Plugin now emits a one-time warning if a before_agent_reply turn ever resolves to an openai/openai-codex/codex provider (src/index.ts).
