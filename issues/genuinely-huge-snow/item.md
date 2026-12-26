---
created: 2026-05-27
updated: 2026-12-26
type: improvement
assignee: jari
status: done
priority: normal
epic: peculiarly-subdued-cherry
closed: 2026-12-26
---

# Align /memory-sleep with cron when LLM is unavailable

## Description

/memory-sleep hard-fails when no LLM is configured (src/index.ts:1024-1031). Cron consolidation degrades gracefully (runs decay/prune, skips merge). Align /memory-sleep to match: log a warning and call runConsolidation with mergeContentProducer: undefined when llmConfig is null. Then remove the special-case caveat from docs/architecture.md. Surfaced by LLM review (F5) of commit 62a0057 on context-engine-modernization.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

Both paths share one function in 0.6.0. Without a working language model, /memory-sleep does everything except merging and says so.
