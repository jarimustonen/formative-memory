import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryConfigSchema } from "./config.ts";
import type { TextEmbedder } from "./embedding-providers.ts";
import { nullLogger } from "./logger.ts";
import { MemoryWorkspace } from "./workspace.ts";

const resolveTextEmbedder = vi.hoisted(() => vi.fn());
vi.mock("./embedding-providers.ts", () => ({ resolveTextEmbedder }));

let dir: string;
let open: MemoryWorkspace[];
const complete = vi.fn();
const logger = { ...nullLogger, warn: vi.fn() };

function workspace(config: Record<string, unknown> = {}) {
  const ws = new MemoryWorkspace({
    config: memoryConfigSchema.parse(config),
    getOpenClawConfig: () => ({}),
    hostLlm: { complete } as any,
    memoryDir: join(dir, "memory"),
    workspaceDir: join(dir, "workspace"),
    logger,
  });
  open.push(ws);
  return ws;
}

/** Install a provider that works until `fail` is set. */
function provider(id = "openai", model = "small", size = 3) {
  const state = { fail: null as Error | null };
  const vector = () => {
    if (state.fail) throw state.fail;
    return Array.from({ length: size }, () => 1);
  };
  const embedder: TextEmbedder = {
    id,
    model,
    embedQuery: vi.fn(async () => vector()),
    embedDocuments: vi.fn(async (texts: string[]) => texts.map(vector)),
  };
  resolveTextEmbedder.mockImplementation(async () => embedder);
  return Object.assign(state, embedder);
}

const remember = (ws: MemoryWorkspace, content: string) =>
  ws.manager.store({ content, type: "fact", source: "agent_tool" });
const vectorOf = (ws: MemoryWorkspace, id: string) => ws.manager.getDatabase().getEmbedding(id);

beforeEach(() => {
  vi.clearAllMocks();
  resolveTextEmbedder.mockReset();
  complete.mockReset().mockResolvedValue({ text: "[]", provider: "p", model: "m" });
  dir = mkdtempSync(join(tmpdir(), "workspace-"));
  mkdirSync(join(dir, "workspace"));
  open = [];
});
afterEach(async () => {
  for (const ws of open) await ws.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("storing while embeddings fail", () => {
  it.each([
    ["the provider refuses", (p: { fail: Error | null }) => (p.fail = new Error("429"))],
    ["no provider is available", () => resolveTextEmbedder.mockRejectedValue(new Error("no key"))],
  ])("keeps the memory when %s, and fills in the vector later", async (_name, breakIt) => {
    const embeddings = provider();
    breakIt(embeddings);
    const ws = workspace();
    const { id } = await remember(ws, "The boat is blue");
    expect(vectorOf(ws, id)).toBeNull();
    expect(ws.manager.isMissingEmbedding(id)).toBe(true);
    const [hit] = await ws.manager.search("boat");
    expect(hit.memory.id).toBe(id);
    expect(ws.isDegraded()).toBe(true);
    expect(await ws.status()).toMatch(/Search: keyword only[^]*Waiting for a vector: 1/);

    provider();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 60_000);
    expect(await ws.backfill!.run()).toBe(1);
    expect(vectorOf(ws, id)).toEqual([1, 1, 1]);
    expect(await ws.status()).toMatch(/semantic and keyword, openai\/small[^]*vector: 0/);
    vi.restoreAllMocks();
  });

  it("looks credentials up again after a failure, but not for every request", async () => {
    const embeddings = provider();
    const ws = workspace();
    await remember(ws, "one");
    await remember(ws, "two");
    expect(resolveTextEmbedder).toHaveBeenCalledOnce();
    embeddings.fail = new Error("401 key revoked");
    await remember(ws, "three");
    embeddings.fail = null;
    await remember(ws, "four");
    expect(resolveTextEmbedder).toHaveBeenCalledTimes(2);

    resolveTextEmbedder.mockReset().mockRejectedValue(new Error("no key"));
    const other = workspace({ dbPath: "x" });
    await remember(other, "five");
    await remember(other, "six");
    expect(resolveTextEmbedder).toHaveBeenCalledOnce();
  });
});

it("adds the vector by itself after a single failed store", async () => {
  vi.useFakeTimers();
  try {
    const embeddings = provider();
    const ws = workspace();
    embeddings.fail = new Error("429");
    const { id } = await remember(ws, "The boat is blue");
    embeddings.fail = null;
    await vi.advanceTimersByTimeAsync(61_000);
    expect(vectorOf(ws, id)).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("closes without losing a memory whose vector is on its way", async () => {
  const embeddings = provider();
  let answer!: (vectors: number[][]) => void;
  vi.mocked(embeddings.embedDocuments).mockReturnValueOnce(new Promise((done) => (answer = done)));
  const ws = workspace();
  const storing = remember(ws, "The boat is blue");
  await vi.waitFor(() => expect(embeddings.embedDocuments).toHaveBeenCalled());
  await ws.close();
  answer([[1, 1, 1]]);
  await storing;
  const again = workspace();
  open = [again];
  await again.backfill!.run();
  expect(again.backfill!.pending()).toBe(0);
  expect(again.manager.stats().total).toBe(1);
});

it("ends waiting model calls when it is closed", async () => {
  provider();
  complete.mockImplementation(
    ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  );
  const ws = workspace();
  await remember(ws, "User prefers tabs over spaces");
  await remember(ws, "User prefers tabs, not spaces");
  const consolidation = ws.consolidate();
  await vi.waitFor(() => expect(complete).toHaveBeenCalled());
  const startedAt = Date.now();
  await ws.close();
  open = [];
  expect(Date.now() - startedAt).toBeLessThan(2000);
  expect(await consolidation).toMatchObject({ aborted: true });
});

it("sends nothing anywhere when requireEmbedding is false", async () => {
  provider();
  const ws = workspace({ requireEmbedding: false });
  await remember(ws, "The boat is blue");
  expect(await ws.manager.search("boat")).toHaveLength(1);
  await ws.consolidate();
  expect(resolveTextEmbedder).not.toHaveBeenCalled();
  expect(ws.isDegraded()).toBe(false);
  expect(ws.isKeywordOnly()).toBe(true);
  expect(await ws.status()).toContain("requireEmbedding is false");
  expect(await ws.reembed()).toContain("switched off");
});

describe("the provider the vectors came from", () => {
  async function withVectors() {
    provider("gemini", "old-model");
    const ws = workspace();
    const { id } = await remember(ws, "The boat is blue");
    await ws.close();
    open = [];
    resolveTextEmbedder.mockClear();
    return id;
  }

  it("is kept in auto mode", async () => {
    await withVectors();
    await workspace().manager.search("boat");
    expect(resolveTextEmbedder).toHaveBeenCalledWith("gemini", expect.anything(), "old-model");
  });

  it("is not mixed with another one, and storing still works", async () => {
    await withVectors();
    const ws = workspace({ embedding: { provider: "openai" } });
    const { id } = await remember(ws, "The car is red");
    expect(vectorOf(ws, id)).toBeNull();
    expect(resolveTextEmbedder).not.toHaveBeenCalled();
    expect(await ws.status()).toContain("/memory-reembed");
  });

  it("is ignored when no vectors are left", async () => {
    const id = await withVectors();
    const ws = workspace();
    ws.manager.getDatabase().deleteMemory(id);
    provider("openai", "small");
    await remember(ws, "The car is red");
    expect(resolveTextEmbedder).toHaveBeenCalledWith("auto", expect.anything(), undefined);
    expect(ws.manager.getDatabase().getState("embedding_provider_id")).toBe("openai");
  });

  it("is replaced by /memory-reembed", async () => {
    const id = await withVectors();
    provider("openai", "large", 5);
    const ws = workspace({ embedding: { provider: "openai", model: "large" } });
    expect(await ws.reembed()).toBe("Embedded 1 memories with openai/large.");
    expect(vectorOf(ws, id)).toHaveLength(5);
    expect(ws.manager.getDatabase().getState("embedding_dimensions")).toBe("5");
  });

  it("does not leak vectors requested before /memory-reembed into the new set", async () => {
    await withVectors();
    const old = provider("gemini", "old-model");
    const ws = workspace({ embedding: { provider: "auto" } });
    let answer!: (vectors: number[][]) => void;
    vi.mocked(old.embedDocuments).mockReturnValueOnce(new Promise((done) => (answer = done)));
    const storing = remember(ws, "The car is red");
    await vi.waitFor(() => expect(old.embedDocuments).toHaveBeenCalled());
    provider("openai", "small", 5);
    await ws.reembed();
    answer([[9, 9, 9]]);
    const { id } = await storing;
    expect(vectorOf(ws, id)).toHaveLength(5); // from reembed, not the late answer
  });

  it("does not let a slow lookup of the old provider into the new set", async () => {
    await withVectors();
    const old = provider("gemini", "old-model", 5);
    let found!: (embedder: TextEmbedder) => void;
    resolveTextEmbedder.mockReturnValueOnce(new Promise((done) => (found = done)));
    const ws = workspace();
    const storing = remember(ws, "The car is red");
    provider("openai", "small", 5);
    await ws.reembed();
    found(old);
    const { id } = await storing;
    const db = ws.manager.getDatabase();
    expect(db.getState("embedding_provider_id")).toBe("openai");
    expect(vi.mocked(old.embedDocuments)).toHaveBeenCalled();
    expect(vectorOf(ws, id)).toHaveLength(5); // from reembed, not from the old provider
  });

  it("stays when /memory-reembed cannot reach the new provider", async () => {
    const id = await withVectors();
    provider("openai").fail = new Error("401");
    const ws = workspace({ embedding: { provider: "openai" } });
    await expect(ws.reembed()).rejects.toThrow("401");
    expect(vectorOf(ws, id)).toEqual([1, 1, 1]);
  });
});

describe("consolidate()", () => {
  const duplicates = async (ws: MemoryWorkspace) => {
    await remember(ws, "User prefers tabs over spaces");
    await remember(ws, "User prefers tabs, not spaces");
  };

  it("fills in vectors first and gives the merged memory one too", async () => {
    const embeddings = provider();
    embeddings.fail = new Error("429");
    const ws = workspace();
    await duplicates(ws);
    embeddings.fail = null;
    complete.mockResolvedValue({ text: "Tabs, not spaces", provider: "p", model: "m" });
    const result = await ws.consolidate();
    expect(result.summary.merged).toBe(1);
    const merged = ws.manager.getDatabase().getConsolidatedMemories()[0];
    expect(merged.content).toBe("Tabs, not spaces");
    expect(vectorOf(ws, merged.id)).not.toBeNull();
    expect(ws.backfill!.pending()).toBe(0);
  });

  it("does everything but merging when the language model fails", async () => {
    provider();
    const ws = workspace();
    await duplicates(ws);
    complete.mockRejectedValue(new Error("no model"));
    const result = await ws.consolidate();
    expect(result).toMatchObject({ ok: true, mergeError: "no model" });
    expect(result.summary).toMatchObject({ decayed: 2, merged: 0 });
    expect(ws.manager.getDatabase().getState("last_consolidation_at")).toBeTruthy();
  });

  it("runs once at a time, so that decay is not applied twice", async () => {
    provider();
    const ws = workspace();
    await remember(ws, "The boat is blue");
    await Promise.all([ws.consolidate(), ws.consolidate()]);
    expect(ws.manager.getDatabase().getAllMemories()[0].strength).toBeCloseTo(0.906);
  });
});

describe("startup()", () => {
  it("imports old memory files in one embedding batch and cleans up AGENTS.md", async () => {
    const embeddings = provider();
    const agents = join(dir, "workspace", "AGENTS.md");
    writeFileSync(agents, `# Agent\nBe kind.\nWrite daily notes to memory/YYYY-MM-DD.md\n`);
    writeFileSync(
      join(dir, "workspace", "MEMORY.md"),
      "# Boat\n\nThe boat is painted blue.\n\n# Car\n\nThe car is parked in Kerava.\n",
    );
    complete.mockImplementation(async ({ messages }) => ({
      text: messages[0].content.startsWith("You are editing")
        ? "# Agent\nBe kind. Always.\n"
        : "[]",
      provider: "p",
      model: "m",
    }));
    const ws = workspace();
    await ws.startup();
    expect(readFileSync(agents, "utf8")).toBe("# Agent\nBe kind. Always.\n");
    expect(ws.manager.stats().total).toBeGreaterThan(0);
    expect(ws.backfill!.pending()).toBe(0);
    expect(embeddings.embedDocuments).toHaveBeenCalledOnce();
    expect(ws.salience()).toContain("Memory Salience Profile");
  });
});
