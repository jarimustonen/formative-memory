# v0.6 compat audit: plugin on OpenClaw v2026.5.26

Status: **static analysis only** — no live boot on Sylvia/Metka was
performed in this audit. Sylvia is the `haapa` host running OpenClaw
in a podman container under `/srv/storage/openclaw/jari/`; Metka is its
peer. Boot/runtime verification must still be done out-of-band (see
"Live verification" below).

> **Reading guide.** This document is the static-analysis half of the
> v0.6 gate. Every priority recommendation in this audit is **proposed,
> contingent on the live boot check in "Live verification" passing**.
> Do not commit downstream priority changes from this audit alone.

Plugin version: `0.5.5` (current `main`)
Target OpenClaw: `v2026.5.26` (stable)
Previous baseline: `v2026.5.22`
Window covered: 1285 commits between `v2026.5.22..v2026.5.26`

## Method

This audit checks compatibility by static analysis only:

1. **Subpath exports.** For each `openclaw/plugin-sdk/*` subpath the
   plugin imports, confirm it is still listed in v2026.5.26's
   root `package.json` `exports` map and in
   `src/plugin-sdk/entrypoints.ts`.
2. **Type-shape diff.** Diff each imported symbol's TypeScript
   declaration at v2026.5.22 against v2026.5.26 (typically in
   `src/plugins/types.ts`, `src/plugins/hook-types.ts`,
   `src/plugins/memory-embedding-providers.ts`,
   `src/plugin-sdk/provider-auth-runtime.ts`).
3. **Commit-by-keyword sweep.** Filter the 1285 commits between
   `v2026.5.22..v2026.5.26` by the subjects matching
   `compaction|canonical|session.key|codex|context.engine|context.assemble|embedding|plugin-sdk|hook|registerService`,
   then read each resulting commit's subject (and, for any commit
   whose subject looked plugin-adjacent, its full message).
4. **Cross-reference** the surviving commits against the v0.6 sibling
   issues' scope to validate (or revise) their priority.

This methodology cannot catch:
- Runtime registration ordering changes between plugins.
- Deserialization or schema mismatches in the SQLite DB layer.
- Semantic changes in callbacks that keep the same TypeScript
  signature (e.g. payload field with same type but different content).
- Host code that started calling previously-optional methods
  unguarded.
- Performance regressions on `before_agent_reply`'s hot path.

The "Live verification" section below lists the minimum runtime checks
required to close those gaps before the priority recommendations in this
document can be acted upon.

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
| `ab910f8` | `fix: make compaction reinjection opt-in`           | **About AGENTS.md section reinjection** (verified by reading the commit message: "Make post-compaction AGENTS.md reinjection explicit opt-in for configured sections"), **not** memory-content reinjection. Our plugin does not inject content via AGENTS.md sections — its memories flow through `registerContextEngine` / `assemble()` and the `memory_*` tools. No plugin code affected. The existing `activeMemoryEnabled` warning in `src/index.ts:973` is about a different concern (Active Memory's sub-agent over-injecting via our tools) and is independent of this commit. |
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
- **Compaction reinjection opt-in (`ab910f8`).** See the table above
  — the commit is about AGENTS.md section reinjection, not memory
  content. Our plugin does not surface content through AGENTS.md
  sections, so the change is a no-op for the formative-memory hot path.
  Documented here only because the subject line is easy to misread.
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

All recommendations below are **proposed, contingent on the live boot
check passing**. Do not commit any priority change to issuectl until
the live verification section closes out cleanly.

| Risk surface                       | Existing issue                  | Proposed action (pending live boot) |
|------------------------------------|---------------------------------|--------|
| Embedding contract (type)          | `@embedding-provider-contract`  | **Confirmed: no breaking adaptation required.** `#84947` (v2026.5.22) is *additive* — it added a new parallel SDK subpath `openclaw/plugin-sdk/embedding-providers` (`EmbeddingProvider`/`EmbeddingProviderAdapter`). The path the plugin consumes (`memory-core-host-engine-embeddings` → `MemoryEmbeddingProvider`, `getMemoryEmbeddingProvider`, `listMemoryEmbeddingProviders`) is unchanged through v2026.5.26 (verified by diffing the type at `#84947`'s parent vs `v2026.5.26`: identical except an unused additive `local.contextSize?`). `pnpm build` + full test suite green. The provider-ID stability assertion (below) was added as defensive hardening for production rollout. The unwired `contextEngineHostCapabilities` declaration from `#84994` remains separate work under `@context-engine-modernization`. **Caveat (not verified by this audit):** if the host *requires* the capability declaration to activate the context engine, the engine could be silently disabled even though the type contract is satisfied — confirm at live boot. |
| Compaction safety                  | `@compaction-safety`            | **Tentatively lower from high → normal.** The big-piece work this issue was scoped for (chunk + AbortSignal + transaction rollback) was the host's problem and has now landed upstream (`f0061ddc`, `bcde7b13`). **Caveat:** the plugin's consolidation cron and the host's compaction can still contend for the SQLite store. The host fixes do not protect us from `SQLITE_BUSY` if both touch the same DB concurrently. Keep at `high` until the integration test harness has a race-window testcase, or until live verification observes one consolidation cron tick during an active compaction window without errors. |
| Codex session keys / projection    | `@codex-harness-compat`         | **Investigate, do not yet defer.** `bf0228b5` is plainly Codex-only. `c5530c79` ("skip canonical session migration parses") touches canonical-session code; this audit could not prove from static analysis that canonical sessions are Codex-exclusive on the heartbeat code path. The plugin's `before_agent_reply` handler reads `cleanedBody` — same string type either way — so a shape change in canonical-session projection on the heartbeat path would not show up in the type diff. **Action:** trace whether `before_agent_reply` event construction can flow through canonical-session projection on a non-Codex harness, *then* decide defer vs. keep. |
| Context engine host capabilities   | `@context-engine-modernization` | **Confirm priority.** Still applies (host capability declaration from v2026.5.22 `#84994` is not yet wired). See also the caveat under `@embedding-provider-contract`. |
| Production rollout                 | `@production-rollout-v06`       | **Confirm priority.** Add the "Live verification" checklist below as the first phase of the rollout. Add an explicit rollback-path note (see "Open questions"). |

### New follow-ups proposed by this audit

This audit explicitly proposes two new tracker items (open if the live
boot confirms the broader audit conclusions):

- **Provider-ID stability assertion.** ✅ **Done (embedding-provider-contract).**
  The plugin pins `embedding_provider_id` and `embedding_model` to the
  DB on first successful resolution. When provider resolution *fails*
  and the pinned `id` is neither a host-registered adapter
  (`getMemoryEmbeddingProvider`) nor a standalone fallback
  (`isStandaloneProviderId` → openai/gemini), it now emits a
  latched (once-per-workspace) diagnostic; see the `catch` around
  `resolveEmbeddingProvider` in `createWorkspace`'s `getProvider`.
  Deliberately on the failure path, not eagerly: a host adapter may
  register slightly after first resolution (heartbeat/cron cold starts),
  so warning before an actual failure would be spurious. Non-fatal — the
  original error still propagates and recall degrades to BM25 when
  embeddings aren't required. v2026.5.22→v2026.5.26 keeps `openai`,
  `gemini`, `bedrock`, `deepinfra` adapter IDs unchanged, so this guards
  against future renames, not a current break.
- **Local-embedding-worker selection path.** ⏳ **Filed as spinoff.** Our
  `autoSelectStandaloneProvider` only iterates `["openai","gemini"]`,
  but `listMemoryEmbeddingProviders()` returns *all* registered
  adapters including local ones in `auto` mode. The auto-select loop
  in `resolveEmbeddingProvider` (index.ts:312-331) sorts by
  `autoSelectPriority` and could legitimately pick a registered local
  adapter on a host where one is installed. Either document that
  selection as a supported user choice (and inherit `#85348`'s local
  worker concerns), or actively exclude `transport === "local"` in
  auto mode. This is a genuine two-sided behavior decision (excluding
  local would break a local-only host), so it is tracked separately
  rather than bundled into the contract-adaptation change.

  **Note on `#85348` (local worker safety):** not applicable to plugin
  code. It hardens the host's in-process GGUF worker
  (`createLocalEmbeddingProvider`); the plugin never constructs local
  workers — it delegates to host adapters via `adapter.create()`, so it
  inherits the fix transparently. None of the bundled providers in
  scope (openai/ollama/lmstudio/gemini) declare `transport: "local"`.

## Live verification — required to close the gap

This audit cannot certify boot. The procedure below is the minimum
needed before the priority recommendations in the mapping table can
be committed.

### Phase A — Pre-flight on the build host

```bash
cd /Users/jari/Sources/formative-memory
pnpm install
pnpm tsgo           # type-check against the v2026.5.26 SDK types
pnpm test           # existing test suite
pnpm build
```

`pnpm tsgo` is the cheap proof that the SDK type surfaces we depend on
still resolve at v2026.5.26. A green run here is the floor; a red run
invalidates the static-analysis conclusions of this document.

### Phase B — Pre-upgrade snapshot on the target host

Before the new image is pulled, capture state from the live container:

```bash
ssh haapa 'podman exec openclaw-jari sh -c "openclaw --version || cat /opt/openclaw/package.json | head -3"'
ssh haapa 'podman exec openclaw-jari sqlite3 /srv/storage/openclaw/jari/memory/associative/memory.db \
  "SELECT key, value FROM kv_state WHERE key IN (\"embedding_provider_id\",\"embedding_model\");"'
ssh haapa 'podman exec openclaw-jari node -e "
  const r = require(\"openclaw/plugin-sdk/memory-core-host-engine-embeddings\");
  console.log(JSON.stringify(r.listMemoryEmbeddingProviders().map(a => ({id:a.id,defaultModel:a.defaultModel,transport:a.transport}))));"'
ssh haapa 'podman exec openclaw-jari sh -c "stat -c %u:%g /srv/storage/openclaw/jari/memory/associative"'
```

Save the output. The DB-pinned `embedding_provider_id` from row 2 must
appear in the adapter list from row 3 — both before and after the
upgrade.

### Phase C — Upgrade and restart

```bash
homebase/dev-support/formative-memory/infra/deploy.sh --restart
ssh haapa 'podman inspect openclaw-jari --format "{{.Image}} {{.Created}}"'   # confirm new image was actually pulled
```

The deploy script can restart the existing container without pulling a
new image; the `podman inspect` step is what proves the host moved.

### Phase D — Post-upgrade invariants

Repeat the Phase B probes; assert:

1. **OpenClaw version** matches the v2026.5.26 target.
2. **Adapter ID set** still includes the value pinned in
   `embedding_provider_id`. If not — **stop**, do not proceed with the
   v0.6 priority changes; open a tracker item for an ID-migration map.
3. **UID/GID on `/srv/storage/openclaw/jari/memory/associative`**
   unchanged. If it changed, the SQLite file is likely still owned by
   the old uid and the new container cannot write.
4. **SDK exports resolve at runtime:**
   ```bash
   ssh haapa 'podman exec openclaw-jari node -e "
     const a = require(\"openclaw/plugin-sdk\");
     const b = require(\"openclaw/plugin-sdk/memory-core-host-engine-embeddings\");
     const c = require(\"openclaw/plugin-sdk/provider-auth-runtime\");
     console.log(typeof b.listMemoryEmbeddingProviders, typeof b.getMemoryEmbeddingProvider, typeof c.resolveApiKeyForProvider);"'
   ```
   All three must print `function`.
5. **Plugin registered.** `podman logs --tail=500 openclaw-jari | grep -iE "formative-memory|startup service started|registerContextEngine|reconcileCronJob"` must show the startup service line and the cron reconciliation.
6. **Cron registered exactly once.**
   ```bash
   ssh haapa 'podman exec openclaw-jari sh -c "cd /srv/storage/openclaw/jari && cat cron-jobs.json 2>/dev/null || true" \
     | grep -c "Associative Memory Consolidation"'
   ```
   Expected: `1`. Not `0` (cron service unavailable) and not `2`
   (`reconcileCronJob` duplicated under the new host).

### Phase E — End-to-end flow

In an interactive OpenClaw session against the upgraded host:

```text
memory_store{content:"compat audit ping for 2026-05-27 upgrade", type:"observation"}
memory_search{query:"compat audit ping"}     # must return the stored memory with score > 0.6
/memory-sleep                                  # must complete without error
```

Then, critically, **also recall a pre-existing memory written before
the upgrade** — pick one from the DB snapshot and search for a term
that should match. If recall now returns nothing for memories that
were retrievable yesterday, the upgrade has silently broken the
embedding-vector path.

### What to do if Phase D or E fails

Open a `v0.6-blocker:<symptom>` issue and amend this audit's "What
might break" section with the symptom, the failed step, and any
captured log/stacktrace. Do not commit the priority changes from the
mapping table until the blocker is closed.

### Container Node version (one-line follow-up)

The plugin uses `better-sqlite3` (a native module). If the v2026.5.26
image bumped the Node runtime, the plugin needs a native rebuild. Add
to the live check: `ssh haapa 'podman exec openclaw-jari node -v'`
both before and after the upgrade; if it changes, rerun `pnpm build`
with the new Node major.

### Version-skew and rollback

This audit does not attempt to certify the rollback path. For the
production-rollout-v06 issue: the plugin at v0.5.5 is known to work
against v2026.5.22 (current baseline) and is the intended rollback
target. v0.6 must not introduce any SDK call or subpath import that
did not exist in v2026.5.22, or the rollback path is blocked. State
the **minimum supported host version** explicitly in the v0.6 release
notes.

## Open question (must be answered before priority changes commit)

**Does Sylvia and/or Metka use the Codex harness, or the Anthropic
direct harness?** The deploy script targets a generic OpenClaw container;
harness selection is per-agent in `openclaw.json`. The answer flips
`@codex-harness-compat` between "in scope" and "deferred". Static
analysis cannot determine this — needs `ssh haapa 'grep -i harness
/srv/storage/openclaw/jari/openclaw.json'` or equivalent.

## Conclusion

Static analysis finds **no breaking surface change** in
`v2026.5.22..v2026.5.26` for the SDK type contracts the plugin
imports. Subject to the live-verification checklist above passing on
Sylvia, the plugin is expected to load and operate on v2026.5.26.

Sibling-issue priorities are **proposed** in the mapping table; they
do **not** take effect until Phases A–E close out cleanly. The two
proposed follow-up items (provider-ID stability assertion;
local-embedding-worker selection path) should be filed as new issues
once the rest of v0.6 is unblocked.
