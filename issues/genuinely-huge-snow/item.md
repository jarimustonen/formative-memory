---
created: 2026-05-27
updated: 2026-05-27
type: improvement
assignee: jari
status: open
priority: normal
epic: peculiarly-subdued-cherry
---

# Align /memory-sleep with cron when LLM is unavailable

## Description

/memory-sleep hard-fails when no LLM is configured (src/index.ts:1024-1031). Cron consolidation degrades gracefully (runs decay/prune, skips merge). Align /memory-sleep to match: log a warning and call runConsolidation with mergeContentProducer: undefined when llmConfig is null. Then remove the special-case caveat from docs/architecture.md. Surfaced by LLM review (F5) of commit 62a0057 on context-engine-modernization.
