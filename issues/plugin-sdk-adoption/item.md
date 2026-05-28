---
created: 2026-05-27
updated: 2026-05-28
type: improvement
assignee: jari
status: done
priority: normal
epic: peculiarly-subdued-cherry
labels: [v0.6]
commits:
- hash: 1bcac63
  summary: adopt plugin-sdk hook types; bump peer dep to 2026.5.12
- hash: 3a2da7a
  summary: revert runtime host floor bump (types are erased)
closed: 2026-05-28
---

# Adopt plugin-sdk native APIs (LLM completion, hook types, manifest descriptors)

## Description

Replace plugin-owned helpers with plugin-sdk natives now that they are stable public API. Reduces maintenance surface.

## Scope

- [ ] Evaluate replacing src/llm-caller.ts with plugin-sdk's native LLM completion API (v2026.5.12, openclaw#64294)
- [ ] Adopt plugin-hook types now exported as public API (v2026.5.12)
- [ ] Use plugin manifest activation/setup descriptors (v2026.4.11)
- [ ] Verify openclaw.plugin.json manifest coverage (v2026.4.12)
- [ ] Apply plugin command LLM auth binding fix if relevant (v2026.5.26, b9f6abf5e8)

## Dependencies

- No upstream deps; can be parallelized with #4 and #6
- Not a blocker for production-rollout but worth landing in v0.6 for code-cleanliness
