/**
 * Happy-path integration test: store → recall → consolidate against the real
 * OpenClaw plugin api. Embeddings and the LLM caller are mocked deterministically
 * so the cycle completes with no network access.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin, parseToolResult } from "./harness.ts";

// Deterministic, content-aware embedding: vectors are biased by token-hash
// buckets so semantically related queries score higher than unrelated ones.
function hashBucket(token: string, dim: number): number {
  let h = 0;
  for (let i = 0; i < token.length; i++) h = (h * 31 + token.charCodeAt(i)) >>> 0;
  return h % dim;
}
function embed(text: string, dim = 1536): number[] {
  const v = Array.from<number>({ length: dim }).fill(0);
  for (const token of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    v[hashBucket(token, dim)]! += 1;
  }
  // Normalize so cosine works.
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => {
  const adapter = {
    id: "openai",
    defaultModel: "text-embedding-3-small",
    autoSelectPriority: 20,
    create: vi.fn(async () => ({
      provider: {
        id: "openai",
        model: "text-embedding-3-small",
        embedQuery: vi.fn(async (text: string) => embed(text)),
        embedBatch: vi.fn(async (texts: string[]) => texts.map((t) => embed(t))),
      },
    })),
  };
  return {
    getMemoryEmbeddingProvider: vi.fn(() => adapter),
    listMemoryEmbeddingProviders: vi.fn(() => [adapter]),
  };
});

// Mock the LLM caller so /memory-sleep's merge step never touches the network.
vi.mock("../../src/llm-caller.ts", async () => {
  const actual = await vi.importActual<typeof import("../../src/llm-caller.ts")>(
    "../../src/llm-caller.ts",
  );
  return {
    ...actual,
    callLlm: vi.fn(async (prompt: string) => {
      if (prompt.startsWith("Merge")) return "merged content (stub)";
      return "stub-llm-response";
    }),
  };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
});

/** Stamp a fake auth-profiles.json so resolveLlmConfig finds a key. */
function writeFakeAuth(agentDir: string): void {
  writeFileSync(
    join(agentDir, "auth-profiles.json"),
    JSON.stringify({
      version: 1,
      profiles: {
        "openai:default": { type: "api_key", provider: "openai", key: "sk-test-fake" },
      },
    }),
  );
}

describe("happy path: store → recall → consolidate", () => {
  it("stores a memory and recalls it via semantic+keyword search", async () => {
    const boot = bootPlugin();
    boots.push(boot);

    const store = boot.tool("memory_store");
    const search = boot.tool("memory_search");

    const stored = parseToolResult<{ id: string; id_short: string; type: string }>(
      await store.execute("call-1", {
        content: "User is planning a trip to Helsinki next month",
        type: "fact",
      }),
    );
    expect(stored.id).toBeTypeOf("string");
    expect(stored.type).toBe("fact");

    const hits = parseToolResult<Array<{ id: string; content: string; score: number }>>(
      await search.execute("call-2", { query: "Helsinki trip planning", limit: 5 }),
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.content).toContain("Helsinki");
    expect(hits[0]!.score).toBeGreaterThan(0);
  });

  it("memory_get round-trips the same id_short returned by store", async () => {
    const boot = bootPlugin();
    boots.push(boot);
    const store = boot.tool("memory_store");
    const get = boot.tool("memory_get");

    const stored = parseToolResult<{ id_short: string }>(
      await store.execute("call-1", { content: "PostgreSQL is the project DB", type: "decision" }),
    );
    const retrieved = parseToolResult<{ content: string; type: string }>(
      await get.execute("call-2", { id: stored.id_short }),
    );
    expect(retrieved.content).toBe("PostgreSQL is the project DB");
    expect(retrieved.type).toBe("decision");
  });

  it("runs /memory-sleep consolidation end-to-end without throwing", async () => {
    const boot = bootPlugin({ pluginConfig: undefined });
    boots.push(boot);

    writeFakeAuth(boot.agentDir);

    const store = boot.tool("memory_store");
    // Seed two near-duplicate memories so the merge planner has candidates.
    await store.execute("c1", { content: "User prefers tabs over spaces", type: "preference" });
    await store.execute("c2", { content: "User prefers tabs (not spaces) for indentation", type: "preference" });
    await store.execute("c3", { content: "Project deploy target is fly.io", type: "decision" });

    // First tool calls have populated runtimePaths.agentDir; now run the command.
    const sleep = boot.commands.find((c) => c.name === "memory-sleep");
    expect(sleep, "memory-sleep command not registered").toBeDefined();
    const result = await sleep!.handler();
    expect(result).toBeDefined();
    expect(typeof result.text).toBe("string");
    // The "no LLM API key" branch returns the failure string; the success branch
    // returns either a notification string or the default "complete" string.
    // Either way, no throw means the consolidation pipeline executed.
    expect(result.text).not.toContain("Memory consolidation failed: no LLM API key");
  });

  it("memory_browse reflects what was stored", async () => {
    const boot = bootPlugin();
    boots.push(boot);
    const store = boot.tool("memory_store");
    const browse = boot.tool("memory_browse");

    await store.execute("c1", { content: "alpha note", type: "fact" });
    await store.execute("c2", { content: "beta note", type: "fact" });
    await store.execute("c3", { content: "gamma note", type: "fact" });

    const rows = parseToolResult<Array<{ content: string }>>(
      await browse.execute("c4", { limit: 10 }),
    );
    const contents = rows.map((r) => r.content).sort();
    expect(contents).toEqual(["alpha note", "beta note", "gamma note"]);
  });
});
