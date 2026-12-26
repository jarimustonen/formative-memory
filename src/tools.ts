/** The tools the agent uses to work with its memory. */

import type { AnyAgentTool } from "openclaw/plugin-sdk/agent-harness";
import { Type } from "typebox";
import type { MemoryManager } from "./memory-manager.ts";
import { appendFeedbackEvent } from "./retrieval-log.ts";
import type { TurnMemoryLedger } from "./turn-memory-ledger.ts";

export const TOOL_NAMES = [
  "memory_store",
  "memory_search",
  "memory_get",
  "memory_feedback",
  "memory_browse",
];

function jsonResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

export function createMemoryTools(
  getManager: () => MemoryManager,
  getLogPath: () => string,
  getLedger: () => TurnMemoryLedger | undefined,
): AnyAgentTool[] {
  const storeTool: AnyAgentTool = {
    name: "memory_store",
    description:
      "Store a new memory. Use this to persist important information, decisions, facts, or plans that should be remembered across sessions.",
    label: "Store Memory",
    parameters: Type.Object({
      content: Type.String({ description: "The memory content to store" }),
      type: Type.String({
        description: 'Memory type, e.g. "fact", "decision", "plan", "observation", "preference"',
      }),
      temporal_state: Type.Optional(
        Type.Union(
          [
            Type.Literal("future"),
            Type.Literal("present"),
            Type.Literal("past"),
            Type.Literal("none"),
          ],
          {
            description:
              'Temporal state: "future" for upcoming events, "present" for current, "past" for historical, "none" for atemporal',
          },
        ),
      ),
      temporal_anchor: Type.Optional(
        Type.String({
          description: "ISO date for temporal memories, e.g. a deadline or event date",
        }),
      ),
      context_ids: Type.Optional(
        Type.Array(Type.String(), {
          description: "IDs of related memories for co-retrieval tracking",
        }),
      ),
    }),
    async execute(_toolCallId, params) {
      const p = params as {
        content: string;
        type: string;
        temporal_state?: "future" | "present" | "past" | "none";
        temporal_anchor?: string;
        context_ids?: string[];
      };
      const memory = await getManager().store({
        content: p.content,
        type: p.type,
        source: "agent_tool",
        temporal_state: p.temporal_state,
        temporal_anchor: p.temporal_anchor,
        context_ids: p.context_ids,
      });
      getLedger()?.addStoredThisTurn(memory.id);
      return jsonResult({
        id: memory.id,
        id_short: memory.id.slice(0, 8),
        type: memory.type,
        temporal_state: memory.temporal_state,
        strength: memory.strength,
        ...(getManager().isMissingEmbedding(memory.id)
          ? {
              embedding: "pending",
              note: "Stored. Embeddings are unavailable, so for now it is found by keyword only; its vector is added automatically later.",
            }
          : {}),
      });
    },
  };

  const searchTool: AnyAgentTool = {
    name: "memory_search",
    description:
      "Search memories by semantic similarity and keyword matching. Returns ranked results weighted by memory strength.",
    label: "Search Memories",
    parameters: Type.Object({
      query: Type.String({ description: "Search query (natural language)" }),
      limit: Type.Optional(Type.Number({ description: "Max results to return (default: 5)" })),
    }),
    async execute(_toolCallId, params) {
      const p = params as { query: string; limit?: number };
      const manager = getManager();
      const results = await manager.search(p.query, p.limit);
      // Say when vectors were not used, so that a short list of keyword hits
      // is not taken as proof that nothing else is known.
      const degraded = manager.wasRecentlyDegraded(60_000);
      getLedger()?.addSearchResults(
        results.map((r) => ({ id: r.memory.id, score: r.score, query: p.query })),
      );
      return jsonResult({
        mode: degraded || manager.keywordOnly ? "bm25-only" : "hybrid",
        ...(degraded
          ? {
              warning:
                "Semantic search unavailable — results are keyword-only and may miss semantically relevant memories.",
            }
          : {}),
        results: results.map((r) => ({
          id: r.memory.id,
          id_short: r.memory.id.slice(0, 8),
          type: r.memory.type,
          content: r.memory.content,
          strength: r.memory.strength,
          score: Math.round(r.score * 1000) / 1000,
          temporal_state: r.memory.temporal_state,
          created_at: r.memory.created_at,
        })),
      });
    },
  };

  const getTool: AnyAgentTool = {
    name: "memory_get",
    description: "Retrieve a specific memory by its ID (full hash or short prefix).",
    label: "Get Memory",
    parameters: Type.Object({
      id: Type.String({ description: "Memory ID (full SHA-256 hash or 8-char prefix)" }),
    }),
    async execute(_toolCallId, params) {
      const p = params as { id: string };
      const memory = getManager().getMemory(p.id);
      if (!memory) {
        return jsonResult({ error: "Memory not found", id: p.id });
      }
      getLedger()?.addExplicitlyOpened(memory.id);
      return jsonResult({
        id: memory.id,
        id_short: memory.id.slice(0, 8),
        type: memory.type,
        content: memory.content,
        strength: memory.strength,
        temporal_state: memory.temporal_state,
        temporal_anchor: memory.temporal_anchor,
        created_at: memory.created_at,
        consolidated: memory.consolidated,
      });
    },
  };

  const feedbackTool: AnyAgentTool = {
    name: "memory_feedback",
    description:
      "Rate how useful a retrieved memory was. Ratings influence future retrieval strength during consolidation.",
    label: "Memory Feedback",
    parameters: Type.Object({
      memory_id: Type.String({ description: "ID of the memory to rate" }),
      rating: Type.Number({ description: "Usefulness rating: 1 (not useful) to 5 (very useful)" }),
      comment: Type.Optional(
        Type.String({ description: "Optional comment explaining the rating" }),
      ),
    }),
    async execute(_toolCallId, params) {
      const p = params as { memory_id: string; rating: number; comment?: string };
      appendFeedbackEvent(getLogPath(), { [p.memory_id]: p.rating }, p.comment);
      return jsonResult({ ok: true, memory_id: p.memory_id, rating: p.rating });
    },
  };

  const browseTool: AnyAgentTool = {
    name: "memory_browse",
    description:
      "Browse all memories sorted by importance. Use this for broad/overview questions like 'What do you remember about me?', 'Tell me everything you know', or when injected memories don't cover the topic. Returns many memories at once with type diversity.",
    label: "Browse Memories",
    parameters: Type.Object({
      limit: Type.Optional(
        Type.Number({ description: "Max memories to return (default: 50, max: 200)" }),
      ),
    }),
    async execute(_toolCallId, params) {
      const p = params as { limit?: number };
      const limit = Math.min(Math.max(1, p.limit ?? 50), 200);
      const results = getManager().broadRecall(limit);
      getLedger()?.addSearchResults(
        results.map((r) => ({ id: r.memory.id, score: r.score, query: "__browse__" })),
      );
      return jsonResult(
        results.map((r) => ({
          id: r.memory.id,
          id_short: r.memory.id.slice(0, 8),
          type: r.memory.type,
          content: r.memory.content,
          strength: r.memory.strength,
          score: Math.round(r.score * 1000) / 1000,
          temporal_state: r.memory.temporal_state,
          created_at: r.memory.created_at,
        })),
      );
    },
  };

  return [storeTool, searchTool, getTool, feedbackTool, browseTool];
}
