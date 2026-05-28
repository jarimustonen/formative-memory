# v0.6 decision: Codex harness compatibility not applicable to current deployment

Issue: `@codex-harness-compat` (epic `peculiarly-subdued-cherry`).
Date: 2026-05-28.
Decision: **Not applicable to the current Sylvia/Metka deployment.** Both
agents run a `deepseek` agent model on OpenClaw `2026.4.24`, which neither
selects the Codex harness nor even contains the v2026.5.18/v2026.5.22 Codex
changes this issue targets. Closed as `wontfix` (not-applicable), with a
re-verify dependency handed to `@production-rollout-v06` for the planned
v2026.5.26 upgrade. This is a "currently not exercised" determination, not a
claim that Codex support has no future value — see "Decision and re-open".

## The open question this resolves

The v0.6 static-analysis audit (`docs/v0.6/compat-audit.md`, "Open question")
could not determine from static analysis whether Sylvia or Metka run the
**Codex** harness or the default (PI) harness. The answer flips
`@codex-harness-compat` between "in scope" and "deferred". This document
records the live answer (config **and** runtime log + version probes).

## Environment mapping and versions (probed 2026-05-28)

Host `haapa`, podman. Mapping from `homebase:infra/openclaw/ACCOUNTS.md:229`
("**Sylvia** → openclaw-jari, **Metka** → openclaw-piialiisa") and
`infra/openclaw/README.md`.

| | Sylvia | Metka |
|---|---|---|
| Container | `openclaw-jari` | `openclaw-piialiisa` |
| Image | `ghcr.io/openclaw/openclaw:2026.4.24` | `ghcr.io/openclaw/openclaw:2026.4.24` |
| `openclaw --version` | `OpenClaw 2026.4.24` | `OpenClaw 2026.4.24` |

**The deployed version (2026.4.24) predates this issue's subject matter.**
The canonical session-key change (`openclaw#84954`, v2026.5.22) and
thread-level projection (v2026.5.18) are not present in 2026.4.24 — they only
arrive on the planned v2026.5.26 upgrade tracked by `@production-rollout-v06`.

## How the Codex harness gets selected

Harness selection is per-agent and driven by the **agent model provider**,
not by a standalone `harness:` config key. The gate is the same in both
relevant OpenClaw versions; only its location differs:

**Deployed — 2026.4.24** (Codex is a bundled extension). In
`extensions/codex/harness.ts` the harness `supports()` returns `true` only
when the run's provider is in its `providerIds` set (default `{"codex"}`,
lines 8, 26-33). Any other provider → not supported → the built-in PI harness
runs.

**Upgrade target — v2026.5.26** (harness-selection refactor present).
`src/agents/harness/policy.ts` `resolveAgentHarnessPolicy` (lines 38-51)
returns `runtime: "codex"` **only** when:
- `openAIProviderUsesCodexRuntimeByDefault` — provider is `openai` **and**
  uses the official `api.openai.com` base URL
  (`src/agents/openai-codex-routing.ts:41-46`), or
- `isOpenAICodexProvider` — provider is `openai-codex`
  (`openai-codex-routing.ts:37-39`).

Otherwise `runtime` is `"auto"` → PI.

Two cases at v2026.5.26 if no `codex` harness plugin is registered
(`src/agents/harness/selection.ts`):
- An **implicit** codex runtime (provider-derived) is demoted to PI
  (`applyAgentHarnessAvailabilityPolicy`, lines 84-96; selection reason
  `implicit_plugin_unavailable_pi`, line 170).
- An **explicit** codex runtime (e.g. an `openai-codex` provider or a
  `runtime: "codex"` override) is **not silently demoted** — it throws
  `MissingAgentHarnessError` (line 174).

Either way, hitting a *working* Codex harness requires both an
OpenAI/`openai-codex` agent provider **and** an available Codex harness. (At
2026.4.24 the bundled extension is present, so on that version the single
decisive condition is the provider.)

> Source inspected: local checkout `/Users/jari/Sources/openclaw`. The
> 2026.4.24 facts are read from `git show v2026.4.24:…`; the v2026.5.26 facts
> from `git show v2026.5.26:…`. The working checkout's own HEAD
> (`v2026.4.19-beta.2-…`) is not authoritative for either and was not used
> for the citations above.

## Live configuration (read 2026-05-28)

Both `~/.openclaw/openclaw.json` files share the decisive settings, and
**both define only `agents.defaults`** — there are no named-agent, per-agent,
or subagent `model`/`provider`/`runtime` overrides, and no model fallback
array:

| Setting | Sylvia | Metka |
|---|---|---|
| `agents.defaults.model.primary` | `deepseek/deepseek-v4-flash` | `deepseek/deepseek-v4-flash` |
| Other agent entries / fallback chain | none | none |
| `plugins.allow` | formative-memory, telegram, anthropic, deepseek | formative-memory, telegram, anthropic, deepseek |
| Provider plugins enabled (`plugins.entries`) | anthropic, deepseek (+ telegram, formative-memory) | anthropic, deepseek (+ telegram, formative-memory) |
| `openai` provider plugin | not enabled / not allowlisted | not enabled / not allowlisted |
| Codex harness in `plugins.allow` | no | no |
| `runtime`/harness override | none | none |

`openai` appears in each config **only** as the formative-memory *embedding*
provider (`text-embedding-3-small`). The embedding path never feeds
`resolveAgentHarnessPolicy` — it is unrelated to agent-harness selection.

Neither environment satisfies the Codex condition: the agent provider is
`deepseek`, not `openai`/`openai-codex`. Defence in depth: even if a model
were switched to OpenAI, the `openai` provider plugin is not enabled, so the
model would not resolve; and on v2026.5.26 an implicit codex runtime would
demote to PI for lack of a registered Codex harness plugin.

### Runtime observation

`podman logs openclaw-jari` shows recurring
`[codex/catalog] codex model discovery failed; using fallback catalog`. This
is the **bundled codex extension's background model-catalog refresh** failing
to reach OpenAI (no OpenAI auth/connectivity) and falling back — it is *not*
the Codex harness being selected to run the agent. The paired
`[agents/harness] agent harness selected` lines (info level) carry no Codex
indication; with a `deepseek` provider the selected harness is PI. (The
selected-harness id is only emitted at debug level, which is not enabled on
these hosts.)

## Plugin-side robustness (reduced blast radius, not a full proof)

If a future agent on these hosts switched to an OpenAI/Codex model, the
plugin is **less exposed** than a session-keyed plugin, but is **not proven
fully Codex-compatible**:

- The `associative-memory` context engine keys retrieval on memory **DB
  rows**, not on the host session key. In `src/index.ts`, `sessionKey` is
  used only in a cron-check log string (`src/index.ts:1320`); `sessionsDir`
  is used only for path resolution. So a canonical-session-key change cannot
  by itself orphan or misroute stored memories.
- **Risk surface located:** autoCapture does **not** read
  `before_agent_reply`'s `cleanedBody` (that string is only used for cron/
  system-event token matching, `src/index.ts:1323`). The real Codex-
  projection surface is the context engine's `afterTurn(params)`, which feeds
  `extractTurnContent(params.messages, params.prePromptMessageCount)` and
  `userTurnKey(params.messages)` (`src/context-engine.ts:550,576`).
  v2026.5.18 thread-level projection changes how turns are projected, i.e.
  the *message shape* these helpers parse — not just identity keys.
- **Contract test added.** `src/codex-projection-contract.test.ts` pins those
  helpers against the canonical `AgentMessage` shape that OpenClaw's own Codex
  projection reads (`extensions/codex/src/app-server/context-engine-projection.ts`,
  v2026.5.26): string-or-array `content`, text parts as `{type:"text",text}`,
  and `reasoning`/`toolCall`/`tool_result`/`image` parts ignored. The helpers
  extract user+assistant text correctly, honour `prePromptMessageCount`, and
  do not leak reasoning/tool payloads into captured memories. This is a
  *shape* contract derived from upstream source, **not** a live Codex run —
  the faithful end-to-end check is deferred to the v2026.5.26 rollout (see
  the dedicated follow-up issue and `@production-rollout-v06`).

To make config drift onto that untested path **loud rather than silent**, the
plugin now logs a one-time warning when `before_agent_reply` observes a
`modelProviderId` of `openai`/`openai-codex`/`codex`
(`src/index.ts`; test in `src/index.test.ts`). This is the only *automatic*
detector for the re-open conditions below.

## Decision and re-open

- `@codex-harness-compat` is **not applicable to the current Sylvia/Metka
  deployment** and is closed `wontfix`. The three scope checkboxes (canonical
  session-key recognizability, thread-level projection, session-entry
  helpers) require **no plugin work for the current deployment**, because the
  Codex path is unreachable and the deployed version predates the changes.
- This determination is config/version-based for *today*; it is **not** a
  permanent guarantee. A re-verify obligation is handed to
  `@production-rollout-v06`: when the host is upgraded to v2026.5.26,
  re-confirm (a) agent providers are still non-OpenAI and (b) no Codex
  harness plugin became bundled/registered, before relying on this decision.
- **v0.6 release note:** state that v0.6 has not been validated against the
  Codex harness path; operators selecting an OpenAI/Codex agent model should
  treat Codex compatibility as unvalidated.

### Re-open triggers

Re-open (or escalate to `@production-rollout-v06`) if **any** of these become
true on a host running this plugin:

- any effective agent/subagent/profile/workspace model — not just
  `agents.defaults.model.primary` — resolves to `openai` or `openai-codex`;
- any explicit `runtime: "codex"` / harness override appears;
- a Codex harness plugin is installed, bundled, allowlisted, or otherwise
  registered (this *alone* removes the implicit→PI demotion safety net);
- the `openai` provider plugin is enabled / allowlisted (makes a runtime
  `/model openai/…` switch viable);
- OpenClaw is upgraded and `src/agents/harness/*` or the bundled codex
  extension's selection logic changes, or the host begins applying
  canonical-session/thread projection outside the Codex harness.

The one-time `before_agent_reply` warning fires automatically on the first
turn that resolves to an OpenAI/Codex provider, surfacing several of these at
runtime without manual config auditing.
