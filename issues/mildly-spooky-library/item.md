---
created: 2026-05-27
updated: 2026-12-26
type: improvement
status: obsolete
priority: normal
labels: [v0.6, follow-up]
epic: peculiarly-subdued-cherry
closed: 2026-12-26
---

# Embedding identity fingerprint covers asymmetric input types

## Description

The DB pins `embedding_provider_id` + `embedding_model` to prevent silent vector-space drift across runs, but the new asymmetric input wiring (queryInputType/documentInputType, plus the Gemini RETRIEVAL_DOCUMENT default) also affects the vector space — and is not part of the identity guard.

Two ways an existing DB can silently mix vector spaces:

1. **Gemini taskType rollout.** Pre-asymmetric Gemini DBs were indexed without taskType. After `embedding-stack-modernization`, new documents are indexed with RETRIEVAL_DOCUMENT. The DB still says only `gemini/text-embedding-004`.
2. **Asymmetric config drift.** A user sets `documentInputType: "document"` for Voyage/Cohere, stores N memories, later removes or changes the field. Future stores land in a different sub-space; old documents become harder to retrieve. No guard fires.

## Scope

- [ ] Persist `embedding_query_input_type` and `embedding_document_input_type` to DB state (or a combined fingerprint).
- [ ] On resolve, compare current effective values against persisted values; throw on mismatch with a clear re-embed hint.
- [ ] Decide compatibility behavior for legacy Gemini DBs: force re-embed, or grandfather them in via a compatibility flag stored alongside identity.
- [ ] Tests for each mismatch path.

## Background

Surfaced by /llm-review on the embedding-stack-modernization diff. Flagged by gpt-5.5 and claude-opus-4-7 as the highest-impact issue that couldn't be fixed in-scope without affecting existing DBs.

## Resolution

### 2026-12-26T16:26:41Z · @issuectl

queryInputType and documentInputType could never be set, because the manifest rejected them, and are removed. Gemini's text-embedding-004, the model with untagged vectors, is retired; such databases need /memory-reembed anyway. Vectors of another length than the current provider's are replaced by the backfill.
