/**
 * Smoke test: plugin loads against the pinned OpenClaw SDK without crashing
 * and exposes the registrations the host expects.
 *
 * This is the SDK-contract canary. If upstream OpenClaw renames an api method
 * we intercept, harness.ts's hard preconditions fail loudly before tests run.
 * If a registration point disappears from the plugin, the assertions below
 * catch it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin } from "./harness.ts";
import { constantEmbedding } from "./fixtures.ts";

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => {
  const adapter = {
    id: "openai",
    defaultModel: "text-embedding-3-small",
    autoSelectPriority: 20,
    create: vi.fn(async () => ({
      provider: {
        id: "openai",
        model: "text-embedding-3-small",
        embedQuery: vi.fn(async () => constantEmbedding()),
        embedBatch: vi.fn(async (texts: string[]) => texts.map(() => constantEmbedding())),
      },
    })),
  };
  return {
    getMemoryEmbeddingProvider: vi.fn(() => adapter),
    listMemoryEmbeddingProviders: vi.fn(() => [adapter]),
  };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
});

describe("smoke: plugin registers against pinned OpenClaw SDK", () => {
  it("boots through capturePluginRegistration without throwing", () => {
    const boot = bootPlugin();
    boots.push(boot);
    expect(boot.toolFactories.length).toBeGreaterThan(0);
    expect(typeof boot.api.registerTool).toBe("function");
  });

  it("registers exactly one tool factory with all five memory tools", () => {
    const boot = bootPlugin();
    boots.push(boot);
    expect(boot.toolFactories).toHaveLength(1);
    expect(boot.toolFactories[0]!.names).toEqual([
      "memory_store",
      "memory_search",
      "memory_get",
      "memory_feedback",
      "memory_browse",
    ]);
  });

  it("registers the gateway:startup hook", () => {
    const boot = bootPlugin();
    boots.push(boot);
    expect(boot.hooks.find((h) => h.event === "gateway:startup")).toBeDefined();
  });

  it("registers a before_agent_reply listener via api.on", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const listener = boot.events.find((e) => e.event === "before_agent_reply");
    expect(listener, "before_agent_reply listener missing").toBeDefined();
    expect(typeof listener!.handler).toBe("function");
  });

  it("registers the startup service", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const startup = boot.services.find((s) => s.id === "formative-memory-startup");
    expect(startup, "formative-memory-startup service missing").toBeDefined();
  });

  it("registers all three runtime slash commands", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const names = boot.commands.map((c) => c.name).sort();
    expect(names).toEqual(["memory-cleanup", "memory-migrate", "memory-sleep"]);
  });

  it("registers the associative-memory context engine", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const engine = boot.contextEngines.find((e) => e.id === "associative-memory");
    expect(engine).toBeDefined();
    const built = engine!.factory();
    expect(built.info.id).toBe("associative-memory");
    expect(typeof built.assemble).toBe("function");
    expect(typeof built.afterTurn).toBe("function");
    expect(typeof built.compact).toBe("function");
  });

  it("materializes the tool factory into five callable tools", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const tools = boot.tools();
    expect(tools.map((t) => t.name)).toEqual([
      "memory_store",
      "memory_search",
      "memory_get",
      "memory_feedback",
      "memory_browse",
    ]);
    for (const tool of tools) {
      expect(tool.description).toBeTypeOf("string");
      expect(tool.parameters).toBeDefined();
      expect(tool.execute).toBeTypeOf("function");
    }
  });

  it("registers a memory prompt section builder", () => {
    const boot = bootPlugin();
    boots.push(boot);
    expect(boot.memoryPromptSections).toHaveLength(1);
    const lines = boot.memoryPromptSections[0]!({
      availableTools: new Set([
        "memory_store",
        "memory_search",
        "memory_get",
        "memory_feedback",
        "memory_browse",
      ]),
    });
    expect(lines.join("\n")).toContain("memory_store");
  });
});
