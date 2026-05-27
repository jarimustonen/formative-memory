/**
 * Provider-matrix integration test.
 *
 * Confirms the plugin works against two distinct embedding-provider shapes:
 *
 * 1. **Registry path** — a host-registered `MemoryEmbeddingProviderAdapter`
 *    (the production path used by Sylvia and Metka when OpenClaw provides an
 *    OpenAI/Anthropic/Ollama provider).
 * 2. **Standalone fallback** — host registry is empty; the plugin falls back
 *    to its bundled `tryCreateStandaloneProvider` path. This is the
 *    failsafe Metka relies on when the host's provider lookup misses.
 *
 * Both paths must produce a working `memory_store` → `memory_search` cycle.
 *
 * This is the seed for `embedding-provider-contract`. New providers (Ollama,
 * LM Studio, Gemini) should add a `describe()` block here.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin, parseToolResult } from "./harness.ts";

const mockEmbedQuery = vi.fn(async (_text: string) =>
  Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
);

// Registry path: mock the SDK-provided embedding registry with an OpenAI-shaped
// adapter that produces deterministic vectors. The plugin should pick this up
// without falling back to standalone.
const mockRegistryAdapter = {
  id: "openai",
  defaultModel: "text-embedding-3-small",
  autoSelectPriority: 20,
  create: vi.fn(async () => ({
    provider: {
      id: "openai",
      model: "text-embedding-3-small",
      embedQuery: mockEmbedQuery,
      embedBatch: vi.fn(async (texts: string[]) =>
        texts.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))),
      ),
    },
  })),
};

let registryEnabled = true;

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => ({
  getMemoryEmbeddingProvider: vi.fn(() => (registryEnabled ? mockRegistryAdapter : undefined)),
  listMemoryEmbeddingProviders: vi.fn(() => (registryEnabled ? [mockRegistryAdapter] : [])),
}));

// Standalone fallback: spy on tryCreateStandaloneProvider and have it return a
// fake provider so we can confirm the plugin reaches this code path when the
// registry is empty.
const standaloneEmbedQuery = vi.fn(async (_text: string) =>
  Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0)),
);
const mockStandaloneProvider = {
  id: "openai",
  model: "text-embedding-3-small",
  embedQuery: standaloneEmbedQuery,
  embedBatch: vi.fn(async (texts: string[]) =>
    texts.map(() => Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0))),
  ),
};
vi.mock("../../src/standalone-embedding.ts", async () => {
  const actual =
    await vi.importActual<typeof import("../../src/standalone-embedding.ts")>(
      "../../src/standalone-embedding.ts",
    );
  return {
    ...actual,
    tryCreateStandaloneProvider: vi.fn(async () => mockStandaloneProvider),
    autoSelectStandaloneProvider: vi.fn(async () => mockStandaloneProvider),
  };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
  mockEmbedQuery.mockClear();
  standaloneEmbedQuery.mockClear();
  mockRegistryAdapter.create.mockClear();
});

/**
 * Write a minimal AuthProfileStore so the SDK's resolveApiKeyForProvider
 * doesn't reject; the mocked providers don't actually call OpenAI.
 */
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

describe("provider matrix", () => {
  describe("registry path (host-provided adapter)", () => {
    it("resolves via getMemoryEmbeddingProvider when configured explicitly", async () => {
      registryEnabled = true;
      const boot = bootPlugin({ pluginConfig: { embedding: { provider: "openai" } } });
      boots.push(boot);

      const store = boot.tool("memory_store");
      await store.execute("c1", { content: "test memory", type: "fact" });

      expect(mockRegistryAdapter.create).toHaveBeenCalledTimes(1);
      expect(mockEmbedQuery).toHaveBeenCalled();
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
    it("falls back to tryCreateStandaloneProvider when no adapters are registered", async () => {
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
      expect(mockRegistryAdapter.create).not.toHaveBeenCalled();
    });
  });
});
