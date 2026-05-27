# v0.6 compat audit: plugin on OpenClaw v2026.5.26

Status: **static analysis only** — no live boot on Sylvia/Metka was
performed in this audit. Sylvia is the `haapa` host running OpenClaw
in a podman container under `/srv/storage/openclaw/jari/`; Metka is its
peer. Boot/runtime verification must still be done out-of-band (see
"Live verification" below).

Plugin version: `0.5.5` (current `main`)
Target OpenClaw: `v2026.5.26` (stable)
Previous baseline: `v2026.5.22`
Window covered: 1285 commits between `v2026.5.22..v2026.5.26`

## Method

This audit checks compatibility by static analysis only:

- Diff the SDK surfaces the plugin imports (`@openclaw/plugin-sdk`
  subpath exports) between v2026.5.22 and v2026.5.26.
- Inspect the type shape of each imported symbol at v2026.5.26 against
  the call sites in `src/index.ts`, `src/standalone-embedding.ts`, and
  `src/llm-caller.ts`.
- Cross-reference upstream commits in the window against the v0.6 sibling
  issues to validate (or revise) priority.

A real boot pass is the only way to catch (a) runtime registration
ordering changes, (b) deserialization mismatches in the DB layer, and
(c) host behavior changes that don't show up in type signatures
(e.g. compaction reinjection now being opt-in). See "Live verification"
below for the minimal procedure to close that gap.

## SDK imports — call-site compatibility

The plugin imports from three SDK subpaths:

1. `openclaw/plugin-sdk` — `OpenClawPluginApi`, `AnyAgentTool`, `OpenClawConfig`
2. `openclaw/plugin-sdk/memory-core-host-engine-embeddings` —
   `getMemoryEmbeddingProvider`, `listMemoryEmbeddingProviders`, type
   `MemoryEmbeddingProvider`
3. `openclaw/plugin-sdk/provider-auth-runtime` — `resolveApiKeyForProvider`

All three subpaths are still present in the v2026.5.26 root `package.json`
`exports` map (`./plugin-sdk/...`) and in `src/plugin-sdk/entrypoints.ts`.
No subpath we depend on was renamed or removed.

### `OpenClawPluginApi` (plugins/types.ts)

Diff v2026.5.22→v2026.5.26 on `src/plugins/types.ts` is **purely
additive**:

- New optional capability registrations (`registerTranscriptSourceProvider`).
- `PluginCommandContext.runtimeContext.llm` added (optional).
- `OpenClawPluginServiceContext.internalDiagnostics.emit/onEvent` gained
  an optional `privateData` parameter. Our `start(ctx)` ignores that
  field, so this is a no-op for us.
- `MigrationItemKind` gained `"auth"` — we don't consume this enum.

The surfaces we actually call — `registerTool`, `registerMemoryPromptSection`,
`registerContextEngine`, `registerCommand`, `registerHook`, `on`,
`registerService`, and the read-only `pluginConfig` / `config` /
`logger` / `resolvePath` properties — are unchanged.

### Hook payloads (`gateway:startup`, `before_agent_reply`)

`src/plugins/hook-types.ts` has **no diff** in the window. Both
`before_agent_reply`'s `(event, ctx) => PluginHookBeforeAgentReplyResult | void`
signature and `gateway:startup`'s event shape (containing `context.cron`
and `context.stateDir`) match what `src/index.ts` consumes.

### `MemoryEmbeddingProvider` (plugins/memory-embedding-providers.ts)

The only diff in the window is **additive**: a new optional
`local.contextSize?: number | "auto"` on `MemoryEmbeddingProviderCreateOptions`.
Our standalone providers (which never call `create()` — they construct
`MemoryEmbeddingProvider` directly) supply exactly the shape v2026.5.26
expects: `{ id, model, embedQuery, embedBatch }`. Optional fields we
don't set (`maxInputTokens`, `embedBatchInputs`, `close`,
`MemoryEmbeddingProviderCallOptions.signal`) remain optional.

Note: the **big** embedding-provider contract change (`#84947`) shipped
in v2026.5.22 — i.e. it is already in our previous baseline and is
already reflected in `src/index.ts` / `src/standalone-embedding.ts`.
The v2026.5.22→v2026.5.26 window does not re-break this contract.

### `resolveApiKeyForProvider`

`src/plugin-sdk/provider-auth-runtime.ts` retains the same exported
signature at v2026.5.26: `(params: { provider, cfg, agentDir }) =>
Promise<{ apiKey?: string; ... }>`. Our call sites in `index.ts` and
`standalone-embedding.ts` pass exactly these three fields and read only
`apiKey`. No change required.

## Host behavior changes in the window (functional, not type)

These are the v2026.5.22→v2026.5.26 commits the plugin actually has to
live with at runtime:

| Commit  | Subject                                              | Plugin impact |
|---------|------------------------------------------------------|---------------|
| `ab910f8` | `fix: make compaction reinjection opt-in`           | Host-side. Our context-engine `assemble()` is the path that injects memories — that path is unaffected. Active Memory's old "reinjection on compaction" behavior is now opt-in; this *reduces* the redundancy that the existing `activeMemoryEnabled` warning in `src/index.ts:973` addresses, so the warning may now over-state the risk but is not wrong. |
| `f0061ddc` | `fix(compaction): preserve partial summary on mid-chain chunk failure` | Improves host robustness; no plugin code to change. Strengthens the case that `@compaction-safety` is largely an upstream concern — see priority section. |
| `eb8f9b46` | `fix(codex): avoid native compaction on budget triggers` | Codex-only; no effect on Anthropic harness path. |
| `bcde7b13` | `fix(agents): handle preflight compaction no-op budgets` | Host. No plugin code to change. |
| `bf0228b5` | `fix(codex): project newer history on app-server resume` | Codex-only. Touches the canonical-session/thread-projection area that motivated `@codex-harness-compat`. |
| `c5530c79` | `perf: skip canonical session migration parses`     | Codex/session keys. Performance — no plugin behavior change. |
| `82dae95c` | `fix: preserve config and hook contracts`           | Defensive; confirms hook payload shape we use is part of the maintained contract. |

## What works (high confidence, static analysis)

- **Plugin manifest loads.** `openclaw.plugin.json` activation surfaces
  (`onCommands`, `onCapabilities: ["tool", "hook"]`) and the
  `commandAliases` are unchanged from v2026.5.22 conventions.
- **Tool registration.** `api.registerTool(factory, { names })` — same
  shape, same `AnyAgentTool` parameters/execute contract.
- **Context engine registration.** `api.registerContextEngine(id, factory)` —
  shape unchanged.
- **Memory prompt section.** `api.registerMemoryPromptSection` is still
  exported via `plugin-sdk/index.ts` and `plugin-sdk/memory-host-core`,
  and the `{ availableTools }` argument shape is preserved (verified in
  `src/plugins/memory-state.test.ts`).
- **Service.** `api.registerService({ id, start(ctx) })` — `ctx` shape
  (`stateDir`, `workspaceDir`, `logger`) unchanged at our usage level.
- **Hook + system event path.** `api.on("before_agent_reply", …)` for
  cron-triggered consolidation and `api.registerHook("gateway:startup", …)`
  for cron reconciliation — both still wired, payloads unchanged.
- **Embedding provider resolution.** `listMemoryEmbeddingProviders()` +
  `getMemoryEmbeddingProvider(id)` + fall-through to standalone
  fetch-based providers continues to work; the adapter shape we read
  (`autoSelectPriority`, `defaultModel`, `create()`) is unchanged.
- **Auth resolution.** `resolveApiKeyForProvider` contract preserved.

Store → recall → consolidate happy path: based on the above, **no
type-level breakage is expected**. Runtime breakage from host behavior
shifts is judged low.

## What might break (medium confidence, needs live verification)

- **Codex harness session-key projection.** `bf0228b5` projects newer
  history on app-server resume, and `c5530c79` skips canonical session
  migration parses. If Sylvia/Metka run the Anthropic harness, this is
  not in scope. If either runs Codex, our context engine's session
  identity (it has none of its own — it keys on memory DB rows, not on
  the host's session key) is *safer* than a session-keyed plugin but
  the autoCapture path still consumes `cleanedBody` and may see a
  different turn-projection shape than before. **Action:** confirm
  Sylvia/Metka harness; see "Open question" below.
- **Compaction reinjection opt-in (`ab910f8`).** If a user has
  Active Memory enabled and previously relied on reinjection during
  compaction, the existing warning in `src/index.ts:971-981` may now
  be the *only* thing recommending a configuration change. The warning
  remains correct (Active Memory's sub-agent still over-injects), but
  the second-order effect (reinjection at compaction time) no longer
  applies by default. Not a breakage; a doc-accuracy item.
- **No live boot performed.** Any breakage that depends on the SQLite
  DB schema crossing an OpenClaw embedded-runtime version boundary, on
  podman volume mount semantics on `haapa`, or on a transient
  initialization race in cron registration cannot be ruled out from
  static analysis alone.

## What does not break (confirmed no-op)

- `MemoryEmbeddingProvider` shape — no breaking field added; our
  standalone providers continue to satisfy the type.
- `OpenClawConfig` — used opaquely; we never destructure unstable fields.
- `OpenClawPluginApi` — only additive changes.
- All hook payload shapes (`gateway:startup`, `before_agent_reply`).

## Mapping breakages to v0.6 sibling issues

| Risk surface                       | Existing issue                  | Action |
|------------------------------------|---------------------------------|--------|
| Embedding contract (type)          | `@embedding-provider-contract`  | **Lower from high → normal.** No new contract breakage in this window. Issue scope reduces to (a) wiring `contextEngineHostCapabilities` declaration from `#84994` (still open from v2026.5.22), and (b) the local-embedding worker safety fix `#85348`. Local-embedding-worker is not on our hot path (we use standalone fetch or registry adapters, not the local worker), so (b) is informational only. |
| Compaction safety                  | `@compaction-safety`            | **Lower from high → normal.** The big-piece work this issue was scoped for (chunk + AbortSignal + transaction rollback) was the *host's* problem and has now landed upstream (`f0061ddc`, `ab910f8`, `bcde7b13`). Plugin-side: ensure our consolidation cron does not race with host compaction. Keep as a defensive `@integration-test-harness` testcase rather than a feature. |
| Codex session keys / projection    | `@codex-harness-compat`         | **Conditional — depends on harness selection.** If neither Sylvia nor Metka runs Codex, defer out of v0.6. If either does, keep at `normal` and add `bf0228b5` + `c5530c79` to its reference list. |
| Context engine host capabilities   | `@context-engine-modernization` | **Confirm priority.** Still applies (host capability declaration from v2026.5.22 `#84994` is not yet wired). No change. |
| Production rollout                 | `@production-rollout-v06`       | **Confirm priority.** Add the "live boot" gap from this audit as the first step. |

No new issues need to be opened from this audit.

## Live verification — minimal procedure to close the gap

This audit cannot certify boot. The smallest passable check on Sylvia:

```bash
# On the operator workstation (with SSH access to haapa):
cd /Users/jari/Sources/formative-memory
pnpm build
homebase/dev-support/formative-memory/infra/deploy.sh --restart

# Then on the host:
ssh haapa 'podman logs --tail=200 openclaw-jari | grep -iE "formative-memory|memory-core|embedding|consolidation"'

# In an OpenClaw session, run:
#   memory_store{content:"compat audit ping", type:"observation"}
#   memory_search{query:"compat audit"}
#   /memory-sleep
# and verify each returns success.
```

If any of those steps fails, capture the stack trace and amend this
report's "What might break" section before merging v0.6.

## Open question (must be answered before priority changes commit)

**Does Sylvia and/or Metka use the Codex harness, or the Anthropic
direct harness?** The deploy script targets a generic OpenClaw container;
harness selection is per-agent in `openclaw.json`. The answer flips
`@codex-harness-compat` between "in scope" and "deferred". Static
analysis cannot determine this — needs `ssh haapa 'grep -i harness
/srv/storage/openclaw/jari/openclaw.json'` or equivalent.

## Conclusion

Static analysis finds **no breaking surface change** in
`v2026.5.22..v2026.5.26` for the SDK paths the plugin imports. The
plugin is expected to load and operate on v2026.5.26. Sibling-issue
priorities should be revised downward (see table above) pending the
one-line live boot check on Sylvia.
