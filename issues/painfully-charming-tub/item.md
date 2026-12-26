---
created: 2026-05-27
updated: 2026-12-26
type: improvement
status: done
priority: normal
labels: [v0.6, follow-up]
epic: peculiarly-subdued-cherry
closed: 2026-12-26
---

# Bulk document embedding path for migration

## Description

After the asymmetric-input refactor, the internal `EmbeddingProvider` interface exposes only `embedQuery(text)` and `embedDocument(text)`. Document embedding routes through `provider.embedBatch([text])` — a single-item batch per store. For ordinary tool-call stores this is fine; for migration / bulk-import paths (`runMigration` and any future bulk loader) this becomes N round trips of 1-item batches when the upstream provider would happily embed all of them in one call.

## Scope

- [ ] Add `embedDocuments(texts: string[]): Promise<number[][]>` to the internal `EmbeddingProvider` interface.
- [ ] Wire it through to `provider.embedBatch(texts)` directly in `createWorkspace`.
- [ ] Add a `MemoryManager.storeBatch(memories[])` that chunks by provider batch limit and uses `embedDocuments`.
- [ ] Use the batch path in `runMigration`; keep single-store hot path unchanged.

## Background

Surfaced by /llm-review on the embedding-stack-modernization diff. Raised by all four reviewers as the missing performance escape hatch from the single-text interface split. Out of scope for the modernization issue (which focused on adopting asymmetric input, not refactoring migration), but a natural follow-up.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

Imports store text first, and the backfill embeds it in batches of 32.
