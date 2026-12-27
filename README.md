# Formative Memory

**Memory plugin for [OpenClaw](https://openclaw.ai) agents.**

Formative Memory is an OpenClaw plugin that gives your agent long-term memory modeled after how biological memory works. Before every response, it recalls relevant memories into context. After every response, it evaluates which memories actually contributed — strengthening useful ones and letting unused ones fade. Every night, the agent sleeps: a consolidation process decays, prunes, merges, and connects memories to keep recalled context high-quality.

Over time, raw facts combine into richer structures: merged summaries, connected associations, and deeper understanding.

[![npm version](https://img.shields.io/npm/v/formative-memory)](https://www.npmjs.com/package/formative-memory)
[![CI](https://github.com/jarimustonen/formative-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/jarimustonen/formative-memory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-7.x-blue)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.16-green)

---

## How It Works

### Recall

Before every response, the plugin searches for memories relevant to
the current conversation using hybrid search (embedding similarity +
BM25 full-text), ranked by memory strength. Strongly-associated
neighbors of the top results are also pulled in through single-hop
association expansion, so related memories surface even when they
don't directly match the query. Matching memories are injected into
the agent's context automatically. Each retrieval strengthens the
memories that were surfaced.

```
User: "Do you remember that restaurant? The one by the beach
       last summer. I'm trying to book for our anniversary."

Injected memories:
  [a3f2|fact|strength=0.82]  "Dinner at Maininki, Hanko, April 2026"
  [b7d1|event|2026-07-04]    "Wedding anniversary — 12 years"
  [c9f3|preference|str=0.74] "Sanna loves peonies"
  [d2e6|fact|2026-07-02]     "Sanna: private doctor's appointment"

Agent: "Of course! It was Maininki, in Hanko. Shall I book a table?
        Your 12th anniversary is coming up on July 4th."
```

The agent sees recalled memories as context, not instructions — this
reduces prompt injection risk from stored content.

### Evaluate

After each response, the plugin tracks which memories were surfaced
and whether they actually influenced the reply. This happens at two
levels:

- **Automatic attribution** — the plugin logs which memories were
  injected and which the model referenced, building a retrieval
  history without any agent effort
- **Explicit feedback** — the agent can call `memory_feedback` to
  rate a memory's usefulness (1–5), signaling quality directly

Both signals feed into consolidation: frequently used, highly rated
memories are reinforced, while memories that are surfaced but never
referenced gradually lose strength. This creates a feedback loop where
the memory system learns what is actually useful, not just what matches
a query.

```
After the agent's response about Maininki:

Automatic attribution (logged by the plugin):
  ✓ [a3f2] "Dinner at Maininki, Hanko"     — referenced in reply
  ✓ [b7d1] "Wedding anniversary — 12 years" — referenced in reply
  · [c9f3] "Sanna loves peonies"            — injected, not used
  · [d2e6] "Sanna: doctor's appointment"    — injected, not used

  → a3f2 and b7d1 are reinforced at next consolidation
  → c9f3 and d2e6 were surfaced but ignored — no reinforcement

Explicit feedback (agent calls memory_feedback):
  → memory_feedback(memory_id: "a3f2", rating: 5)
  → "Directly answered the user's question"
```

### Capture

Memories are collected in two ways. The agent can store a memory
explicitly with `memory_store`, and auto-capture extracts durable
facts from conversations automatically after each turn. Extraction
uses chain-of-thought reasoning — the LLM evaluates each candidate
fact for durability beyond the current task, discarding ephemeral
details like "currently looking for a birthday gift".

```
After the turn above, auto-capture extracts:
→ store("Booking anniversary dinner at Maininki", type: event,
        temporal_anchor: 2026-07-04, temporal_state: future)

A later turn — user asks for Sanna's favorite foods:
Agent explicitly stores:
→ memory_store("Sanna's favorites: salmon soup (her mother's recipe,
   no cream), pistachio ice cream, meat pies from Market Hall
   on Saturdays", type: preference)
→ id: e8b2a1f4, strength: 1.0
```

Each memory is content-addressed (SHA-256) — same content always
produces the same ID, so duplicates are prevented by design.

### Consolidate

Every night, the agent sleeps. A consolidation process runs through
the accumulated memories:

| Step | What happens |
|------|-------------|
| **Reinforce** | Memories that influenced responses gain strength |
| **Decay** | All strengths decrease — recent memories fade faster than established ones |
| **Associate** | Memories retrieved together form links; connections grow stronger with co-occurrence |
| **Temporal shift** | Future memories transition to present or past based on anchor dates |
| **Prune** | Weak memories and associations are removed |
| **Merge** | Similar memories are combined into coherent summaries |

```
Before consolidation:
  [a3f2|strength=0.82] "Dinner at Maininki, Hanko, April 2026"
  [f1c4|strength=0.65] "Maininki — beachfront restaurant, good wine list"
  [a9b3|strength=0.41] "Tried booking Maininki in June, fully booked"

After consolidation:
  [g7e2|strength=1.00] "Maininki, Hanko: beachfront restaurant with good
   wine list. Visited April 2026. Book early — fills up in summer."

  Associations formed:
    "Maininki" ←0.7→ "Wedding anniversary"
    "Maininki" ←0.4→ "Sanna loves peonies"
```

All mutation happens during consolidation — live chat stays fast and
predictable. Over time, simple facts combine into richer structures:
merged summaries, connected associations, and deeper understanding.

## Quick Start

Requires OpenClaw 2026.10.5 or newer. Tested on 2026.10.5, 2026.12.7 and
2026.12.21.

```bash
openclaw plugins install formative-memory
```

This enables the plugin and gives it the memory and context engine slots.
Then check that `openclaw.json` has these settings:

```json
{
  "plugins": {
    "slots": {
      "memory": "formative-memory",
      "contextEngine": "formative-memory"
    },
    "entries": {
      "formative-memory": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true }
      },
      "memory-core": { "enabled": false },
      "active-memory": { "enabled": false }
    }
  }
}
```

- **`contextEngine`** is what puts memories into the prompt and captures
  conversations. Without it only the memory tools work.
- **`allowConversationAccess`** lets the nightly consolidation run. OpenClaw
  blocks the hook it needs (`before_agent_reply`) for plugins that are not
  bundled. Recent hosts can also grant it when you approve the plugin's
  capabilities at install time.
- **`memory-core`** has to be off: before OpenClaw 2026.12 it otherwise takes
  over `memory_search`.

If you use `plugins.allow`, add `formative-memory` to it.

Restart the gateway and send `/memory-status`. It should say
`Search: semantic and keyword`, and after your first conversation
`Last turn recorded` shows a time.

An OpenAI or Gemini API key is needed for semantic search; see
[API keys](#api-keys). Everything else has a default.

### Upgrading from 0.5.5

The database is upgraded in place. Memories, associations, strengths and
existing vectors stay as they are, and memories that never got a vector get one
in the background.

1. Stop the gateway and copy `~/.openclaw/memory/associative` somewhere safe.
2. Install the new version and check the settings above. If
   `plugins.slots.contextEngine` is `associative-memory`, change it to
   `formative-memory`.
3. Start the gateway and send `/memory-status`.

To go back, install 0.5.5 again. It can open the upgraded database.
[CHANGELOG.md](CHANGELOG.md) lists the settings whose meaning changed.

## Commands

| Command | What it does |
|---------|--------------|
| `/memory-status` | Shows whether semantic search works, what is waiting, and when memory was last updated |
| `/memory-sleep` | Runs consolidation now |
| `/memory-reembed` | Replaces all vectors, for example after changing the embedding model |
| `/memory-migrate` | Imports memory-core files again |
| `/memory-cleanup` | Removes file-based memory instructions from `AGENTS.md` again |

On its first start the plugin imports existing memory-core files and removes
file-based memory instructions from the workspace's `AGENTS.md`, leaving the
original in `AGENTS.md.pre-formative-memory`.

## Memory Tools

The plugin registers five tools the agent can use during conversation:

| Tool | What it does |
|------|-------------|
| `memory_store` | Store a new memory with type and optional temporal anchor |
| `memory_search` | Search by meaning and keywords, ranked by relevance x strength |
| `memory_get` | Retrieve a specific memory by ID |
| `memory_feedback` | Rate a memory's usefulness (1-5) — feeds into reinforcement |
| `memory_browse` | Browse all memories sorted by importance, with type diversity |

Memory types: `fact`, `preference`, `decision`, `plan`, `observation`.

## Configuration

All settings are optional — defaults are designed to work out of the box.
Configuration goes in `openclaw.json` under the plugin entry:

```json
{
  "plugins": {
    "entries": {
      "formative-memory": {
        "enabled": true,
        "config": {
          "autoRecall": true,
          "autoCapture": true,
          "requireEmbedding": true,
          "embedding": {
            "provider": "auto"
          },
          "consolidation": {
            "notification": "errors",
            "errorNotification": true
          },
          "temporal": {
            "notification": "errors",
            "errorNotification": true
          }
        }
      }
    }
  }
}
```

| Key | Default | Description |
|-----|---------|-------------|
| `autoRecall` | `true` | Inject relevant memories into context before every response |
| `autoCapture` | `true` | Automatically capture conversations for consolidation |
| `requireEmbedding` | `true` | Use embeddings. `false` means keyword search only, and no text is sent to an embedding provider |
| `embedding.provider` | `"auto"` | `auto`, `openai`, `gemini`, or the id of any embedding provider registered in OpenClaw, such as `ollama` or `lmstudio` |
| `embedding.model` | — | Embedding model. Needs an explicit `embedding.provider` |
| `llm.provider` | — | Provider to call directly for fact extraction and merging: `anthropic`, `openai`, `google`, `deepseek`, or an OpenAI-compatible one from `models.providers`. By default OpenClaw's utility model does this work |
| `llm.model` | — | Model for `llm.provider` |
| `dbPath` | `~/.openclaw/memory/associative` | SQLite database location |
| `verbose` | `false` | Enable debug logging |
| `consolidation.notification` | `"errors"` | Message after nightly consolidation: `"off"`, `"errors"` (only problems, including embeddings that keep failing), `"summary"` (LLM-written), or `"detailed"` (technical report) |
| `consolidation.errorNotification` | `true` | Whether to notify on consolidation errors. Set `false` to suppress error messages even when notification level would show them |
| `temporal.notification` | `"errors"` | Notification after temporal transitions (15:00 daily): `"off"`, `"errors"`, `"summary"`, or `"detailed"` |
| `temporal.errorNotification` | `true` | Whether to notify on temporal transition errors. Same behavior as `consolidation.errorNotification` |
| `logQueries` | `false` | Include raw query text in debug logs (disabled by default for privacy) |

### When embeddings fail

Memory keeps working when the embedding provider is down, out of credit or not
configured:

- New memories are stored and found by keyword. Their vectors are added
  automatically once the provider works again.
- The agent is told that search is keyword-only, so that it does not take a
  missing result as proof.
- If memories are still without a vector after the nightly consolidation, you
  get a message with the reason.

Keyword search does not match paraphrases, synonyms or typos: "shipping date"
will not find "release deadline". It is a fallback, or a choice if you want
nothing to leave your machine for search (`requireEmbedding: false`).

### Salience Profile

A default `salience.md` is created automatically in the memory
directory (default: `~/.openclaw/memory/associative/salience.md`) if
one does not already exist. This file guides both auto-capture
extraction and the agent's `memory_store` decisions — edit it to
match your priorities.

Write it in natural language — describe what kinds of information
matter to you. For example:

```markdown
Pay attention to:
- Family members and relationships
- Health details I share
- Travel plans and locations
- Professional milestones and career goals

Less important:
- What I'm currently shopping for or browsing
- Passing mentions of things I'm not committed to
```

The profile is capped at 4000 characters and treated as preference
guidance only — it cannot override the plugin's extraction rules or
output format.

### API Keys

Embeddings need an **API key**. A ChatGPT subscription login does not work for
them, even if your agent chats through it. The plugin looks for a key in this
order:

1. the auth profile `openai:default` (or `google:default`), if it is an API key
2. other API-key profiles for the provider in `auth.profiles`
3. the environment (`OPENAI_API_KEY`, `GEMINI_API_KEY`) and `models.providers`

A subscription in `auth.order` is skipped, so it can stay first for chat.

`models.providers.openai.baseUrl` is respected, so an OpenAI-compatible
embeddings server also works.

### Changing the embedding provider

Vectors from different models cannot be compared, so a database stays with the
provider and model that made its first vector. If the configuration asks for
another one, search uses keywords only and `/memory-status` says why. Run
`/memory-reembed` to replace the vectors.

Databases made with Gemini's retired `text-embedding-004` need this once.

### Several agents

The memory belongs to OpenClaw's default agent. Other agents on the same host
neither see it nor write to it.

With several agents, name the owner in `agents.defaults.systemAgent.agentId`.
Older OpenClaw versions also need it for the language model calls that
auto-capture and merging make. Without it, the memory belongs to `main`, or to
the first agent configured.

## Disabling Overlapping Memory Features

OpenClaw has memory features of its own that overlap with this plugin. The
settings in [Quick Start](#quick-start) turn off the first two. The third is an
internal hook:

```json
{
  "hooks": {
    "internal": { "entries": { "session-memory": { "enabled": false } } }
  }
}
```

| Feature | Why disable |
|---------|-------------|
| **Active Memory** | OpenClaw's built-in proactive recall. Runs a sub-agent that queries our `memory_search` before each reply, then injects a summary alongside our own context injection — same memories appear twice. The plugin auto-detects Active Memory and reduces recall limits (8→5, 5→3, 2→1) as mitigation |
| **memory-core** | The built-in file-based memory plugin, which this one replaces. Left on, its nightly job keeps running, and before OpenClaw 2026.12 its `memory_search` hides ours |
| **session-memory** | An internal hook that writes `memory/YYYY-MM-DD.md` files on `/new` and `/reset`. These files are not used by this plugin and create unnecessary disk writes |

If Active Memory is left enabled, the plugin logs a warning at startup
and automatically reduces its own recall limits to minimize redundancy.
Disabling is the cleaner approach.

## Architecture

```
OpenClaw Runtime
    |
    |-- Context Engine --- assemble() -> association-augmented recall
    |   (budget-aware)     commitTurn() -> provenance + auto-capture
    |
    |-- Memory Tools ----- memory_store    - create memory
    |   (agent-initiated)  memory_search   - hybrid search
    |                      memory_get      - lookup by ID
    |                      memory_feedback - rate usefulness
    |                      memory_browse   - browse by importance
    |
    +-- Consolidation ---- reinforce -> decay -> associate -> transition
        (automatic)        -> prune -> merge (LLM) -> cleanup
```

**Storage:** SQLite with FTS5 for full-text search. Single file, no
external services.

**Embedding:** OpenAI and Gemini directly, other providers through OpenClaw's
embedding registry. When they fail, search falls back to keywords and missing
vectors are added later.

**Language model:** OpenClaw's utility model by default, for extracting facts
after a turn and merging duplicates at night.

## Trust & Security

Automatically recalled memories are framed as reference data, not
instructions. This reduces prompt injection risk from stored memory
content, but memory remains untrusted input — the framing is
probabilistic, not a hard security boundary.

Do not store secrets (API keys, passwords) in memories. They will be
surfaced to the model during recall.

## Privacy

This plugin sends conversation text to the LLM and embedding providers
you configure in OpenClaw. Be aware of what leaves your machine:

- **Auto-capture (`autoCapture`, default `true`)** — at the end of each
  agent turn, recent user/assistant text (at most 4,000 characters) is sent to
  OpenClaw's utility model, or to `llm.provider` if set, for memory extraction.
  Until that succeeds, for 30 days at most, the text is kept in the database.
- **Embeddings** — every stored memory is sent to your configured
  embedding provider (OpenAI / Google / etc.) to produce vectors. New
  recall queries are also embedded.
- **Consolidation (nightly "sleep")** — candidate memory pairs are sent
  to the configured LLM provider to be merged or rephrased.
- **Query logging (`logQueries`, default `false`)** — when enabled,
  raw query text appears in OpenClaw logs.

What stays local: the SQLite database (at `dbPath`, default
`~/.openclaw/memory/associative`), all memory content at rest, and BM25
search indices.

To minimize external exposure:

- Set `autoCapture: false` to require explicit `memory_store` calls.
- Set `requireEmbedding: false` for keyword-only search: no text is sent to an
  embedding provider.
- Choose a provider whose data-retention policy you trust, or run a
  local OpenAI-compatible endpoint.
- Incognito sessions are never auto-captured. The agent can still store something
  there if you ask it to.
- Keep `logQueries: false` (the default) if logs may be shared.

## CLI

A standalone diagnostic CLI operates directly on the SQLite database —
no OpenClaw runtime needed:

```bash
memory stats <memory-dir>         # Database overview
memory list <memory-dir>          # List memories (filterable)
memory inspect <memory-dir> <id>  # Detailed view of a single memory
memory search <memory-dir> <q>    # Search by content
memory export <memory-dir>        # Export to JSON
memory history <memory-dir>       # Retrieval history
memory graph <memory-dir>         # Association graph
```

## Logging

Centralized logging with configurable verbosity. By default only
significant events are logged (info level).

Enable debug logging:

```json
{ "verbose": true }
```

| Level | What |
|-------|------|
| **info** | Memories stored, backfill and consolidation results, circuit breaker state changes |
| **debug** | Search results, embedding fallback reasons, cache hit/miss, consolidation timing |
| **warn** | Embedding failures (degraded to keyword-only), recall failures |

All log lines are prefixed with `[formative-memory] [level]` for easy
filtering. Query text is never included in logs by default — set
`logQueries: true` to opt in.

## Documentation

- [How Formative Memory Works](docs/how-memory-works.md) — conceptual guide
- [Architecture](docs/architecture.md) — storage, retrieval, provenance, consolidation
- [OpenClaw Memory Systems](docs/openclaw-memory-coexistence.md) — comparison and coexistence with built-in memory
- [Glossary](docs/glossary.md) — terminology

## Development

```bash
pnpm install      # Install dependencies
pnpm check        # Formatting, types and lint
pnpm test         # Unit tests
pnpm build        # Build
pnpm test:host    # The packed plugin in a real, disposable OpenClaw
```

See [Testing](docs/testing.md). Requires Node.js 24.16 or newer and pnpm 12.

## Contributing

Contributions welcome. Areas where help is especially useful:

- Consolidation algorithm tuning and evaluation
- Embedding model benchmarks
- Adapters for other AI coding agents
- Documentation and examples

## License

[MIT](LICENSE)
