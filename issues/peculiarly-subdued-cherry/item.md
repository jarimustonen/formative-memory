---
created: 2026-05-27
updated: 2026-12-26
type: epic
owner: jari
status: obsolete
priority: high
labels: [v0.6]
closed: 2026-12-26
---

# OpenClaw upstream adaptation → v2026.5.26 (v0.6 milestone)

## Description

Parent epic for the v0.6 release of formative-memory, targeting OpenClaw stable **v2026.5.26**. Covers upstream changes from v2026.4.15 through v2026.5.26 (~26 stable releases analyzed).

Work is split across nine child issues with explicit dependencies (see graph below). This epic does not have its own checkboxes — track progress in the children.

## Milestone: v0.6

All child issues carry the `v0.6` label. Dependency edges are encoded via `blocked-by:<slug>` and `blocks:<slug>` labels for CLI-queryability (`issuectl ls -l blocked-by:openclaw-compat-audit`).

## Child issues

### Gate

- **`@openclaw-compat-audit`** (task, high) — does the plugin even load on v2026.5.26 in Sylvia + Metka environments? Outcomes here decide priorities for the rest.

### Critical path (blocked by the gate)

- **`@embedding-provider-contract`** (feature, high) — adapt to the new embedding-provider contract (v2026.5.22 openclaw#84947) + local-embedding worker safety fix (v2026.5.23+ openclaw#85348).
- **`@compaction-safety`** (feature, high) — measure + chunk + AbortSignal + transaction-rollback for compaction (v2026.5.19 openclaw#84153 / openclaw#84083). The biggest single piece of work; highest silent-failure risk.
- **`@codex-harness-compat`** (task, normal) — canonical session key + thread-level projection (v2026.5.18 / v2026.5.22). Only critical if Sylvia/Metka uses the Codex path; the audit confirms.

### Parallel (no dependencies)

- **`@context-engine-modernization`** (improvement, normal) — host capabilities, runtime context, checkpoint reuse, compaction event renames.
- **`@plugin-sdk-adoption`** (improvement, normal) — native LLM completion API, hook types, manifest descriptors, plugin command LLM auth fix.
- **`@embedding-stack-modernization`** (improvement, normal) — asymmetric input, LM Studio + Ollama testing, provider resolution.
- **`@integration-test-harness`** (chore, high) — first automated tests against OpenClaw host; foundation for safe merges of the critical-path items.

### Wrap-up

- **`@production-rollout-v06`** (chore, high) — Sylvia + Metka deployment with staging verification and rollback procedure. Blocked by `openclaw-compat-audit`, `embedding-provider-contract`, `compaction-safety`.

### Housekeeping (independent)

- **`@release-tracker-refresh`** (chore, normal) — bring the homebase OpenClaw release tracker up to v2026.5.26 and reset the beta/alpha frontier.

## Dependency graph

```
                        @openclaw-compat-audit (GATE)
                              │
            ┌─────────────────┼─────────────────┐
            ▼                 ▼                 ▼
@embedding-provider-     @compaction-      @codex-harness-
   contract                safety              compat
            │                 │
            └────────┬────────┘
                     ▼
            @production-rollout-v06
                     ▲
                     │ (recommended foundation)
            @integration-test-harness

Parallel, no deps:
  @context-engine-modernization
  @plugin-sdk-adoption
  @embedding-stack-modernization
  @release-tracker-refresh
```

## History

This epic supersedes the earlier scope (v2026.4.15–v2026.5.22) by extending the target to v2026.5.26 and decomposing the work into child issues. The original three high-impact items map directly to `@embedding-provider-contract`, `@compaction-safety`, and the host-capability portion of `@context-engine-modernization`. The original "Lower-impact follow-ups" list is split across `@context-engine-modernization`, `@plugin-sdk-adoption`, `@embedding-stack-modernization`, and `@codex-harness-compat`.

## Reference

- Detailed per-release impact notes (private): `homebase:dev-support/formative-memory/openclaw/openclaw-releases/v2026.4.20.md` ... `v2026.5.22.md`. Refresh through v2026.5.26 tracked by `@release-tracker-refresh`.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

Targeted OpenClaw 2026.5.26, which 0.6.0 no longer supports. The children are closed, or stay open on their own.
