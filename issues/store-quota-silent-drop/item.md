---
created: 2026-06-04
updated: 2026-12-26
type: bug
status: fixed
priority: normal
closed: 2026-12-26
---

# Silent data loss when embedding provider errors during store/autoCapture

## Description

Sister bug to [[recall-quota-silent-empty]]. The recall-side silent failure
is now fixed; the store side still has the same class of problem on two
paths:

1. **`MemoryManager.store()`** (`src/memory-manager.ts`) currently
   **rethrows** any non-circuit/non-timeout embedding error. That means a
   quota / auth error from `embedDocument` during a `memory_store` tool
   call surfaces to the agent as a hard tool error — visible, but the
   memory is never written. The model's "I'll remember that" promise
   becomes a lie.
2. **`extractAndStoreMemories` in `context-engine.ts`** auto-capture path
   currently catches per-fact errors with only `logger.warn(...)`. A
   prolonged provider outage silently drops every fact the model decided
   was worth remembering, with no signal to the agent or the user.

Both paths should match the recall fix: store the memory without an
embedding (the FTS index alone is enough for retrieval; embeddings can
be backfilled later — the `EmbeddingCircuitOpenError` path already does
this), and surface a degraded signal that the agent can verbalize if
it matters.

## Design questions

- For the tool path: store-without-embedding + surface a "stored in
  degraded mode" warning, or keep the loud rethrow?
- For autoCapture: queue facts for retry once the provider recovers, or
  store immediately without embedding and backfill?
- Should the degraded signal here be the same `wasRecentlyDegraded`
  latch on `MemoryManager`, or a separate one? (Recall vs store are
  different "modes" the agent might want to know about independently.)

## Related

- [[recall-quota-silent-empty]] — recall-side fix that established the
  pattern (BM25 fallback + `lastDegradedAt` + degraded notice).
- [[moderately-gruesome-cork]] — broader FTS-only mode.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

store() saves the text whatever happens to the embedding, and the vector is added later. Auto-capture turns wait in the database until their facts are stored. memory_store reports a pending vector; /memory-status and the nightly message show a lasting problem.
