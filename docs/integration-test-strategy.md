# Integration Test Strategy

## Goal

Catch regressions where the plugin still loads and unit-tests pass, but the
**OpenClaw host contract** has shifted underneath us — a registration arity
change, a renamed hook surface, a memory-API tweak. Unit tests can't see those
because they mock the host. This harness does.

## Options considered

| Option | What it means | Verdict |
|---|---|---|
| **A. Real OpenClaw gateway boot** | Spawn the full `openclaw` CLI, install the plugin, drive it via the CLI/JSON-RPC surface. | **Rejected for v0.6.** Too slow, brittle, and pulls in transport/auth concerns we don't own. Revisit when we need end-to-end channel tests. |
| **B. Hand-rolled fake `OpenClawPluginApi`** | Stub every register* method with vi.fn() (what `src/index.test.ts` already does). | **Already covered** at the unit level. Doesn't catch SDK surface drift — the fake will silently accept renamed methods. Keep for unit tests, do not extend into integration. |
| **C. In-process boot via `capturePluginRegistration`** | Use `openclaw/plugin-sdk/testing#capturePluginRegistration`, which wires our plugin through the **real** OpenClaw `buildPluginApi` machinery and returns the resulting registrations. | **Chosen.** Real SDK types, real arity checks, real registration mode — but no transport, no gateway, no API keys. Fast (millisecond-range) and pinned to a known OpenClaw version. |
| **D. Recorded fixtures** | Replay JSON snapshots of host-plugin traffic. | **Out of scope.** No protocol stability guarantee from OpenClaw upstream; fixtures would rot faster than they catch bugs. |

## Chosen approach

Option **C** for all three layers:

1. **Smoke** — call `capturePluginRegistration` with our plugin. Assert the
   captured shape (tool names, command names, hook events, context-engine id).
   This is the **SDK-contract canary**: if upstream renames `registerCommand`
   or changes the tool factory signature, this fails immediately.
2. **Happy path** — same boot, then drive the captured tool factory through a
   realistic context (`workspaceDir`/`agentDir` in a tmpdir), run
   `memory_store` → `memory_search` → invoke the `memory-sleep` command's
   consolidation handler. Embedding + LLM calls are mocked deterministically so
   no network is touched.
3. **Provider matrix** — same boot, but vary the
   `openclaw/plugin-sdk/memory-core-host-engine-embeddings` mock to exercise
   (a) the registry path (OpenAI-shaped adapter) and (b) the standalone
   fallback path (registry empty, plugin falls back to its bundled provider
   factory). This catches drift in the embedding-provider contract that's
   highest-risk for v0.6.

## Constraints honored

- **Pinned host version**: `openclaw` dependency moves from `^2026.4.15` to an
  exact pin so harness behavior is reproducible. Bumping the pin is an
  explicit decision, not a `pnpm install` side effect.
- **No live API keys**: all embedding/LLM access mocked via `vi.mock`.
- **Local-dev scope**: no Sylvia/Metka access required. Production verification
  is handled separately in `production-rollout-v06`.

## Running

```bash
pnpm test:integration          # runs tests/integration/**/*.test.ts
pnpm test                      # unit tests only (src/**/*.test.ts)
pnpm test:all                  # both
```

CI: hooked into the existing `pnpm check && pnpm test:all` flow. No new CI
infrastructure needed — the harness runs in the same vitest container as the
unit suite.

## Extension points

Future tests should compose on `tests/integration/harness.ts`:

- `embedding-provider-contract` will add real-adapter mocks (Ollama, LM Studio)
  to the provider-matrix suite.
- `compaction-safety` will drive `context-engine.compact` through the captured
  engine factory.
- `production-rollout-v06` will run the smoke test against the canary
  OpenClaw version before flipping the rollout flag.
