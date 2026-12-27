/**
 * Formative Memory: an associative memory plugin for OpenClaw.
 *
 * This file connects the plugin to the host. The memory itself is in
 * workspace.ts.
 */

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { resolveDefaultAgentId } from "openclaw/plugin-sdk/agent-runtime";
import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { type AssociativeMemoryConfig, memoryConfigSchema } from "./config.ts";
import {
  formatConsolidationErrorNotification,
  formatConsolidationNotification,
  formatDetailedReport,
  formatMergeSkippedNotice,
  formatPendingVectorsNotice,
  formatTemporalErrorNotification,
  formatTemporalNotification,
} from "./consolidation-notification.ts";
import { applyTemporalTransitions } from "./consolidation-steps.ts";
import {
  CONTEXT_ENGINE_ID,
  createContextEngine,
  createInactiveContextEngine,
} from "./context-engine.ts";
import { type CronService, includesSystemEventToken, reconcileCronJob } from "./cron-utils.ts";
import { createLogger, type Logger } from "./logger.ts";
import { buildMemoryPrompt } from "./prompt.ts";
import { createMemoryTools, TOOL_NAMES } from "./tools.ts";
import { TurnLedgers } from "./turn-memory-ledger.ts";
import { MemoryWorkspace } from "./workspace.ts";

/** The schedule: OpenClaw automations that send these texts to the main session. */
const CONSOLIDATION_JOB = {
  name: "Associative Memory Consolidation",
  tag: "[managed-by=formative-memory.consolidation]",
  description: "Full consolidation: decay, reinforce, merge, prune, promote.",
  expr: "0 3 * * *",
  token: "__associative_memory_consolidation__",
};
const TEMPORAL_JOB = {
  name: "Associative Memory Temporal Transitions",
  tag: "[managed-by=formative-memory.temporal]",
  description: "Transition temporal states: future→present→past.",
  // Consolidation covers this at night.
  expr: "0 15 * * *",
  token: "__associative_memory_temporal_transitions__",
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resolveMemoryDir(dbPath: string, workspaceDir: string | undefined): string {
  if (dbPath === "~" || dbPath.startsWith("~/")) return join(homedir(), dbPath.slice(1));
  return isAbsolute(dbPath) ? dbPath : resolve(workspaceDir ?? ".", dbPath);
}

type ServedAgent = { agentId?: string; agentDir?: string; workspaceDir?: string };

/**
 * The agent this memory belongs to: the host's default agent. One database holds
 * one agent's memories, so other agents on the same host are left alone rather
 * than shown someone else's.
 */
function resolveServedAgent(api: OpenClawPluginApi, cfg: OpenClawConfig): ServedAgent {
  const agentId = resolveServedAgentId(cfg);
  if (!agentId) return {}; // nothing to choose from: serve the first one that shows up
  return {
    agentId,
    agentDir: api.runtime.agent.resolveAgentDir(cfg, agentId),
    workspaceDir: api.runtime.agent.resolveAgentWorkspaceDir(cfg, agentId),
  };
}

/**
 * The host names no default when several agents are configured. The choice must
 * then not depend on which agent happens to run first, or a helper agent takes
 * the memory after a restart. The system agent owns the host's own background
 * work, including our language model calls.
 */
function resolveServedAgentId(cfg: OpenClawConfig): string | undefined {
  try {
    return resolveDefaultAgentId(cfg);
  } catch {
    const agents = cfg.agents as
      | {
          defaults?: { systemAgent?: { agentId?: string } };
          entries?: Record<string, unknown>;
          list?: { id: string }[];
        }
      | undefined;
    const systemAgent = agents?.defaults?.systemAgent?.agentId;
    if (systemAgent) return systemAgent;
    const ids = [
      ...Object.keys(agents?.entries ?? {}),
      ...(agents?.list ?? []).map((agent) => agent.id),
    ];
    return ids.includes("main") ? "main" : ids[0];
  }
}

async function registerCronJobs(cron: CronService, logger: Logger): Promise<void> {
  const existing = await cron.list({ includeDisabled: true });
  for (const job of [CONSOLIDATION_JOB, TEMPORAL_JOB]) {
    try {
      await reconcileCronJob(
        cron,
        existing,
        {
          name: job.name,
          description: `${job.tag} ${job.description}`,
          enabled: true,
          schedule: { kind: "cron", expr: job.expr },
          sessionTarget: "main",
          wakeMode: "now",
          payload: { kind: "systemEvent", text: job.token },
        },
        job.tag,
        logger,
      );
    } catch (err) {
      logger.warn(`Could not schedule "${job.name}": ${errorText(err)}`);
    }
  }
}

/** Run consolidation and say what the user should hear about it, if anything. */
async function consolidateAndReport(
  workspace: MemoryWorkspace,
  config: AssociativeMemoryConfig,
  logger: Logger,
): Promise<string | null> {
  const result = await workspace.consolidate();
  logger.debug(`consolidation: ${formatDetailedReport(result)}`);
  const { backfill } = workspace;
  const parts = [
    await formatConsolidationNotification(result, {
      level: config.consolidation.notification,
      llm: await workspace.getLlm(),
      logger,
    }),
    formatPendingVectorsNotice(
      // An unfinished but working backfill is not a problem to report.
      backfill?.lastError ? backfill.pending() : 0,
      backfill?.lastError ?? null,
      config.consolidation,
    ),
    formatMergeSkippedNotice(result.mergeError, config.consolidation),
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

const plugin = {
  id: "formative-memory",
  name: "Formative Memory",
  description: "Biologically-inspired associative memory with consolidation and temporal awareness",

  register(api: OpenClawPluginApi) {
    const config = memoryConfigSchema.parse(api.pluginConfig ?? {});
    const logger = createLogger({ verbose: config.verbose, host: api.logger });
    const ledgers = new TurnLedgers();
    const getOpenClawConfig = () => api.runtime.config.current() as OpenClawConfig;

    // Created on first use, since the host also registers plugins only to list
    // what they offer.
    let workspace: MemoryWorkspace | null = null;
    let served: ServedAgent | null = null;
    let stateDir: string | undefined;
    const ignoredAgents = new Set<string>();

    const servedAgent = () => (served ??= resolveServedAgent(api, getOpenClawConfig()));

    const serves = (ctx: ServedAgent | undefined): boolean => {
      const { agentId, agentDir, workspaceDir } = ctx ?? {};
      const known = servedAgent();
      if (agentDir && !known.agentDir) served = { agentId, agentDir, workspaceDir };
      const agent = servedAgent();
      const other =
        agentDir && agent.agentDir
          ? agentDir !== agent.agentDir
          : agentId && agent.agentId && agentId !== agent.agentId;
      if (!other) return true;
      const name = agentId ?? agentDir!;
      if (!ignoredAgents.has(name)) {
        ignoredAgents.add(name);
        logger.info(`Not active for ${name}: this memory serves the default agent only`);
      }
      return false;
    };

    const getWorkspace = (): MemoryWorkspace => {
      const agent = servedAgent();
      return (workspace ??= new MemoryWorkspace({
        config,
        getOpenClawConfig,
        hostLlm: api.runtime.llm,
        memoryDir: resolveMemoryDir(config.dbPath, agent.workspaceDir),
        workspaceDir: agent.workspaceDir,
        agentDir: agent.agentDir,
        stateDir,
        logger,
      }));
    };

    api.registerTool(
      (ctx) => {
        if (!serves(ctx)) return null;
        const sessionKey = ctx.sessionKey ?? ctx.sessionId;
        return createMemoryTools(
          () => getWorkspace().manager,
          () => getWorkspace().logPath(),
          () => (sessionKey ? ledgers.current(sessionKey) : undefined),
        );
      },
      { names: TOOL_NAMES },
    );

    api.registerMemoryCapability({
      promptBuilder: ({ availableTools }) =>
        buildMemoryPrompt(availableTools, workspace?.salience() ?? null),
    });

    if (api.config.plugins?.entries?.["memory-core"]?.enabled !== false) {
      logger.warn(
        "OpenClaw's memory-core is still enabled. On hosts before 2026.12 its memory_search replaces ours, and its nightly job keeps running. " +
          "Set plugins.entries.memory-core.enabled to false.",
      );
    }
    const activeMemoryEnabled = api.config.plugins?.entries?.["active-memory"]?.enabled === true;
    if (activeMemoryEnabled) {
      logger.warn(
        "OpenClaw's Active Memory is enabled too. Both inject memories before each reply, so the same ones appear twice. " +
          "Recall limits are reduced; to avoid the overlap, set plugins.entries.active-memory.enabled to false.",
      );
    }

    api.registerContextEngine(CONTEXT_ENGINE_ID, (ctx) =>
      serves(ctx)
        ? createContextEngine({
            getManager: () => getWorkspace().manager,
            ledgers,
            isKeywordOnly: () => getWorkspace().isKeywordOnly(),
            isDegraded: () => getWorkspace().isDegraded(),
            logger,
            getLogPath: () => getWorkspace().logPath(),
            autoRecall: config.autoRecall,
            autoCapture: config.autoCapture,
            onCaptureQueued: () => void getWorkspace().capture.run(),
            activeMemoryEnabled,
          })
        : createInactiveContextEngine(),
    );

    // -- Commands --

    const command = (name: string, description: string, run: () => Promise<string>) =>
      api.registerCommand({
        name,
        description,
        async handler(ctx) {
          if (!serves({ agentId: ctx.agentId })) {
            return {
              text: "This agent has no memory of its own: it belongs to the default agent.",
            };
          }
          try {
            return { text: await run() };
          } catch (err) {
            logger.warn(`/${name} failed`, err);
            return { text: `/${name} failed: ${errorText(err)}` };
          }
        },
      });

    command("memory-status", "Show how memory is doing: search mode, backlog, last runs", () =>
      getWorkspace().status(),
    );
    command(
      "memory-sleep",
      "Run memory consolidation (strengthens associations, merges duplicates, cleans up)",
      async () =>
        (await consolidateAndReport(getWorkspace(), config, logger)) ??
        "Memory consolidation complete.",
    );
    command(
      "memory-reembed",
      "Drop all memory vectors and create them again, for example after changing the embedding model",
      () => getWorkspace().reembed(),
    );
    command(
      "memory-migrate",
      "Import memories from memory-core files again (runs automatically on first start)",
      async () => {
        const result = await getWorkspace().migrate({ again: true });
        if (result.status !== "completed") return `Migration: ${result.status}`;
        const errors = result.errors?.length ? ` (${result.errors.length} errors)` : "";
        return `Migration complete: imported ${result.segmentsImported} memories from ${result.filesFound} files${errors}`;
      },
    );
    command("memory-cleanup", "Remove file-based memory instructions from AGENTS.md", async () => {
      const result = await getWorkspace().cleanup({ again: true });
      return result.status === "cleaned"
        ? `Workspace cleanup: modified ${result.filesModified?.join(", ")}`
        : `Workspace cleanup: ${result.status}`;
    });

    // -- Scheduled work --

    api.on("gateway_start", async (_event, ctx) => {
      const cron = ctx.getCron?.();
      if (!cron) {
        logger.warn("OpenClaw's scheduler is not available: consolidation will not run nightly");
        return;
      }
      try {
        await registerCronJobs(cron, logger);
      } catch (err) {
        logger.warn(`Could not schedule consolidation: ${errorText(err)}`);
      }
    });

    // The jobs arrive here as a turn in the main session. Claiming the turn
    // keeps the trigger text from reaching the language model.
    api.on(
      "before_agent_reply",
      async (event, ctx) => {
        // Hosts before 2026.12 deliver scheduled events with the "heartbeat" trigger.
        if (ctx.trigger !== "cron" && ctx.trigger !== "heartbeat") return;
        if (!serves({ agentId: ctx.agentId })) return;

        if (includesSystemEventToken(event.cleanedBody, CONSOLIDATION_JOB.token)) {
          try {
            const text = await consolidateAndReport(getWorkspace(), config, logger);
            return { handled: true, reply: text ? { text } : undefined, reason: "memory-sleep" };
          } catch (err) {
            logger.warn("Scheduled consolidation failed", err);
            const text = formatConsolidationErrorNotification(err, config.consolidation);
            return { handled: true, reply: text ? { text } : undefined, reason: "memory-sleep" };
          }
        }

        if (includesSystemEventToken(event.cleanedBody, TEMPORAL_JOB.token)) {
          try {
            const memory = getWorkspace();
            const db = memory.manager.getDatabase();
            const count = db.transaction(() => applyTemporalTransitions(db, logger));
            const text = await formatTemporalNotification(count, {
              level: config.temporal.notification,
              llm: await memory.getLlm(),
              logger,
            });
            return { handled: true, reply: text ? { text } : undefined, reason: "memory-temporal" };
          } catch (err) {
            logger.warn("Scheduled temporal transitions failed", err);
            const text = formatTemporalErrorNotification(err, config.temporal);
            return { handled: true, reply: text ? { text } : undefined, reason: "memory-temporal" };
          }
        }
        return;
      },
      { eligibleTriggers: ["cron", "heartbeat"] },
    );

    api.registerService({
      id: "formative-memory-startup",
      start(ctx) {
        stateDir = ctx.stateDir;
        // In the background: a slow model or provider must not delay the gateway.
        void getWorkspace()
          .startup()
          .catch((err) => logger.warn("Startup tasks failed", err));
      },
      async stop() {
        const closing = workspace;
        workspace = null;
        await closing?.close();
      },
    });
  },
};

export default plugin;
