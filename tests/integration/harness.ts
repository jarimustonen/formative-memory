/**
 * Integration test harness.
 *
 * Boots the plugin through OpenClaw's real `capturePluginRegistration` so
 * registration goes through the same `buildPluginApi` machinery the gateway
 * uses in production. Embedding + LLM calls are still mocked at the module
 * boundary so the harness needs no network or API keys.
 *
 * See docs/integration-test-strategy.md for the strategy decision.
 *
 * Why we monkey-patch the captured api:
 * - `capturePluginRegistration` does not record factory-style `registerTool`
 *   registrations in its returned `tools[]` array. We wrap registerTool to
 *   capture the factory so tests can drive it with a real context.
 * - `createCapturedPluginRegistration` does not accept `pluginConfig`. We
 *   mutate `realApi.pluginConfig` before delegating to the plugin's
 *   register() so the plugin's TypeBox `memoryConfigSchema.parse(...)` call
 *   sees a valid object.
 * - We also wrap `registerHook`, `registerCommand`, `registerContextEngine`,
 *   `registerMemoryPromptSection`, `registerService`, and `api.on` so tests
 *   can assert against captured registrations. Each wrapper asserts the
 *   underlying SDK method exists; a missing method fails loudly with a
 *   clear "SDK contract drift" message instead of silently producing an
 *   empty captured array.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capturePluginRegistration } from "openclaw/plugin-sdk/testing";
import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk";
import plugin from "../../src/index.ts";

export type CapturedToolFactory = {
  factory: (ctx: any) => AnyAgentTool[];
  names: string[];
};

export type CapturedHook = { event: string; handler: (...args: any[]) => any };
export type CapturedEvent = { event: string; handler: (...args: any[]) => any };
export type CapturedCommand = { name: string; description?: string; handler: (...args: any[]) => any };
export type CapturedContextEngine = { id: string; factory: () => any };
export type CapturedService = { id: string; spec: Record<string, unknown> };

export interface BootResult {
  tmpDir: string;
  agentDir: string;
  workspaceDir: string;
  api: OpenClawPluginApi;
  toolFactories: CapturedToolFactory[];
  hooks: CapturedHook[];
  /** Listeners registered via `api.on(event, handler)` — e.g. before_agent_reply. */
  events: CapturedEvent[];
  commands: CapturedCommand[];
  contextEngines: CapturedContextEngine[];
  memoryPromptSections: Array<(args: { availableTools: Set<string> }) => string[]>;
  services: CapturedService[];
  cleanup: () => void;

  /**
   * Materialize the registered tool factory into concrete tools.
   * Calls the captured factory with a context that points at the tmpDir.
   */
  tools(): AnyAgentTool[];
  tool(name: string): AnyAgentTool;
}

export interface BootOptions {
  pluginConfig?: Record<string, unknown>;
  /** Override the OpenClawConfig passed into the captured api. */
  config?: Record<string, unknown>;
}

/**
 * Hard precondition: the captured api must expose `methodName` as a function.
 * If upstream renames or removes a method we intercept, fail loudly here
 * rather than letting tests pass with empty captured arrays.
 */
function requireApiMethod(api: any, methodName: string): void {
  if (typeof api[methodName] !== "function") {
    throw new Error(
      `OpenClaw SDK contract drift: api.${methodName} is not a function. ` +
        `The harness in tests/integration/harness.ts intercepts this method; ` +
        `upstream may have renamed or removed it. Update the harness to match.`,
    );
  }
}

/**
 * Boot the plugin through the real OpenClaw plugin API builder. Returns
 * captured registrations and a cleanup() to remove the tmpDir.
 */
export function bootPlugin(opts: BootOptions = {}): BootResult {
  const tmpDir = mkdtempSync(join(tmpdir(), "amem-int-"));
  const agentDir = join(tmpDir, "agent");
  const workspaceDir = join(tmpDir, "workspace");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });

  const toolFactories: CapturedToolFactory[] = [];
  const hooks: CapturedHook[] = [];
  const events: CapturedEvent[] = [];
  const commands: CapturedCommand[] = [];
  const contextEngines: CapturedContextEngine[] = [];
  const memoryPromptSections: BootResult["memoryPromptSections"] = [];
  const services: CapturedService[] = [];

  let api!: OpenClawPluginApi;

  capturePluginRegistration({
    register(realApi) {
      api = realApi;

      // Inject pluginConfig: createCapturedPluginRegistration does not thread
      // it through, and the plugin's register() calls memoryConfigSchema.parse
      // on it synchronously.
      (realApi as any).pluginConfig = {
        dbPath: join(tmpDir, "memory"),
        ...opts.pluginConfig,
      };
      if (opts.config) {
        Object.assign(realApi.config as any, opts.config);
      }

      // Hard preconditions: if any intercepted method is gone, fail loudly
      // before plugin.register() runs.
      for (const name of [
        "registerTool",
        "registerHook",
        "registerCommand",
        "registerContextEngine",
        "registerMemoryPromptSection",
        "registerService",
        "on",
      ]) {
        requireApiMethod(realApi, name);
      }

      const origRegisterTool = (realApi as any).registerTool.bind(realApi);
      (realApi as any).registerTool = (toolOrFactory: any, options?: any) => {
        if (typeof toolOrFactory === "function") {
          toolFactories.push({ factory: toolOrFactory, names: options?.names ?? [] });
        }
        return origRegisterTool(toolOrFactory, options);
      };

      const origHook = (realApi as any).registerHook.bind(realApi);
      (realApi as any).registerHook = (...args: unknown[]) => {
        hooks.push({ event: args[0] as string, handler: args[1] as any });
        return origHook(...args);
      };

      const origOn = (realApi as any).on.bind(realApi);
      (realApi as any).on = (...args: unknown[]) => {
        events.push({ event: args[0] as string, handler: args[1] as any });
        return origOn(...args);
      };

      const origCmd = (realApi as any).registerCommand.bind(realApi);
      (realApi as any).registerCommand = (cmd: any) => {
        commands.push({ name: cmd.name, description: cmd.description, handler: cmd.handler });
        return origCmd(cmd);
      };

      const origCtx = (realApi as any).registerContextEngine.bind(realApi);
      (realApi as any).registerContextEngine = (...args: unknown[]) => {
        contextEngines.push({ id: args[0] as string, factory: args[1] as any });
        return origCtx(...args);
      };

      const origPrompt = (realApi as any).registerMemoryPromptSection.bind(realApi);
      (realApi as any).registerMemoryPromptSection = (builder: any) => {
        memoryPromptSections.push(builder);
        return origPrompt(builder);
      };

      // The plugin prefers registerMemoryCapability({ promptBuilder }) when the host has it.
      const origCapability = (realApi as any).registerMemoryCapability?.bind(realApi);
      if (origCapability) {
        (realApi as any).registerMemoryCapability = (capability: any) => {
          if (capability?.promptBuilder) memoryPromptSections.push(capability.promptBuilder);
          return origCapability(capability);
        };
      }

      const origService = (realApi as any).registerService.bind(realApi);
      (realApi as any).registerService = (spec: any) => {
        services.push({ id: spec?.id ?? "<anonymous>", spec });
        return origService(spec);
      };

      plugin.register(realApi as any);
    },
  });

  const cleanup = () => {
    rmSync(tmpDir, { recursive: true, force: true });
  };

  const tools = (): AnyAgentTool[] => {
    if (toolFactories.length === 0) return [];
    return toolFactories[0]!.factory({
      workspaceDir,
      agentDir,
      config: api.config,
    });
  };

  return {
    tmpDir,
    agentDir,
    workspaceDir,
    api,
    toolFactories,
    hooks,
    events,
    commands,
    contextEngines,
    memoryPromptSections,
    services,
    cleanup,
    tools,
    tool(name) {
      const found = tools().find((t) => t.name === name);
      if (!found) throw new Error(`tool not found: ${name}`);
      return found;
    },
  };
}

/**
 * Parse a tool's JSON content envelope into a plain object.
 * Plugin tools return `{ content: [{ type: "text", text: "<json>" }] }`.
 */
export function parseToolResult<T = unknown>(result: any): T {
  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") {
    throw new Error(`unexpected tool result shape: ${JSON.stringify(result)}`);
  }
  return JSON.parse(text) as T;
}
