# Changelog

## 0.6.1 — 2026-12-27

### Fixed

- With several agents and no default, the memory went to whichever agent ran
  first after a restart, and the others got none. It now belongs to the agent in
  `agents.defaults.systemAgent`, else to `main`, else to the first one configured.

## 0.6.0 — 2026-12-26

Makes the plugin work on current OpenClaw. On hosts from 2026.10 on, 0.5.5 no
longer put memories into the prompt or captured conversations, and every
`memory_store` and `memory_search` failed.

**Before upgrading,** see [Upgrading from 0.5.5](README.md#upgrading-from-055).

### Changed

- Requires OpenClaw 2026.10.5 and Node.js 24.16 or newer.
- The context engine is now called `formative-memory`, like the plugin. A
  `plugins.slots.contextEngine` of `associative-memory` has to be changed.
- Nightly consolidation needs
  `plugins.entries.formative-memory.hooks.allowConversationAccess: true`, unless
  the host granted access when the plugin was installed.
- `requireEmbedding: false` now does what its description promised: search is
  keyword-only and no text is sent to an embedding provider. If you set it only
  to survive outages, remove it. Embeddings are no longer needed for storing.
- Fact extraction and merging use OpenClaw's utility model unless `llm.provider`
  is set. They no longer look for an Anthropic, OpenAI or Google key.
- `auto` tries OpenAI and Gemini before providers registered in OpenClaw.
- New Gemini databases use `gemini-embedding-001`.
- On a host with several agents, the memory belongs to the default agent.

### Added

- `/memory-status` shows whether semantic search works and what is waiting.
- `/memory-reembed` replaces all vectors, for changing the embedding model.
- Memories without a vector get one automatically, including those that older
  versions left without.
- A message after nightly consolidation when embeddings or merging keep failing.

### Fixed

- Recall and auto-capture work with the current context-engine contract.
- Embedding errors no longer prevent storing. The text is saved and found by
  keyword, and the tool result says that the vector is pending.
- Embeddings use an API key even when chat uses a subscription.
- Turns waiting for auto-capture survive restarts and model outages.
- Consolidation after a long pause no longer deletes memories. A gap of a month
  used to weaken every unmerged memory to the point of being pruned.
- Merged memories get a vector.
- Incognito sessions are not captured.
- `memory_feedback` counts. OpenClaw's tool calls were not recognised, and the
  short ids the agent sees did not match.
- `autoRecall: false` works.
- The notification levels `off`, `summary` and `detailed` are accepted in the
  configuration.
- `/memory-sleep` works without a language model and leaves out merging.
- `/memory-migrate` and `/memory-cleanup` look in the agent's workspace.
- The key of an unknown `llm.provider` is no longer sent to OpenAI.
