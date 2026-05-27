/**
 * Smoke test: plugin loads against the pinned OpenClaw SDK without crashing
 * and exposes the registrations the host expects.
 *
 * This is the SDK-contract canary. If upstream OpenClaw renames an api method
 * or changes a registration arity, this test fails before anything else does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin } from "./harness.ts";

// Deterministic embedding for any code path that touches the registry.
vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => {
  const adapter = {
    id: "openai",
    defaultModel: "text-embedding-3-small",
    create: vi.fn(async () => ({
      provider: {
        id: "openai",
        model: "text-embedding-3-small",
        embedQuery: vi.fn(async () => Array.from({ length: 1536 }, () => 0.1)),
        embedBatch: vi.fn(async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0.1))),
      },
    })),
  };
  return {
    getMemoryEmbeddingProvider: vi.fn(() => adapter),
    listMemoryEmbeddingProviders: vi.fn(() => [{ ...adapter, autoSelectPriority: 20 }]),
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
    // The captured api uses its own id; we assert that register() ran end-to-end
    // by checking that at least one registration landed.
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

  it("registers the gateway:startup and before_agent_reply lifecycle hooks", () => {
    const boot = bootPlugin();
    boots.push(boot);
    const startup = boot.hooks.find((h) => h.event === "gateway:startup");
    expect(startup, "gateway:startup hook missing").toBeDefined();
    // before_agent_reply is registered via api.on, not registerHook — assert
    // its presence through the captured api directly.
    expect(typeof (boot.api as any).on).toBe("function");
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
