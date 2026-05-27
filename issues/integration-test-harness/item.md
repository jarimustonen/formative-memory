---
created: 2026-05-27
updated: 2026-05-27
type: chore
assignee: jari
status: done
priority: high
epic: peculiarly-subdued-cherry
labels: [v0.6]
commits:
- hash: 5274fe1
  summary: integration test harness w/ smoke + happy-path + provider-matrix
- hash: 7171db3
  summary: apply panel-recommended fixes (hard preconditions, registerService capture, positive consolidation assertion)
closed: 2026-05-27
---

# Integration test harness against OpenClaw host

## Description

Plugin currently has no integration tests against the OpenClaw host. Every v0.6 porting change is therefore a production risk for Sylvia and Metka. Build a minimal harness now so subsequent merges have automated verification.

## Scope

- [ ] Decide testing strategy (real OpenClaw boot vs. fake host vs. recorded fixtures)
- [ ] Implement smoke test: plugin loads on pinned OpenClaw version
- [ ] Implement happy-path test: store → recall → consolidate cycle
- [ ] Add provider-matrix tests (at minimum OpenAI + one local provider)
- [ ] Wire to CI

## Dependencies

- No upstream deps; can start immediately in parallel with openclaw-compat-audit
- Should land before production-rollout-v06 so the rollout gets automated regression coverage
- Will pay dividends for embedding-provider-contract and compaction-safety verification
