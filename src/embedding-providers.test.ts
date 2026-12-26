import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveApiKey } from "./api-key.ts";
import { resolveTextEmbedder } from "./embedding-providers.ts";

const auth = vi.hoisted(() => vi.fn());
const registry = vi.hoisted(() => ({ adapters: [] as any[] }));

vi.mock("openclaw/plugin-sdk/provider-auth-runtime", () => ({ resolveApiKeyForProvider: auth }));
vi.mock("openclaw/plugin-sdk/embedding-providers", () => ({
  getEmbeddingProvider: (id: string) => registry.adapters.find((a) => a.id === id),
  listEmbeddingProviders: () => registry.adapters,
}));

const cfg = {} as OpenClawConfig;
const fetchMock = vi.fn();

/** Make API keys available for these providers; everything else throws like the SDK. */
function withKeys(keys: Record<string, string>) {
  auth.mockImplementation(async ({ provider }) => {
    if (!keys[provider]) throw new Error(`No API key found for ${provider}`);
    return { apiKey: keys[provider], mode: "api-key", source: "profile" };
  });
}

const respond = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const request = (n = 0) => {
  const [url, init] = fetchMock.mock.calls[n];
  return { url, headers: init.headers, body: JSON.parse(init.body) };
};

function hostAdapter(id: string, autoSelectPriority?: number) {
  const provider = {
    id,
    model: `${id}-model`,
    embed: vi.fn(async () => [1, 0]),
    embedBatch: vi.fn(async (texts: string[]) => texts.map(() => [0, 1])),
  };
  const create = vi.fn(async (_options: object) => ({ provider }));
  const adapter = { id, defaultModel: `${id}-default`, autoSelectPriority, create };
  registry.adapters.push(adapter);
  return { ...adapter, provider };
}

beforeEach(() => {
  auth.mockReset();
  fetchMock.mockReset();
  registry.adapters = [];
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("resolveApiKey", () => {
  const profiles = (map: Record<string, { mode: string; apiKey: string }>, fallback?: object) =>
    auth.mockImplementation(async ({ profileId }) => {
      const found = profileId ? map[profileId] : fallback;
      if (!found) throw new Error("not found");
      return found;
    });

  it("prefers the default API-key profile over the chat auth order", async () => {
    profiles(
      { "openai:default": { mode: "api-key", apiKey: "sk-key" } },
      { mode: "oauth", apiKey: "subscription" },
    );
    expect(await resolveApiKey("openai", cfg, "/agent")).toBe("sk-key");
    expect(auth.mock.calls[0][0]).toMatchObject({
      agentDir: "/agent",
      profileId: "openai:default",
      lockedProfile: true,
    });
  });

  it("finds another API-key profile named in the config", async () => {
    profiles({
      "openai:default": { mode: "oauth", apiKey: "subscription" },
      "openai:work": { mode: "api-key", apiKey: "sk-work" },
    });
    const config = {
      auth: { profiles: { "openai:work": { provider: "openai", mode: "api_key" } } },
    } as OpenClawConfig;
    expect(await resolveApiKey("openai", config)).toBe("sk-work");
  });

  it("falls back to the environment but never to a subscription", async () => {
    profiles({}, { mode: "api-key", apiKey: "sk-env" });
    expect(await resolveApiKey("openai", cfg)).toBe("sk-env");
    profiles({}, { mode: "oauth", apiKey: "subscription" });
    expect(await resolveApiKey("openai", cfg)).toBeNull();
    profiles({});
    expect(await resolveApiKey("openai", cfg)).toBeNull();
  });
});

describe("resolveTextEmbedder", () => {
  it("auto prefers OpenAI, then Gemini, then the host's providers by priority", async () => {
    hostAdapter("explicit-only");
    hostAdapter("second", 40);
    hostAdapter("first", 10);
    withKeys({ openai: "sk", google: "g" });
    expect(await resolveTextEmbedder("auto", { cfg })).toMatchObject({
      id: "openai",
      model: "text-embedding-3-small",
    });
    withKeys({ google: "g" });
    expect(await resolveTextEmbedder("auto", { cfg })).toMatchObject({
      id: "gemini",
      model: "gemini-embedding-001",
    });
    withKeys({});
    expect((await resolveTextEmbedder("auto", { cfg })).id).toBe("first");
  });

  it("explains what was tried when nothing is available", async () => {
    withKeys({});
    await expect(resolveTextEmbedder("auto", { cfg })).rejects.toThrow(
      /openai: no API key.*gemini: no API key/,
    );
    await expect(resolveTextEmbedder("openai", { cfg })).rejects.toThrow('"openai" is unavailable');
    await expect(resolveTextEmbedder("nope", { cfg })).rejects.toThrow(
      'Unknown embedding provider "nope"',
    );
  });

  it("uses the host's generic contract for other providers", async () => {
    const { create, provider } = hostAdapter("voyage");
    const embedder = await resolveTextEmbedder("voyage", { cfg, agentDir: "/agent" }, "voyage-4");
    expect(create).toHaveBeenCalledWith({ config: cfg, agentDir: "/agent", model: "voyage-4" });
    expect(await embedder.embedQuery("q")).toEqual([1, 0]);
    expect(await embedder.embedDocuments(["a", "b"])).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(provider.embed).toHaveBeenCalledWith("q", { inputType: "query" });
    expect(provider.embedBatch).toHaveBeenCalledWith(["a", "b"], { inputType: "document" });

    await resolveTextEmbedder("voyage", { cfg });
    expect(create.mock.lastCall![0]).toMatchObject({ model: "voyage-default" });
  });

  it("rejects malformed vectors", async () => {
    const { provider } = hostAdapter("odd");
    const embedder = await resolveTextEmbedder("odd", { cfg });
    provider.embed.mockResolvedValueOnce([]);
    await expect(embedder.embedQuery("q")).rejects.toThrow("invalid vector");
    provider.embed.mockResolvedValueOnce([1, Number.NaN]);
    await expect(embedder.embedQuery("q")).rejects.toThrow("invalid vector");
    provider.embedBatch.mockResolvedValueOnce([[1]]);
    await expect(embedder.embedDocuments(["a", "b"])).rejects.toThrow("1 vectors for 2 texts");
  });
});

describe("OpenAI", () => {
  beforeEach(() => withKeys({ openai: "sk-test" }));

  it("sends a batch and restores its order", async () => {
    respond({
      data: [
        { index: 1, embedding: [2] },
        { index: 0, embedding: [1] },
      ],
    });
    const embedder = await resolveTextEmbedder("openai", { cfg }, "text-embedding-3-large");
    expect(await embedder.embedDocuments(["a", "b"])).toEqual([[1], [2]]);
    expect(request()).toMatchObject({
      url: "https://api.openai.com/v1/embeddings",
      headers: { Authorization: "Bearer sk-test" },
      body: { model: "text-embedding-3-large", input: ["a", "b"] },
    });
  });

  it("uses a configured endpoint, but not the ChatGPT subscription backend", async () => {
    respond({ data: [{ index: 0, embedding: [1] }] });
    const withUrl = (baseUrl: string) =>
      ({ models: { providers: { openai: { baseUrl } } } }) as unknown as OpenClawConfig;
    for (const url of ["http://localhost:8080/v1/", "https://chatgpt.com/backend-api"]) {
      await (await resolveTextEmbedder("openai", { cfg: withUrl(url) })).embedQuery("q");
    }
    expect(request(0).url).toBe("http://localhost:8080/v1/embeddings");
    expect(request(1).url).toBe("https://api.openai.com/v1/embeddings");
  });

  it("shortens a text that is over every provider's limit", async () => {
    respond({ data: [{ index: 0, embedding: [1] }] });
    await (await resolveTextEmbedder("openai", { cfg })).embedQuery("x".repeat(100_000));
    expect(request().body.input[0]).toHaveLength(16_000);
  });

  it("reports API errors and unexpected responses", async () => {
    const embedder = await resolveTextEmbedder("openai", { cfg });
    respond({ error: "credit_balance_exhausted" }, 429);
    await expect(embedder.embedQuery("q")).rejects.toThrow(/429.*credit_balance_exhausted/);
    respond({ error: "proxy page" });
    await expect(embedder.embedQuery("q")).rejects.toThrow('missing "data" array');
    respond({ data: [{ index: 0, embedding: ["1"] }] });
    await expect(embedder.embedQuery("q")).rejects.toThrow("not a number");
  });

  it("does not call the API for nothing", async () => {
    expect(await (await resolveTextEmbedder("openai", { cfg })).embedDocuments([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Gemini", () => {
  beforeEach(() => withKeys({ google: "AIza-test" }));

  it("embeds queries and documents into their own sub-spaces", async () => {
    const embedder = await resolveTextEmbedder("gemini", { cfg }, "gemini:gemini-embedding-001");
    respond({ embedding: { values: [1] } });
    expect(await embedder.embedQuery("q")).toEqual([1]);
    respond({ embeddings: [{ values: [1] }, { values: [2] }] });
    expect(await embedder.embedDocuments(["a", "b"])).toEqual([[1], [2]]);

    expect(request(0).url).toMatch(/models\/gemini-embedding-001:embedContent$/);
    expect(request(0).headers["x-goog-api-key"]).toBe("AIza-test");
    expect(request(0).body.taskType).toBe("RETRIEVAL_QUERY");
    expect(request(1).body.requests.map((r: any) => r.taskType)).toEqual([
      "RETRIEVAL_DOCUMENT",
      "RETRIEVAL_DOCUMENT",
    ]);
  });

  it("splits batches at the API's limit of 100", async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      const { requests } = JSON.parse(init.body);
      return new Response(JSON.stringify({ embeddings: requests.map(() => ({ values: [1] })) }));
    });
    const embedder = await resolveTextEmbedder("gemini", { cfg });
    const texts = Array.from({ length: 250 }, (_, i) => `text ${i}`);
    expect(await embedder.embedDocuments(texts)).toHaveLength(250);
    expect(fetchMock.mock.calls.map((_, i) => request(i).body.requests.length)).toEqual([
      100, 100, 50,
    ]);
  });

  it("reports API errors and unexpected responses", async () => {
    const embedder = await resolveTextEmbedder("gemini", { cfg });
    respond({}, 403);
    await expect(embedder.embedQuery("q")).rejects.toThrow("Gemini Embeddings API error 403");
    respond({});
    await expect(embedder.embedQuery("q")).rejects.toThrow('missing "embedding" object');
    await expect(embedder.embedDocuments(["a", "b"])).rejects.toThrow('missing "embeddings" array');
  });
});
