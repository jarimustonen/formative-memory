# v0.6 decision: Codex harness compatibility is not applicable

Issue: `@codex-harness-compat` (epic `peculiarly-subdued-cherry`).
Date: 2026-05-28.
Decision: **Not applicable** — neither production environment uses the
Codex harness path. Scope downgraded from "verify and adapt" to
"documented as not applicable" and closed.

## The open question this resolves

The v0.6 static-analysis audit (`docs/v0.6/compat-audit.md`, "Open
question") could not determine from static analysis whether Sylvia or
Metka run the **Codex** harness or the default (PI) harness. The answer
flips `@codex-harness-compat` between "in scope" and "deferred". This
document records the live-config answer.

## How the Codex harness gets selected (upstream logic)

Harness selection is per-agent and driven by the model provider, not by
a standalone `harness:` config key. In OpenClaw v2026.5.x
(`/Users/jari/Sources/openclaw`):

- `src/agents/harness/policy.ts` → `resolveAgentHarnessPolicy` returns
  `runtime: "codex"` **only** when the provider is OpenAI:
  - `openAIProviderUsesCodexRuntimeByDefault` — provider is `openai`
    **and** uses the official `api.openai.com` base URL, or
  - `isOpenAICodexProvider` — provider is `openai-codex`.
  Any other provider yields `runtime: "auto"` → PI harness.
- `src/agents/harness/selection.ts` →
  `applyAgentHarnessAvailabilityPolicy` further demotes an *implicit*
  `codex` runtime to PI when no `codex` harness plugin is registered
  (`implicit_plugin_unavailable_pi`).

So two independent conditions must both hold to hit the Codex path: an
OpenAI(-codex) agent provider **and** a registered `codex` harness
plugin.

## Live configuration (read 2026-05-28)

Host `haapa`, podman containers. Mapping from
`homebase:infra/openclaw/ACCOUNTS.md`:
**Sylvia → `openclaw-jari`**, **Metka → `openclaw-piialiisa`**.

Both `~/.openclaw/openclaw.json` files share the decisive settings:

| Setting | Sylvia (`openclaw-jari`) | Metka (`openclaw-piialiisa`) |
|---|---|---|
| `agents.defaults.model.primary` | `deepseek/deepseek-v4-flash` | `deepseek/deepseek-v4-flash` |
| Model fallback chain | none configured | none configured |
| `plugins.allow` | formative-memory, telegram, anthropic, deepseek | formative-memory, telegram, anthropic, deepseek |
| `codex` harness plugin | not installed | not installed |
| `runtime`/harness override | none | none |

`openai` appears in each config **only** as the formative-memory
*embedding* provider (`text-embedding-3-small`). The embedding path is
unrelated to agent-harness selection — it never feeds
`resolveAgentHarnessPolicy`.

Neither environment satisfies either Codex condition:
- Agent provider is `deepseek`, not `openai`/`openai-codex`.
- No `codex` harness plugin is in `plugins.allow`, so even an OpenAI
  fallback would demote to PI.

## Plugin-side robustness (independent of the above)

Even if a future agent on these hosts switched to an OpenAI/Codex model,
the plugin carries no session-identity coupling that the Codex changes
(`#84954` canonical session key, v2026.5.18 thread-level projection)
would break:

- The `associative-memory` context engine keys retrieval on memory **DB
  rows**, not on the host session key.
- In `src/index.ts`, `sessionKey` is used only in a cron-check log
  string (`src/index.ts:1320`); `sessionsDir` is used only for path
  resolution. No memory DB state is keyed on the host session key, so a
  canonical-session-key change or thread-level projection cannot orphan
  or misroute stored memories.

This matches the audit's reasoning that a session-keyed plugin would be
at risk here but ours is not.

## Decision and consequences

- `@codex-harness-compat` is **not applicable** to the current Sylvia
  and Metka deployments. Closed as `wontfix` (not-applicable), not
  deferred — the determination is config-based and definitive, not
  blocked on operator access.
- The three scope checkboxes (canonical session-key recognizability,
  thread-level projection, session-entry workflow helpers) require no
  plugin work: they are gated on the Codex path, which is unreachable
  here, and the plugin is harness-agnostic regardless.
- **Re-open trigger.** Revisit if either container's
  `agents.defaults.model.primary` (or any fallback entry) is switched to
  an `openai`/`openai-codex` model **and** a `codex` harness plugin is
  added to `plugins.allow`. At that point re-validate canonical
  session-key handling and thread projection against a live Codex boot.
