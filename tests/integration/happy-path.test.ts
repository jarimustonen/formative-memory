/**
 * Happy-path integration test: store → recall → consolidate against the real
 * OpenClaw plugin api. Embeddings and the LLM caller are mocked deterministically
 * so the cycle completes with no network access.
 *
 * Note: the deterministic embedding (see fixtures.tokenHashEmbedding) is fit
 * for round-trip lookup, NOT for ranking validation — those assertions belong
 * to the embedding-provider-contract follow-up.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin, parseToolResult } from "./harness.ts";
import { makeEmbeddingProviderMock, writeFakeAuth } from "./fixtures.ts";

const adapter = makeEmbeddingProviderMock();

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => ({
  getMemoryEmbeddingProvider: vi.fn(() => adapter),
  listMemoryEmbeddingProviders: vi.fn(() => [adapter]),
}));

const { mockCallLlm } = vi.hoisted(() => ({
  mockCallLlm: vi.fn(async (prompt: string) => {
    if (prompt.startsWith("Merge")) return "merged content (stub)";
    return "stub-llm-response";
  }),
}));

vi.mock("../../src/llm-caller.ts", async () => {
  const actual = await vi.importActual<typeof import("../../src/llm-caller.ts")>(
    "../../src/llm-caller.ts",
  );
  return { ...actual, callLlm: mockCallLlm };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
  mockCallLlm.mockClear();
});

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

    const hits = parseToolResult<Array<{ id: string; content: string }>>(
      await search.execute("call-2", { query: "Helsinki trip planning", limit: 5 }),
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.content).toContain("Helsinki");
    // Intentionally do not assert on score/ranking — see file header.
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

  it("/memory-sleep invokes the LLM merge path when duplicates are present", async () => {
    const boot = bootPlugin();
    boots.push(boot);

    writeFakeAuth(boot.agentDir);

    const store = boot.tool("memory_store");
    await store.execute("c1", { content: "User prefers tabs over spaces", type: "preference" });
    await store.execute("c2", { content: "User prefers tabs (not spaces) for indentation", type: "preference" });
    await store.execute("c3", { content: "Project deploy target is fly.io", type: "decision" });

    const sleep = boot.commands.find((c) => c.name === "memory-sleep");
    expect(sleep, "memory-sleep command not registered").toBeDefined();
    const result = await sleep!.handler();

    expect(result).toBeDefined();
    expect(typeof result.text).toBe("string");
    // Positive signal: the consolidation pipeline actually executed the merge
    // step. If runConsolidation short-circuits or merge candidates are not
    // found, callLlm with a Merge-prefixed prompt is never invoked.
    const mergeCalls = mockCallLlm.mock.calls.filter((args) =>
      typeof args[0] === "string" && (args[0] as string).startsWith("Merge"),
    );
    expect(mergeCalls.length, "expected at least one merge LLM call").toBeGreaterThan(0);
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
