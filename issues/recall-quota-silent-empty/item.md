---
created: 2026-06-04
updated: 2026-12-26
type: bug
status: fixed
priority: normal
commits:
- hash: 1da1611
  summary: 'fix(recall): BM25 fallback on any embedding error + degraded-mode notice'
- hash: 8c5c9d5
  summary: 'fix(recall): apply review fixes — degraded signal owned by manager, notice re-applied freshly'
closed: 2026-12-26
---

# Recall fails silently when embedding provider errors (quota exhausted)

## Description

When the embedding provider returns an unexpected error (e.g. OpenAI 429 quota
exhausted), `MemoryManager.search()` previously rethrew the error. The
`assemble()` path in `context-engine` caught it and silently returned an empty
recall, so the bot answered confidently "I have no memory of that" — a
false-negative — instead of falling back to keyword search or surfacing the
degraded mode.

Production case (2026-06-04): user asked about a packing list previously stored
in memory. Bot replied "Ei ole" because the embedding call hit a quota error
and recall short-circuited. Only after the user pushed back did the bot's
tool-call surface the underlying `memory_search` error.

## Fix

- `MemoryManager.search()` now catches **any** error from `embedQuery` (not
  only `EmbeddingCircuitOpenError` / `EmbeddingTimeoutError`) and falls back to
  BM25 instead of rethrowing. Unexpected errors are logged at `warn`.
- `EmbeddingCircuitBreaker.hasRecentFailure(windowMs)` exposes a
  recently-failed signal so the keyword-only-mode notice fires immediately on
  the first quota error (before the failureThreshold trips the breaker).
- `context-engine` wiring in `index.ts` uses both `isBm25Only()` and
  `hasRecentFailure(60_000)` to drive the "keyword-only mode" notice in the
  assembled prompt.

## Relation to [[moderately-gruesome-cork]]

`moderately-gruesome-cork` covers the broader FTS-only operating mode (no
embedding provider configured at all). This bug is narrower: even when an
embedding provider IS configured, transient provider errors must not turn
recall into a silent empty result. The fixes here strengthen the same
fallback path that issue depends on.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

Search falls back to keywords on any embedding error, and the prompt and the tool result say so.
