---
title: Formative Memory Architecture
summary: How the plugin integrates with OpenClaw, its storage model, retrieval pipeline, provenance tracking, and consolidation process.
read_when:
  - You are extending or modifying the plugin
  - You need storage, retrieval, or provenance details
  - You are debugging runtime behavior or configuration issues
---

# Formative Memory Architecture

Formative Memory claims both the **memory** and **contextEngine** slots in OpenClaw, giving it full control over the memory lifecycle. It stores memories in SQLite, retrieves them through a hybrid semantic + keyword pipeline, automatically injects relevant memories into the agent's context, tracks how memories influence responses, and consolidates the memory store on a daily schedule.

This document covers integration, storage, retrieval, provenance, and consolidation. For a conceptual overview of the memory model, see [How Formative Memory Works](./how-memory-works.md).

## How a turn works

```mermaid
sequenceDiagram
    participant R as OpenClaw Runtime
    participant CE as Context Engine
    participant MM as MemoryManager
    participant DB as SQLite
    participant T as Memory Tools

    R->>CE: assemble(history, prompt, budget)
    CE->>MM: recall(prompt)
    MM->>DB: hybrid search
    DB-->>MM: ranked results
    MM-->>CE: memories
    CE-->>R: systemPromptAddition

    Note over R: Agent generates response,<br/>may call memory tools

    R->>T: memory_search("release deadline")
    T->>MM: search(query)
    MM->>DB: hybrid search
    DB-->>MM: results
    MM-->>T: memories
    T-->>R: tool result

    R->>CE: commitTurn(key, messages)
    CE->>DB: exposure + attribution, queue for auto-capture
```

1. **assemble** — the engine estimates the remaining token budget, recalls memories relevant to what was just said, and returns them as a `systemPromptAddition`. The host calls it again before every model request of the turn; recall runs once and the addition stays the same
2. **Tool calls** — during the turn, the agent may call `memory_store`, `memory_search`, `memory_get`, `memory_feedback`, or `memory_browse`. The session's ledger notes the memories involved
3. **commitTurn** — when the turn is done, the engine records which memories were shown (exposure) and how they influenced the response (attribution), and queues the turn for auto-capture

## Runtime integration

`src/index.ts` registers everything with the host. The work is done by `MemoryWorkspace` (`src/workspace.ts`), which owns the database, the embedding provider, the language model and the background jobs of one agent. It is created on first use, because the host also registers plugins just to see what they offer.

| Registered | What it does |
|---|---|
| Memory capability | Instructions for the agent's system prompt, with the salience profile |
| Context engine `formative-memory` | `assemble()`, `commitTurn()`, `afterTurn()`; `compact()` is delegated to the host |
| Five tools | `memory_store`, `memory_search`, `memory_get`, `memory_feedback`, `memory_browse` |
| Commands | `/memory-status`, `/memory-sleep`, `/memory-reembed`, `/memory-migrate`, `/memory-cleanup` |
| Service | Startup: salience file, `AGENTS.md` cleanup, memory-core import, backfill, waiting captures |
| `gateway_start` hook | Creates the two scheduled jobs: consolidation (03:00) and temporal transitions (15:00) |
| `before_agent_reply` hook | Claims the turns those jobs start, so that they never reach the language model |

**The context-engine contract.** The host only uses an engine for a normal turn when it declares both `transcriptSemantics` and implements `commitTurn()`. Otherwise it silently falls back to its own engine for that turn, and nothing is recalled or captured. `commitTurn()` must have no effect when the same `advancementKey` comes again; the `committed_turns` table takes care of that in the same transaction as the provenance. If it throws, the host keeps the turn and offers it again. `afterTurn()` is for the turns the host does not track this way, and shares the same code.

**Engine id.** It equals the plugin id, because that is what `openclaw plugins install` writes to `plugins.slots.contextEngine`.

**Engine lifetime.** The host builds a new engine for each turn. State that spans turns, such as the ledgers, lives in the plugin and is keyed by session.

**One agent.** A database belongs to the host's default agent. If the host has several agents and names no default, it belongs to the one in `agents.defaults.systemAgent`, else to `main`, else to the first one configured. Other agents get no memory tools and an engine that does nothing, instead of someone else's memories.

**Auto-capture** (`src/auto-capture.ts`) sends finished turns to a language model that picks out durable facts. The turn's text (at most 4,000 characters) waits in `committed_turns.capture_text` and is erased once its facts are stored. A failure is retried with growing pauses for up to 30 days. A turn is dropped, with an error in the log, only after that or when a working model gives three unusable answers. Heartbeats are not captured.

**Language model.** Background work uses the host's `runtime.llm.complete` with its utility model, so any credential the host supports will do. `llm.provider` switches to a direct API call with an API key instead.

**Notifications.** A scheduled job that has something to say replies in the main session. With the default level `"errors"` that is: consolidation failed, memories are stuck without a vector, or duplicates could not be merged.

## Storage model

### SQLite (canonical source)

The database `associations.db` runs in WAL mode with foreign keys enabled.

**Core tables:**

| Table | Purpose | Primary key |
|-------|---------|-------------|
| `memories` | Memory records with content, strength, type, temporal state | `id` (SHA-256 of content) |
| `associations` | Weighted bidirectional links between memory pairs | `(memory_a, memory_b)` lexicographic |
| `memory_embeddings` | Vector embeddings (Float32 blob) | `id` |
| `memory_fts` | FTS5 full-text search index (unicode61 tokenizer, diacritics removal, prefix indexes 2/3/4, id UNINDEXED) | `id` |
| `state` | Key-value store (e.g. `last_consolidation_at`, the embedding provider and model) | `key` |

**Provenance tables:**

| Table | Purpose | Lifetime |
|-------|---------|----------|
| `turn_memory_exposure` | Which memories were shown per turn and how | Ephemeral (GC'd after 30 days) |
| `message_memory_attribution` | How memories influenced responses, with confidence | Durable (survives deletion) |
| `memory_aliases` | Maps old IDs to canonical IDs after merge/delete | Durable |
| `committed_turns` | Turns already recorded, and text waiting for auto-capture | Text until captured, keys 30 days |

Example memory row:

```json5
{
  id: "a1b2c3d4e5f6...",
  content: "Alpha release deadline is April 15",
  type: "fact",
  strength: 0.85,
  temporal_state: "future",
  temporal_anchor: "2026-04-15T00:00:00.000Z",
  source: "agent_tool",
  consolidated: false,
  created_at: "2026-03-20T14:30:00.000Z"
}
```

All timestamps use UTC ISO-8601 for lexicographic SQL comparison.

### No markdown files

SQLite is the sole data store. There are no generated markdown files (working.md, consolidated.md). Use CLI commands (`memory stats`, `memory inspect`) or the `memory_browse` / `memory_search` tools to inspect memory contents.

### retrieval.log (append-only)

An operational log of retrieval events, written during normal operation and consumed during consolidation for reinforcement calculations:

```text
2026-03-15T14:30:00.000Z search   a1b2c3d4 e5f6a7b8
2026-03-15T14:30:01.000Z recall   a1b2c3d4
2026-03-15T14:31:00.000Z feedback a1b2c3d4 rating=4
2026-03-15T14:32:00.000Z store    f1e2d3c4
```

## Retrieval pipeline

Search combines semantic and keyword matching, weighted by memory strength, then expands results through association links:

```mermaid
flowchart LR
    Q["Query"] --> E["Embedding search"]
    Q --> B["BM25 keyword search"]
    E --> H["Hybrid score"]
    B --> H
    H --> S["× strength"]
    S --> A["Association expansion"]
    A --> R["Top-K results"]
```

Both scores are normalized to a 0–1 range before combining. The hybrid score weights embedding similarity at 60% and BM25 at 40% (`ALPHA = 0.6`). When embeddings are unavailable, the system falls back to BM25-only (`ALPHA = 0`). The final score is multiplied by the memory's strength (clamped to 0–1), so weak memories rank lower regardless of textual relevance.

### BM25 keyword search

BM25 uses a multi-pass waterfall strategy for full-text queries:

1. **Exact phrase** — all terms adjacent in order (highest precision)
2. **AND** — all terms required, any position
3. **OR** — any term matches (broadest recall)

Each pass fills candidates up to a pool limit, deduplicating across passes. Results from stricter passes are preserved over looser ones. Punctuation is stripped before querying to prevent FTS5 tokenizer mismatches. OR-pass results receive a query term coverage penalty when few query terms match.

BM25 scores use absolute normalization (`score = rank / (1 + rank)`) which maps FTS5 ranks to a stable [0, 1) range independent of other results in the batch. This avoids the problems of min-max normalization where a single result always scored 1.0.

In BM25-only mode, a gentle recency boost (exponential decay with ~125-day half-life) is applied so recent memories rank higher when lexical relevance is equal. This does not apply in hybrid mode where embeddings already capture contextual relevance.

### Association-augmented recall

Recall uses `augmentedSearch()` which expands direct search results through single-hop association links:

1. Direct search results above a score threshold (0.3) become "seeds"
2. Each seed's strongly-associated neighbors (weight ≥ 0.15, up to 5 per seed) are pulled into the candidate pool
3. Association candidates are scored as `seed_score × association_weight × 0.6`, weighted by the neighbor's strength
4. When multiple seeds link to the same neighbor, scores combine via probabilistic OR (`a + b − ab`), so convergent activation can exceed the single-path cap
5. All candidates (direct and association-expanded) compete in a single pool — top-K by score wins, no reserved slots

This means a memory that was never directly relevant to a query can surface if it is strongly linked to multiple relevant memories.

### Embeddings

OpenAI and Gemini are called directly (`src/embedding-providers.ts`); other providers come from the host's embedding registry. Only API keys are accepted for the direct calls: the host's chat credentials may lead to a subscription token that the embeddings API refuses.

The vectors in a database come from one provider and model, recorded in `state` when the first vector is made. In `auto` mode that provider is kept. An explicit setting that disagrees makes search keyword-only until the setting is restored or `/memory-reembed` has replaced the vectors.

**When embeddings fail**, nothing else stops:

- `memory_store` and auto-capture save the text without a vector. Keyword search finds it at once.
- Search falls back to BM25. The tool result and the prompt say so for the next minute.
- `EmbeddingBackfill` adds the missing vectors in batches, at most about 500 per run: at startup, before each consolidation, and by itself a minute after a failure, with the pause doubling up to an hour while there is no progress.
- If vectors are still missing after the nightly consolidation, the user gets a message.

A memory without a row in `memory_embeddings`, or with a vector of the wrong length, is what counts as missing. There is no separate marker.

A circuit breaker keeps a slow provider from delaying replies:

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN : 2 consecutive failures
    OPEN --> HALF_OPEN : 30 s ± 20 %
    HALF_OPEN --> CLOSED : probe succeeds
    HALF_OPEN --> OPEN : probe fails
```

Calls that someone waits for time out after 3 seconds. The backfill uses the provider's own longer timeout and closes the circuit when it succeeds.

## Provenance

### Exposure

Each turn records which memories were shown and through which channel:

| Mode | Meaning |
|------|---------|
| `auto_injected` | Recalled automatically by `assemble()` |
| `tool_search_returned` | Returned by `memory_search` |
| `tool_get` | Returned by `memory_get` |
| `tool_store` | Created by `memory_store` |

Exposure records are ephemeral — garbage collected after 30 days.

### Attribution

Attribution records link memories to the messages they influenced:

| Evidence | Confidence |
|----------|------------|
| `auto_injected` | 0.15 |
| `tool_search_returned` | 0.3 |
| `tool_get` | 0.6 |
| `agent_feedback_neutral` (rating 3) | 0.4 |
| `agent_feedback_positive` (rating 4–5) | 0.95 |
| `agent_feedback_negative` (rating 1–2) | −0.5 |

Explicit feedback always overrides implicit attribution. Attribution is durable — it survives memory deletion and merging. During consolidation, attributions drive reinforcement: memories with high-confidence attributions get a strength boost.

### Aliases

When memories are merged or deleted, `memory_aliases` maps old IDs to their canonical replacements. This preserves the attribution chain: you can trace which current memory inherited the history of a deleted one.

## Consolidation

Consolidation runs automatically via cron (daily at 03:00) and can be triggered manually with `/memory-sleep`.

The process runs in two database transactions:

Before that, missing vectors are filled in, because duplicates are found by comparing vectors.

### Transaction 1: Pre-merge deterministic steps

1. **Catch-up decay** — if consolidation was missed for multiple days, applies accumulated decay for at most 7 of them, and never takes a memory below strength 0.1. A long gap means that consolidation was broken, not that the memories were useless
2. **Reinforcement** — processes unprocessed attributions: `Δstrength = η × confidence × modeWeight` (η = 0.7). Strength is clamped to 0–1 after each update
3. **Decay** — working memories ×0.906, consolidated ×0.977, associations ×0.9
4. **Co-retrieval associations** — memories retrieved in the same turn get linked. Cross-channel pairs (e.g. one from auto-recall, one from a tool call) receive stronger weight (0.15) than same-channel pairs (0.05), since independent retrieval signals stronger relatedness. Weights combine via probabilistic OR: `w_new = w_old + w_add − w_old × w_add`, which keeps weights in the 0–1 range. Only exposures since the last consolidation are processed, preventing weight corruption from repeated replays
5. **Transitive associations** — 1-hop indirect links computed (max 100 per run)
6. **Temporal transitions** — future → present → past based on anchor dates
7. **Pruning** — memories with strength ≤ 0.05 and associations with weight < 0.01 are deleted
8. **Clock** — `last_consolidation_at` is set, together with the decay it stands for, so that an interrupted run never decays twice

### Merge (between transactions)

Merge runs outside a transaction because it calls an LLM (async):

1. **Candidate detection** — delta approach: new/recently-exposed memories (sources, strength ≥ 0.5) are compared against existing memories (targets, strength ≥ 0.3). Similarity scored by Jaccard + cosine (threshold ≥ 0.5 combined, or ≥ 0.6 Jaccard-only when embeddings are unavailable). Word trigrams used for Jaccard scoring are sorted alphabetically, making merge detection order-insensitive — "The deadline is April 15" and "April 15 is the deadline" now share trigrams. Max 20 pairs per run
2. **Execution** — each pair produces one of: absorption (one subsumes the other), reuse (matches an existing third memory), or a novel merged memory. Merged memories are marked as consolidated
3. **Inheritance** — the merged memory inherits associations via probabilistic OR (`w = a + b − ab`); aliases are recorded

If the language model is unavailable, merging is skipped and reported; everything else is done.

### Transaction 2: Finalization

Always runs, even if merging fails: exposure records and recorded turns older than 30 days are deleted.

## Configuration

See the [README](../README.md#configuration).

## CLI diagnostic tool

The `memory` CLI reads the database directly and does not require the OpenClaw runtime:

```bash
# Overview of the memory store
memory stats ~/.openclaw/memory/associative

# Search for memories
memory search ~/.openclaw/memory/associative "release deadline"

# Inspect a specific memory with its associations and provenance
memory inspect ~/.openclaw/memory/associative a1b2c3d4

# Export the full database as JSON
memory export ~/.openclaw/memory/associative > backup.json
```

| Command | Purpose |
|---------|---------|
| `stats <dir>` | Counts, last consolidation timestamp |
| `list <dir>` | List memories (filters: `--type`, `--state`, `--min-strength`, `--limit`) |
| `inspect <dir> <id>` | Full details for one memory |
| `search <dir> <query>` | FTS keyword search |
| `history <dir> <id>` | Memory lifecycle timeline |
| `graph <dir>` | Association graph (JSON or Graphviz DOT with `--format dot`) |
| `export <dir>` | Full DB export (JSON) |
| `import <dir> <file>` | Import from JSON backup |

Output is JSON by default; use `--format text` for human-readable output.

## Current limitations

- Do not run CLI write commands (`import`) while the OpenClaw runtime is active. The runtime caches state in memory and will not observe external database mutations, leading to inconsistent behavior.

See [How Formative Memory Works](./how-memory-works.md) for the conceptual model.
