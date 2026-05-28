---
created: 2026-05-27
updated: 2026-05-28
type: feature
assignee: jari
status: done
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
- blocks:production-rollout-v06
commits:
- hash: f55314b
  summary: warn when pinned embedding provider unresolvable
- hash: b477ca3
  summary: compat-audit findings + local-select spinoff
- hash: 3f7d4d7
  summary: move pinned-provider diagnostic to resolution failure path
closed: 2026-05-28
---

# Adapt to new embedding provider contract (v2026.5.22 + worker-safety fix)

## Description

OpenClaw v2026.5.22 (openclaw#84947) introduced an explicit contract for embedding provider plugins. The plugin's MemoryEmbeddingProvider consumption may need adaptation. Includes the local embedding worker safety fix from v2026.5.23+ (openclaw#85348).

## Scope

- [ ] Audit current embedding-provider integration in src/index.ts and src/standalone-embedding.ts against the new contract
- [ ] Adapt MemoryEmbeddingProvider consumption if signature changed
- [ ] Verify compatibility across all bundled providers (OpenAI, Ollama, LM Studio, Copilot)
- [ ] Apply local-embedding worker safety fix (openclaw#85348) if relevant
- [ ] Smoke-test each provider end-to-end

## Why this is likely a blocker

If the contract change is breaking, the plugin will not start on v2026.5.26 — found and confirmed by openclaw-compat-audit.

## Dependencies

- Blocked by: openclaw-compat-audit
- Blocks: production-rollout-v06

## Comments

### 2026-05-28T03:13:31Z · @claude

Uusi jatkotoimi v2026.5.25:stä (release-tracker-refresh): openclaw#85704 lisäsi hostin memory-coreen silent vector-index degradation -suojan kun embedding provider on tilapäisesti poissa. Lisää scopeen: verifioi ettei pluginin oma embedding-fallback (src/standalone-embedding.ts, src/index.ts) tuota tyhjiä/epätäydellisiä embeddingejä eikä ole ristiriidassa hostin uuden fail-fast/degradation-käytöksen kanssa. Huom: plugin embeddaa omalla OpenAI/Gemini-polullaan, joten vaikutus on ehdollinen — suora vain jos plugin indeksoi hostin vektori-indeksin kautta.

## Decisions

### 2026-05-28T03:32:25Z · @jari

Outcome: #84947 (v2026.5.22) is ADDITIVE — it added a new parallel SDK subpath openclaw/plugin-sdk/embedding-providers (EmbeddingProvider/EmbeddingProviderAdapter). The path the plugin consumes (memory-core-host-engine-embeddings -> MemoryEmbeddingProvider, getMemoryEmbeddingProvider, listMemoryEmbeddingProviders) is UNCHANGED through v2026.5.26 (verified by diffing the type at #84947's parent vs v2026.5.26). No breaking adaptation required; build + full test suite (827) green. #85348 (local worker safety) is host-side and inherited transparently via adapter.create(); no bundled in-scope provider is transport:local, so N/A to plugin code. Shipped defensive hardening: latched orphaned-pinned-provider diagnostic on the resolution failure path (after /llm-review + /assess-findings). Spun off the local-transport auto-select decision as particularly-assorted-clam. Live-boot verification (audit Phases A-E on Sylvia/Metka) remains pending under the rollout gate, not this issue.
