import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_LEVELS } from "./config.ts";
import plugin from "./index.ts";
import { TOOL_NAMES } from "./tools.ts";

vi.mock("openclaw/plugin-sdk/agent-runtime", () => ({
  resolveDefaultAgentId: (cfg: any) => {
    if (cfg.noDefaultAgent) throw new Error("no default agent");
    return "main";
  },
}));
vi.mock("./embedding-providers.ts", () => ({
  resolveTextEmbedder: async () => ({
    id: "test",
    model: "test",
    embedQuery: async () => [1, 0],
    embedDocuments: async (texts: string[]) => texts.map(() => [1, 0]),
  }),
}));

const manifest = JSON.parse(readFileSync("openclaw.plugin.json", "utf8"));
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const CONSOLIDATION = "__associative_memory_consolidation__";

let dir: string;
let services: any[];

function register(pluginConfig: object = {}, cfg: object = {}) {
  const on: Record<string, { handler: Function; options: any }> = {};
  const commands: Record<string, any> = {};
  let toolFactory!: Function;
  let engineFactory!: Function;
  let engineId = "";
  let capability: any;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  plugin.register({
    pluginConfig: { dbPath: join(dir, "memory"), ...pluginConfig },
    config: cfg,
    logger,
    runtime: {
      config: { current: () => cfg },
      agent: {
        resolveAgentDir: (_cfg: unknown, id: string) => `/agents/${id}`,
        resolveAgentWorkspaceDir: () => join(dir, "workspace"),
      },
      llm: { complete: async () => ({ text: "[]", provider: "p", model: "m" }) },
    },
    registerTool: (factory: Function) => (toolFactory = factory),
    registerMemoryCapability: (value: unknown) => (capability = value),
    registerContextEngine: (id: string, factory: Function) => {
      engineId = id;
      engineFactory = factory;
    },
    registerCommand: (command: any) => (commands[command.name] = command),
    registerService: (service: any) => services.push(service),
    on: (name: string, handler: Function, options: unknown) => (on[name] = { handler, options }),
  } as any);
  const tool = async (name: string, params: object, ctx: object = {}) => {
    const tools = toolFactory({ agentDir: "/agents/main", sessionKey: "k1", ...ctx });
    const result = await tools.find((t: any) => t.name === name).execute("call", params);
    return result.details;
  };
  const cron = (body: string, trigger = "cron") =>
    on.before_agent_reply.handler({ cleanedBody: body }, { trigger });
  return { on, commands, toolFactory, engineFactory, engineId, capability, logger, tool, cron };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "plugin-"));
  services = [];
});
afterEach(async () => {
  for (const service of services) await service.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("manifest", () => {
  it("matches what the plugin registers", () => {
    const { commands, engineId } = register();
    expect(manifest.id).toBe(plugin.id);
    expect(manifest.version).toBe(packageJson.version);
    // OpenClaw writes the plugin id to plugins.slots.contextEngine.
    expect(engineId).toBe(manifest.id);
    expect(manifest.contracts.tools).toEqual(TOOL_NAMES);
    const aliases = manifest.commandAliases.map((alias: any) => alias.name);
    expect(aliases.sort()).toEqual(Object.keys(commands).sort());
  });

  it("accepts every notification level the plugin understands", () => {
    const { consolidation, temporal } = manifest.configSchema.properties;
    for (const { properties } of [consolidation, temporal]) {
      expect(properties.notification.enum).toEqual([...NOTIFICATION_LEVELS]);
    }
  });
});

describe("tools", () => {
  it("store, find, read, list and rate memories", async () => {
    const { tool } = register();
    const stored = await tool("memory_store", { content: "The boat is blue", type: "fact" });
    expect(stored).not.toHaveProperty("embedding");
    const found = await tool("memory_search", { query: "boat" });
    expect(found).toMatchObject({ mode: "hybrid", results: [{ content: "The boat is blue" }] });
    expect(await tool("memory_get", { id: stored.id_short })).toMatchObject({ id: stored.id });
    expect(await tool("memory_get", { id: "ffffffff" })).toMatchObject({
      error: "Memory not found",
    });
    expect(await tool("memory_browse", {})).toHaveLength(1);
    await tool("memory_feedback", { memory_id: stored.id, rating: 5 });
    expect(readFileSync(join(dir, "memory", "retrieval.log"), "utf8")).toContain("feedback");
  });

  it("say when search is keyword-only by choice", async () => {
    const { tool } = register({ requireEmbedding: false });
    const stored = await tool("memory_store", { content: "The boat is blue", type: "fact" });
    expect(stored).not.toHaveProperty("embedding");
    const found = await tool("memory_search", { query: "boat" });
    expect(found.mode).toBe("bm25-only");
    expect(found).not.toHaveProperty("warning");
  });
});

it("connects tool use, recall and the finished turn", async () => {
  const { tool, engineFactory } = register();
  const ctx = { agentDir: "/agents/main" };
  await tool("memory_store", { content: "The boat is blue", type: "fact" });
  const params = { sessionId: "s1", sessionKey: "k1" };
  const assembled = await engineFactory(ctx).assemble({ ...params, messages: [], prompt: "boat" });
  expect(assembled.systemPromptAddition).toContain("The boat is blue");
  await tool("memory_search", { query: "boat" });
  const messages = [
    { role: "user", content: "boat" },
    { role: "assistant", content: "It is blue" },
  ];
  const commit = { ...params, messages, advancementKey: "t1" };
  expect(await engineFactory(ctx).commitTurn(commit)).toEqual({ status: "committed" });
  expect(await engineFactory(ctx).commitTurn(commit)).toEqual({ status: "duplicate" });
});

describe("other agents on the host", () => {
  it("get no tools, no memories and are not recorded", async () => {
    const { tool, toolFactory, engineFactory } = register();
    await tool("memory_store", { content: "The boat is blue", type: "fact" });
    const other = { agentDir: "/agents/other" };
    expect(toolFactory(other)).toBeNull();
    const engine = engineFactory(other);
    const messages = [{ role: "user", content: "boat" }];
    expect(await engine.assemble({ sessionId: "s", messages, prompt: "boat" })).toEqual({
      messages,
      estimatedTokens: 0,
    });
    expect(await engine.commitTurn({})).toEqual({ status: "committed" });
  });

  it("cannot run its commands or scheduled jobs", async () => {
    const { commands, on } = register();
    const { text } = await commands["memory-status"].handler({ agentId: "other" });
    expect(text).toContain("belongs to the default agent");
    expect((await commands["memory-status"].handler({ agentId: "main" })).text).toContain(
      "Memories",
    );
    const ctx = { trigger: "cron", agentId: "other" };
    const event = { cleanedBody: CONSOLIDATION };
    expect(await on.before_agent_reply.handler(event, ctx)).toBeUndefined();
  });

  it.each([
    [{ entries: { helper: {}, main: {} } }, "main"],
    [{ entries: { main: {}, sys: {} }, defaults: { systemAgent: { agentId: "sys" } } }, "sys"],
    [{ list: [{ id: "helper" }, { id: "main" }] }, "main"],
    [{ entries: { first: {}, second: {} } }, "first"],
  ])("do not get the memory by running first when no default is marked", (agents, served) => {
    const { toolFactory } = register({}, { noDefaultAgent: true, agents });
    expect(toolFactory({ agentDir: "/agents/helper" })).toBeNull();
    expect(toolFactory({ agentDir: "/agents/second" })).toBeNull();
    expect(toolFactory({ agentDir: `/agents/${served}` })).toHaveLength(5);
  });

  it("are the ones that come second when no agents are configured", () => {
    const { toolFactory } = register({}, { noDefaultAgent: true });
    expect(toolFactory({ agentDir: "/agents/a" })).toHaveLength(5);
    expect(toolFactory({ agentDir: "/agents/b" })).toBeNull();
    expect(toolFactory({ agentDir: "/agents/a" })).toHaveLength(5);
  });
});

describe("schedule", () => {
  it("registers its jobs when the gateway starts", async () => {
    const { on, logger } = register();
    const cron = { list: vi.fn(async () => []), add: vi.fn(async (_job: any) => {}) };
    await on.gateway_start.handler({}, { getCron: () => cron });
    expect(cron.add.mock.calls.map(([job]) => job.payload.text)).toEqual([
      CONSOLIDATION,
      "__associative_memory_temporal_transitions__",
    ]);
    logger.warn.mockClear();
    await on.gateway_start.handler({}, {});
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("handles its own events and nothing else", async () => {
    const { cron, on, tool } = register();
    expect(on.before_agent_reply.options).toEqual({ eligibleTriggers: ["cron", "heartbeat"] });
    await tool("memory_store", { content: "The boat is blue", type: "fact" });
    expect(await cron("What is new?")).toBeUndefined();
    expect(await cron(CONSOLIDATION, "user")).toBeUndefined();
    const prefixed = `[cron:123 Associative Memory Consolidation] ${CONSOLIDATION}`;
    for (const [body, trigger] of [
      [prefixed, "cron"],
      [CONSOLIDATION, "heartbeat"],
    ]) {
      expect(await cron(body, trigger)).toMatchObject({ handled: true, reply: undefined });
    }
    expect(await cron("__associative_memory_temporal_transitions__")).toMatchObject({
      handled: true,
    });
  });
});

describe("commands", () => {
  it("report their result", async () => {
    const { commands } = register();
    const run = async (name: string) => (await commands[name].handler({})).text;
    expect(await run("memory-status")).toContain("semantic and keyword, test/test");
    expect(await run("memory-sleep")).toBe("Memory consolidation complete.");
    expect(await run("memory-reembed")).toContain("Embedded 0 memories");
    expect(await run("memory-migrate")).toBe("Migration: no_files");
    expect(await run("memory-cleanup")).toBe("Workspace cleanup: clean");
  });

  it("report failures instead of throwing", async () => {
    const { commands } = register({ dbPath: "/dev/null/memory" });
    expect((await commands["memory-status"].handler({})).text).toMatch(/^\/memory-status failed: /);
  });
});

it("tells the agent about its tools and the user's preferences", async () => {
  const { capability, tool } = register();
  const prompt = (tools: string[]) =>
    capability.promptBuilder({ availableTools: new Set(tools) }).join("\n");
  expect(prompt([])).toBe("");
  expect(prompt(TOOL_NAMES)).toContain("`memory_store` (save)");
  services[0].start({ stateDir: dir });
  await tool("memory_browse", {});
  expect(prompt(TOOL_NAMES)).toContain("<user_memory_preferences>");
});

it("warns about OpenClaw's own memory plugins when they are left on", () => {
  const entries = (memoryCore: boolean, activeMemory: boolean) => ({
    plugins: {
      entries: {
        "memory-core": { enabled: memoryCore },
        "active-memory": { enabled: activeMemory },
      },
    },
  });
  expect(register({}, entries(true, true)).logger.warn).toHaveBeenCalledTimes(2);
  expect(register({}, entries(false, false)).logger.warn).not.toHaveBeenCalled();
});
