---
created: 2026-05-27
updated: 2026-05-28
type: improvement
assignee: jari
status: done
priority: normal
epic: peculiarly-subdued-cherry
labels:
- v0.6
- related:embedding-provider-contract
commits:
- hash: a854288
  summary: adopt asymmetric query/document embedding paths
- hash: 4dbafda
  summary: validate batch response + plumb asymmetric input to standalone
closed: 2026-05-28
---

# Embedding stack modernization (asymmetric input, local providers, resolution)

## Description

Beyond just adapting the contract (#embedding-provider-contract), use the upgraded embedding stack better.

## Scope

- [ ] Adopt asymmetric embedding input type for query vs. document (v2026.4.26)
- [ ] Test LM Studio embedding provider end-to-end (v2026.4.12)
- [ ] Test Ollama embedding adapter end-to-end (v2026.4.14)
- [ ] Verify embedding provider resolution in the new provider-plugin structure (v2026.4.20)

## Dependencies

- Related to embedding-provider-contract (same code area, but distinct: that one makes it not break; this one makes it use new capabilities)
- Not on the critical path for production-rollout
