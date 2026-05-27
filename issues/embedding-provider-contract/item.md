---
created: 2026-05-27
updated: 2026-05-27
type: feature
assignee: jari
status: open
priority: high
epic: peculiarly-subdued-cherry
labels:
- v0.6
- blocked-by:openclaw-compat-audit
- blocks:production-rollout-v06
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
