/**
 * Integration test harness.
 *
 * Boots the plugin through OpenClaw's real `capturePluginRegistration` so
 * registration goes through the same `buildPluginApi` machinery the gateway
 * uses in production. Embedding + LLM calls are still mocked at the module
 * boundary so the harness needs no network or API keys.
 *
 * See docs/integration-test-strategy.md for the strategy decision.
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
export type CapturedCommand = { name: string; description?: string; handler: (...args: any[]) => any };
export type CapturedContextEngine = { id: string; factory: () => any };

export interface BootResult {
  tmpDir: string;
  agentDir: string;
  workspaceDir: string;
  api: OpenClawPluginApi;
  toolFactories: CapturedToolFactory[];
  hooks: CapturedHook[];
  commands: CapturedCommand[];
  contextEngines: CapturedContextEngine[];
  memoryPromptSections: Array<(args: { availableTools: Set<string> }) => string[]>;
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
  const commands: CapturedCommand[] = [];
  const contextEngines: CapturedContextEngine[] = [];
  const memoryPromptSections: BootResult["memoryPromptSections"] = [];

  let api!: OpenClawPluginApi;

  capturePluginRegistration({
    register(realApi) {
      api = realApi;
      // The real api-builder leaves pluginConfig undefined; inject ours
      // before delegating to the plugin's register().
      (realApi as any).pluginConfig = {
        dbPath: join(tmpDir, "memory"),
        ...opts.pluginConfig,
      };
      if (opts.config) {
        Object.assign(realApi.config as any, opts.config);
      }

      // Intercept factory-style registerTool so we can call it later with
      // a context. capturePluginRegistration only records inline tools.
      const origRegisterTool = realApi.registerTool.bind(realApi);
      (realApi as any).registerTool = (toolOrFactory: any, options?: any) => {
        if (typeof toolOrFactory === "function") {
          toolFactories.push({
            factory: toolOrFactory,
            names: options?.names ?? [],
          });
        }
        return origRegisterTool(toolOrFactory, options);
      };

      const origHook = realApi.registerHook?.bind(realApi);
      if (origHook) {
        (realApi as any).registerHook = (event: string, handler: any) => {
          hooks.push({ event, handler });
          return origHook(event, handler);
        };
      }

      const origCmd = (realApi as any).registerCommand?.bind(realApi);
      if (origCmd) {
        (realApi as any).registerCommand = (cmd: any) => {
          commands.push({ name: cmd.name, description: cmd.description, handler: cmd.handler });
          return origCmd(cmd);
        };
      }

      const origCtx = (realApi as any).registerContextEngine?.bind(realApi);
      if (origCtx) {
        (realApi as any).registerContextEngine = (id: string, factory: any) => {
          contextEngines.push({ id, factory });
          return origCtx(id, factory);
        };
      }

      const origPrompt = (realApi as any).registerMemoryPromptSection?.bind(realApi);
      if (origPrompt) {
        (realApi as any).registerMemoryPromptSection = (builder: any) => {
          memoryPromptSections.push(builder);
          return origPrompt(builder);
        };
      }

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
    commands,
    contextEngines,
    memoryPromptSections,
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
