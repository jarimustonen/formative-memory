/**
 * Provider-matrix integration test.
 *
 * Confirms the plugin works against two embedding-provider shapes:
 *
 * 1. **Registry path** — a host-registered MemoryEmbeddingProviderAdapter.
 * 2. **Standalone fallback** — host registry is empty; the plugin falls back
 *    to its bundled `autoSelectStandaloneProvider`/`tryCreateStandaloneProvider`.
 *
 * Both must complete a memory_store → memory_search cycle.
 *
 * This is the seed for `embedding-provider-contract`. New providers (Ollama,
 * LM Studio, Gemini) should add a `describe()` block here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin, parseToolResult } from "./harness.ts";
import { constantEmbedding, makeEmbeddingProviderMock, writeFakeAuth } from "./fixtures.ts";

const registryAdapter = makeEmbeddingProviderMock({
  // Constant vector is enough for "did this path execute" assertions.
  embed: () => constantEmbedding(),
});

let registryEnabled = true;

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => ({
  getMemoryEmbeddingProvider: vi.fn(() => (registryEnabled ? registryAdapter : undefined)),
  listMemoryEmbeddingProviders: vi.fn(() => (registryEnabled ? [registryAdapter] : [])),
}));

// Standalone-fallback provider returns a different constant vector so the
// suite can distinguish which path executed.
const standaloneEmbedQuery = vi.fn(async (_text: string) =>
  Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0)),
);
const standaloneProvider = {
  id: "openai",
  model: "text-embedding-3-small",
  embedQuery: standaloneEmbedQuery,
  embedBatch: vi.fn(async (texts: string[]) =>
    texts.map(() => Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0))),
  ),
};
vi.mock("../../src/standalone-embedding.ts", async () => {
  const actual = await vi.importActual<typeof import("../../src/standalone-embedding.ts")>(
    "../../src/standalone-embedding.ts",
  );
  return {
    ...actual,
    tryCreateStandaloneProvider: vi.fn(async () => standaloneProvider),
    autoSelectStandaloneProvider: vi.fn(async () => standaloneProvider),
  };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
  standaloneEmbedQuery.mockClear();
  registryAdapter.create.mockClear();
  registryAdapter.embedQuery.mockClear();
});

describe("provider matrix", () => {
  describe("registry path (host-provided adapter)", () => {
    it("resolves via getMemoryEmbeddingProvider when configured explicitly", async () => {
      registryEnabled = true;
      const boot = bootPlugin({ pluginConfig: { embedding: { provider: "openai" } } });
      boots.push(boot);

      const store = boot.tool("memory_store");
      await store.execute("c1", { content: "test memory", type: "fact" });

      expect(registryAdapter.create).toHaveBeenCalledTimes(1);
      expect(registryAdapter.embedQuery).toHaveBeenCalled();
    });

    it("supports the full store→search cycle through the registry adapter", async () => {
      registryEnabled = true;
      const boot = bootPlugin();
      boots.push(boot);

      const store = boot.tool("memory_store");
      const search = boot.tool("memory_search");
      await store.execute("c1", { content: "registry test memory", type: "fact" });
      const hits = parseToolResult<unknown[]>(
        await search.execute("c2", { query: "registry test", limit: 5 }),
      );
      expect(hits.length).toBeGreaterThan(0);
    });
  });

  describe("standalone fallback (registry empty)", () => {
    it("falls back to the standalone provider when no adapters are registered", async () => {
      registryEnabled = false;
      const boot = bootPlugin();
      boots.push(boot);
      writeFakeAuth(boot.agentDir);

      const store = boot.tool("memory_store");
      await store.execute("c1", { content: "fallback memory", type: "fact" });

      expect(standaloneEmbedQuery).toHaveBeenCalled();
    });

    it("supports the full store→search cycle through the standalone provider", async () => {
      registryEnabled = false;
      const boot = bootPlugin();
      boots.push(boot);
      writeFakeAuth(boot.agentDir);

      const store = boot.tool("memory_store");
      const search = boot.tool("memory_search");
      await store.execute("c1", { content: "standalone test memory", type: "fact" });
      const hits = parseToolResult<unknown[]>(
        await search.execute("c2", { query: "standalone test", limit: 5 }),
      );
      expect(hits.length).toBeGreaterThan(0);
      expect(registryAdapter.create).not.toHaveBeenCalled();
    });
  });
});
