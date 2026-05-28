---
created: 2026-05-28
updated: 2026-05-28
type: improvement
assignee: jari
status: open
priority: normal
epic: peculiarly-subdued-cherry
related: ['@embedding-provider-contract']
labels: [v0.6]
---

# Decide local-transport adapter handling in embedding auto-select

## Description

Spun off from embedding-provider-contract (per compat-audit follow-up).

In auto mode, resolveEmbeddingProvider (src/index.ts) iterates listMemoryEmbeddingProviders() sorted by autoSelectPriority and could pick a registered transport==local (in-process GGUF) adapter on a host where one is installed. The plugin then pins that identity to the DB. The standalone fetch fallback only serves openai/gemini (STANDALONE_PROVIDER_IDS), so a local pin has no standalone recovery path.

Decision needed (two-sided, hence not bundled into the contract-adaptation change):
- Option A: document local auto-selection as a supported user choice and inherit openclaw#85348's local-worker concerns (degradation/fallback now host-side).
- Option B: actively exclude transport==='local' from the auto-select loop. Risk: breaks a local-only host that set provider:'auto' with only a local adapter registered.

Context: openclaw#85348 (local worker safety) is host-side and already inherited transparently via adapter.create(); none of the bundled in-scope providers (openai/ollama/lmstudio/gemini) are transport:'local'. See docs/v0.6/compat-audit.md 'Local-embedding-worker selection path'.
