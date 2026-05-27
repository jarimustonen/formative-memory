---
created: 2026-05-27
updated: 2026-05-27
type: epic
owner: jari
status: open
priority: high
---

# OpenClaw v2026.4.15–v2026.5.22 upstream adaptation

## Description

Track adaptation work for upstream OpenClaw releases v2026.4.15 → v2026.5.22 (~22 stable releases analyzed). Three high-impact areas require deliberate plugin changes.

## High-impact items

### 1. Embedding provider contract (v2026.5.22, openclaw#84947)

Upstream introduced an explicit contract for embedding provider plugins. The plugin's `MemoryEmbeddingProvider` consumption (via `getMemoryEmbeddingProvider` / `listMemoryEmbeddingProviders`) may need adaptation.

- [ ] Audit current embedding-provider integration against the new contract
- [ ] Adapt `MemoryEmbeddingProvider` consumption if signature changed
- [ ] Verify compatibility across all bundled providers (OpenAI, Ollama, LM Studio, Copilot)

### 2. Compaction safety timeouts (v2026.5.19, openclaw#84153 / openclaw#84083)

`before_compaction` / `after_compaction` hooks now have a default timeout. Plugin-owned context-engine compaction is also time-bounded. Long-running consolidation passes may be cut off mid-flight.

- [ ] Measure current `delegateCompactionToRuntime` synchronous-phase duration
- [ ] Verify `before_compaction` / `after_compaction` hook handlers complete well under default timeout
- [ ] Either split compaction into smaller chunks or configure an explicit longer timeout
- [ ] Add tests covering hook timeout behavior

### 3. Host capability requirements on registerContextEngine (v2026.5.22, openclaw#84994)

Context engines can now declare required host capabilities. Helps graceful degradation when an environment lacks (e.g.) an embedding provider.

- [ ] Declare required host capabilities in the plugin's `registerContextEngine()` call (likely: needs-embedding-provider, needs-llm-completion)
- [ ] Verify behavior when capabilities are missing — should degrade gracefully instead of failing at runtime

## Lower-impact follow-ups

### Plugin SDK adoption (v2026.5.12)

- [ ] Evaluate replacing the plugin's `src/llm-caller.ts` with the SDK's native LLM completion API (openclaw#64294). Could reduce maintenance burden.
- [ ] Adopt plugin-hook types now that they are exported as public API.

### Other watch items surfaced by analyses

- [ ] Asymmetric embedding input type adoption (v2026.4.26)
- [ ] `ContextEngine`-factory runtime context parameter (v2026.4.29)
- [ ] Mid-turn compaction precheck on maintain/compact paths (v2026.4.29)
- [ ] `compaction_start` / `compaction_end` event renames (v2026.4.20)
- [ ] `resolveApiKeyForProvider` fallback verification (v2026.4.22)
- [ ] Codex-harness compatibility: thread-level projection, canonical session key (v2026.5.18 / v2026.5.22)
- [ ] Session entry workflow helpers in session-lifecycle code (v2026.5.22)
- [ ] Context engine checkpoint reuse (v2026.5.12)

## Reference

Detailed per-release impact notes (private): `homebase:dev-support/formative-memory/openclaw/openclaw-releases/v2026.4.20.md` ... `v2026.5.22.md`.
