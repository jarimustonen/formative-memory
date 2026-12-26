---
created: 2026-05-28
updated: 2026-12-26
type: chore
status: done
priority: normal
related: ['@codex-harness-compat', '@production-rollout-v06']
labels:
- v0.6
- blocked-by:production-rollout-v06
closed: 2026-12-26
---

# Live Codex harness smoke test at v2026.5.26 upgrade

## Description

## Description

Faithful end-to-end validation of the formative-memory plugin under an actual OpenClaw **Codex** agent harness. This is the live counterpart to the static/contract coverage delivered by `@codex-harness-compat` (closed wontfix: the Codex path is unreachable in the current deployment, and the deployed 2026.4.24 predates the v2026.5.18/v2026.5.22 Codex changes). See `docs/v0.6/codex-applicability.md`.

## Why this is separate

`@codex-harness-compat` established that the Codex path cannot be reached on Sylvia/Metka today and added a *shape* contract test (`src/codex-projection-contract.test.ts`) derived from upstream source. It did **not** run the plugin against a real Codex host, because:
- the deployed (2026.4.24) and integration-pinned (2026.5.12) versions don't even contain the thread-projection change;
- a real Codex boot needs an `openai`/`openai-codex` agent provider + OpenAI credentials, which the v0.6 integration-test strategy deliberately keeps out of scope.

The only place a faithful check is possible is on the upgraded host, so it belongs with the v2026.5.26 rollout.

## Scope (run on a host at OpenClaw v2026.5.26)

- [ ] Configure a throwaway agent with an `openai`/`openai-codex` model so the Codex harness is actually selected (confirm via debug harness-selection log: selected harness id = `codex`).
- [ ] Verify the one-time warning in `src/index.ts` fires (`before_agent_reply` resolves provider openai/openai-codex).
- [ ] Drive `memory_store` → `memory_search` and confirm round-trip recall (score > 0.6).
- [ ] Trigger a real turn and confirm autoCapture extracts the user+assistant exchange (and does NOT capture reasoning/tool payloads) under live thread-level projection — i.e. that `afterTurn(params).messages` / `prePromptMessageCount` match the contract-test assumptions.
- [ ] Run `/memory-sleep` consolidation without error.
- [ ] Recall a pre-existing (pre-upgrade) memory to confirm the embedding-vector path survived.

## Trigger / dependency

Gated on the v2026.5.26 upgrade tracked by `@production-rollout-v06`. If that upgrade is deferred, this stays blocked. The runtime warning is the safety net until then.

## Comments

### 2026-12-26T16:26:41Z · @agent

Status at 0.6.0: the references above to docs/v0.6, the warning in src/index.ts and the contract test are gone. The host now hands finished turns to commitTurn() in the same form for every harness, and native Codex runs support context engines. Not yet seen on a real Codex run: recall in the prompt, memory tools, and capture without reasoning or tool payloads. The live trial of 0.6.0 is the chance to check it.

## Resolution

### 2026-12-26T16:49:38Z · @issuectl

Seen on a production host with 0.6.0 and a subscription-backed Codex model: memories were injected into the turn, memory_search returned hybrid results, and the finished turn was recorded and went through auto-capture without errors.
