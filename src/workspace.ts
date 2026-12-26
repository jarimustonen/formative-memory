/**
 * The memory of one agent: its database, embedding provider, language model and
 * the background work that belongs to them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { isAbortError, resolveConsolidationTimeoutMs } from "./abort.ts";
import { AutoCapture } from "./auto-capture.ts";
import type { AssociativeMemoryConfig } from "./config.ts";
import {
  type ConsolidationResult,
  MergeUnavailableError,
  runConsolidation,
} from "./consolidation.ts";
import { EmbeddingBackfill } from "./embedding-backfill.ts";
import { EmbeddingCircuitBreaker } from "./embedding-circuit-breaker.ts";
import { resolveTextEmbedder, type TextEmbedder } from "./embedding-providers.ts";
import { type LlmCall, resolveLlm } from "./llm.ts";
import type { Logger } from "./logger.ts";
import { MemoryManager } from "./memory-manager.ts";
import {
  buildEnrichmentPrompt,
  cleanupWorkspaceFiles,
  type EnrichFn,
  type MigrationResult,
  parseEnrichmentResponse,
  runMigration,
  type WorkspaceCleanupResult,
} from "./migration-service.ts";
import { ensureSalienceFile, readSalienceContent } from "./salience.ts";

/** How long a failed provider lookup is reused before trying again. */
const RESOLVE_RETRY_MS = 60_000;
/** How recent an embedding failure still counts as "degraded". */
const DEGRADED_WINDOW_MS = 60_000;
/** The host gives a stopping plugin a few seconds. */
const CLOSE_TIMEOUT_MS = 5_000;

const STATE_PROVIDER = "embedding_provider_id";
const STATE_MODEL = "embedding_model";
const STATE_DIMENSIONS = "embedding_dimensions";

export type MemoryWorkspaceOptions = {
  config: AssociativeMemoryConfig;
  getOpenClawConfig: () => OpenClawConfig;
  hostLlm: OpenClawPluginApi["runtime"]["llm"];
  memoryDir: string;
  /** The agent's workspace, where legacy memory files and AGENTS.md live. */
  workspaceDir?: string;
  agentDir?: string;
  stateDir?: string;
  logger: Logger;
};

export class MemoryWorkspace {
  readonly manager: MemoryManager;
  readonly memoryDir: string;
  readonly capture: AutoCapture;
  /** Null when embeddings are switched off. */
  readonly backfill: EmbeddingBackfill | null;
  private readonly options: MemoryWorkspaceOptions;
  private readonly logger: Logger;
  private readonly breaker: EmbeddingCircuitBreaker;
  private embedder: Promise<TextEmbedder> | null = null;
  private resolveFailure: { error: Error; at: number } | null = null;
  /** Counts /memory-reembed runs, to tell vectors of the previous set apart. */
  private vectorSet = 0;
  private consolidating: Promise<ConsolidationResult> | null = null;
  private starting: Promise<void> | null = null;
  private readonly abort = new AbortController();
  private closed = false;

  constructor(options: MemoryWorkspaceOptions) {
    this.options = options;
    this.logger = options.logger;
    this.memoryDir = options.memoryDir;
    this.breaker = new EmbeddingCircuitBreaker({
      onStateChange: (from, to) =>
        to === "OPEN"
          ? this.logger.warn(`Embeddings: ${from} → OPEN, using keyword search only`)
          : this.logger.info(`Embeddings: ${from} → ${to}`),
      onLateSettlement: (outcome) =>
        this.logger.debug(`Embedding call settled after its timeout (${outcome})`),
    });

    const { config } = options;
    this.manager = new MemoryManager(
      this.memoryDir,
      config.requireEmbedding
        ? {
            embedQuery: (text) => this.embedOne((e) => e.embedQuery(text)),
            embedDocument: (text) =>
              this.embedOne(async (e) => (await e.embedDocuments([text]))[0]),
          }
        : null,
      this.logger,
      config.logQueries,
    );
    this.backfill = config.requireEmbedding
      ? new EmbeddingBackfill({
          db: this.manager.getDatabase(),
          embedDocuments: (texts) => this.embedMany(texts),
          getDimensions: () => this.dimensions(),
          logger: this.logger,
        })
      : null;
    this.capture = new AutoCapture({
      manager: this.manager,
      getLlm: () => this.getLlm(),
      getSalienceContent: () => this.salience(),
      logger: this.logger,
    });
  }

  /**
   * Stop background work and close the database. Work that is waiting for a
   * model gets a moment to end; whatever it leaves undone is still queued in the
   * database for the next start.
   */
  async close(): Promise<void> {
    this.closed = true;
    this.abort.abort();
    this.backfill?.stop();
    this.capture.stop();
    const work = [this.backfill?.idle(), this.capture.idle(), this.consolidating, this.starting];
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise((done) => (timer = setTimeout(done, CLOSE_TIMEOUT_MS)));
    await Promise.race([Promise.allSettled(work), patience]);
    clearTimeout(timer);
    this.manager.close();
  }

  salience(): string | null {
    return readSalienceContent(this.memoryDir, this.logger);
  }

  logPath(): string {
    return join(this.memoryDir, "retrieval.log");
  }

  isDegraded(): boolean {
    return (
      this.backfill !== null &&
      (this.breaker.isBm25Only() || this.manager.wasRecentlyDegraded(DEGRADED_WINDOW_MS))
    );
  }

  isKeywordOnly(): boolean {
    return this.manager.keywordOnly || this.isDegraded();
  }

  /** Calls end when the workspace is closed. */
  async getLlm(): Promise<LlmCall> {
    const { config, agentDir, hostLlm } = this.options;
    const llm = await resolveLlm({
      config: config.llm,
      cfg: this.options.getOpenClawConfig(),
      agentDir,
      host: hostLlm,
      logger: this.logger,
    });
    const { signal } = this.abort;
    return (prompt, options = {}) =>
      llm(prompt, {
        ...options,
        signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      });
  }

  // -- Embeddings --

  private state(key: string): string | null {
    return this.manager.getDatabase().getState(key) || null;
  }

  private dimensions(): number | null {
    return Number(this.state(STATE_DIMENSIONS)) || null;
  }

  /**
   * The provider and model the stored vectors came from. Vectors of different
   * models cannot be compared, so this wins over automatic selection. A database
   * without vectors is not bound to anything.
   */
  private identity(): { provider: string; model: string | null } | null {
    const provider = this.state(STATE_PROVIDER);
    if (!provider || !this.manager.getDatabase().hasEmbeddings()) return null;
    return { provider, model: this.state(STATE_MODEL) };
  }

  private getEmbedder(): Promise<TextEmbedder> {
    if (this.resolveFailure && Date.now() - this.resolveFailure.at < RESOLVE_RETRY_MS) {
      return Promise.reject(this.resolveFailure.error);
    }
    this.embedder ??= this.resolveEmbedder(this.identity()).then(
      (embedder) => {
        this.resolveFailure = null;
        return embedder;
      },
      (error: Error) => {
        this.embedder = null;
        this.resolveFailure = { error, at: Date.now() };
        throw error;
      },
    );
    return this.embedder;
  }

  private async resolveEmbedder(
    identity: { provider: string; model: string | null } | null,
  ): Promise<TextEmbedder> {
    const { config, agentDir } = this.options;
    const wanted = config.embedding;
    const model = wanted.model?.replace(/^gemini:/, "");
    if (identity && wanted.provider !== "auto") {
      const sameModel = !model || !identity.model || model === identity.model;
      if (wanted.provider !== identity.provider || !sameModel) {
        throw new Error(
          `The stored vectors come from ${identity.provider}/${identity.model ?? "default"}, but the configuration asks for ${wanted.provider}/${model ?? "default"}. ` +
            "Run /memory-reembed to switch, or restore the earlier setting.",
        );
      }
    }
    const provider = identity?.provider ?? wanted.provider;
    const effectiveModel =
      (wanted.provider === "auto" ? undefined : model) ?? identity?.model ?? undefined;
    return resolveTextEmbedder(
      provider,
      { cfg: this.options.getOpenClawConfig(), agentDir },
      effectiveModel,
    );
  }

  /** One text while someone is waiting: short timeout, behind the circuit breaker. */
  private async embedOne(call: (embedder: TextEmbedder) => Promise<number[]>): Promise<number[]> {
    try {
      return await this.embedWith(
        (embedder) => this.breaker.call(() => call(embedder)),
        (vector) => vector,
      );
    } finally {
      this.backfill?.schedule();
    }
  }

  /**
   * Outside a conversation there is time to wait, so the provider's own longer
   * timeout applies. A success also ends keyword-only mode right away.
   */
  private async embedMany(texts: string[]): Promise<number[][]> {
    const vectors = await this.embedWith(
      (embedder) => embedder.embedDocuments(texts),
      ([first]) => first,
    );
    this.breaker.reset();
    return vectors;
  }

  private async embedWith<T>(
    call: (embedder: TextEmbedder) => Promise<T>,
    sample: (result: T) => number[],
  ): Promise<T> {
    const { vectorSet } = this;
    const embedder = await this.getEmbedder();
    let result: T;
    try {
      result = await call(embedder);
    } catch (err) {
      // Look the credentials up again next time: they may have changed.
      if (vectorSet === this.vectorSet) this.embedder = null;
      throw err;
    }
    if (this.closed) throw new Error("The memory was closed");
    // A vector requested before /memory-reembed must not end up among the new ones.
    if (vectorSet !== this.vectorSet) throw new Error("The embedding model was just changed");
    this.rememberIdentity(embedder, sample(result));
    return result;
  }

  private rememberIdentity(embedder: TextEmbedder, vector: number[]): void {
    const values = {
      [STATE_PROVIDER]: embedder.id,
      [STATE_MODEL]: embedder.model,
      [STATE_DIMENSIONS]: String(vector.length),
    };
    const db = this.manager.getDatabase();
    for (const [key, value] of Object.entries(values)) {
      if (db.getState(key) !== value) db.setState(key, value);
    }
  }

  /**
   * Drop all vectors and embed everything again, with the configured provider
   * or, in auto mode, the first available one. Nothing is dropped unless that
   * provider works.
   */
  async reembed(): Promise<string> {
    if (!this.backfill) return "Embeddings are switched off (requireEmbedding is false).";
    const embedder = await this.resolveEmbedder(null);
    await embedder.embedQuery("test");

    await this.backfill.idle();

    const db = this.manager.getDatabase();
    this.vectorSet++;
    db.transaction(() => {
      db.deleteAllEmbeddings();
      for (const key of [STATE_PROVIDER, STATE_MODEL, STATE_DIMENSIONS]) db.deleteState(key);
    });
    this.embedder = Promise.resolve(embedder);
    this.resolveFailure = null;
    const embedded = await this.backfill.run();
    const left = this.backfill.pending();
    return (
      `Embedded ${embedded} memories with ${embedder.id}/${embedder.model}.` +
      (left > 0 ? ` ${left} more will follow in the background.` : "")
    );
  }

  // -- Consolidation --

  /**
   * One consolidation at a time. Missing vectors are filled in first, because
   * duplicates are found by comparing them.
   */
  consolidate(): Promise<ConsolidationResult> {
    this.consolidating ??= this.runConsolidation().finally(() => {
      this.consolidating = null;
    });
    return this.consolidating;
  }

  private async runConsolidation(): Promise<ConsolidationResult> {
    // Stop before the host gives up on the hook we are running in.
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(resolveConsolidationTimeoutMs(this.options.getOpenClawConfig())),
    ]);
    await this.backfill?.run();
    void this.capture.run();
    const llm = await this.getLlm();
    return runConsolidation({
      db: this.manager.getDatabase(),
      logger: this.logger,
      signal,
      embedder: this.backfill ? async (text) => (await this.embedMany([text]))[0] : undefined,
      mergeContentProducer: async (a, b) => {
        const prompt = `Merge these two memory notes into a single, concise note that preserves all information. Return ONLY the merged content text, nothing else.\n\nMemory A (${a.type}):\n${a.content}\n\nMemory B (${b.type}):\n${b.content}`;
        try {
          return { content: (await llm(prompt, { signal })).trim(), type: a.type };
        } catch (err) {
          if (isAbortError(err) && signal.aborted) throw err;
          throw new MergeUnavailableError(err);
        }
      },
    });
  }

  // -- Startup work and maintenance commands --

  /** Runs once per start, in the background. */
  startup(): Promise<void> {
    this.starting ??= this.runStartup();
    return this.starting;
  }

  private async runStartup(): Promise<void> {
    ensureSalienceFile(this.memoryDir, this.logger);
    try {
      const cleanup = await this.cleanup();
      if (cleanup.status === "cleaned") {
        this.logger.info(`Workspace cleanup: modified ${cleanup.filesModified?.join(", ")}`);
      }
      const migration = await this.migrate();
      if (migration.status === "completed") {
        this.logger.info(
          `Migration: imported ${migration.segmentsImported} memories from ${migration.filesFound} files`,
        );
      }
    } catch (err) {
      if (this.closed) return;
      this.logger.warn("Startup tasks failed", err);
    }
    if (this.closed) return;
    await this.backfill?.run();
    await this.capture.run();
  }

  async cleanup(options: { again?: boolean } = {}): Promise<WorkspaceCleanupResult> {
    const { workspaceDir } = this.options;
    if (!workspaceDir) return { status: "skipped" };
    if (options.again) this.dbState.set("workspace_cleanup_completed_at", "");
    return cleanupWorkspaceFiles({
      workspaceDir,
      dbState: this.dbState,
      llm: async (prompt) =>
        (await this.getLlm())(prompt, { maxTokens: 16_000, timeoutMs: 180_000 }),
      logger: this.logger,
    });
  }

  async migrate(options: { again?: boolean } = {}): Promise<MigrationResult> {
    const { workspaceDir, agentDir, stateDir } = this.options;
    if (!workspaceDir) return { status: "skipped" };
    if (options.again) this.dbState.set("migration_completed_at", "");
    const llm = await this.getLlm();
    const language = detectUserLanguage(workspaceDir);
    const enrich: EnrichFn = async (segments) =>
      parseEnrichmentResponse(
        await llm(buildEnrichmentPrompt(segments, language), {
          maxTokens: 16_000,
          timeoutMs: 180_000,
        }),
      );
    const db = this.manager.getDatabase();
    // Old transcripts are only worth a model call per exchange for a new memory.
    const importSessions = options.again || this.manager.stats().total === 0;
    return runMigration({
      workspaceDir,
      stateDir: stateDir ?? workspaceDir,
      // Vectors are filled in afterwards in batches instead of one by one.
      store: (params) =>
        this.manager.store({
          ...params,
          temporal_anchor: params.temporal_anchor ?? undefined,
          deferEmbedding: true,
        }),
      updateStrength: (id, strength) => db.updateStrength(id, strength),
      dbState: this.dbState,
      enrich,
      logger: this.logger,
      sessionsDir: importSessions && agentDir ? join(agentDir, "sessions") : undefined,
      llmCall: (prompt) => llm(prompt),
    });
  }

  private get dbState() {
    const db = this.manager.getDatabase();
    return {
      get: (key: string) => db.getState(key),
      set: (key: string, value: string) => db.setState(key, value),
    };
  }

  /** What `/memory-status` answers. */
  async status(): Promise<string> {
    const stats = this.manager.stats();
    const db = this.manager.getDatabase();
    const lines = [`Memories: ${stats.total}, associations: ${stats.associations}`];
    if (this.backfill) {
      let search: string;
      try {
        await this.embedMany(["status check"]);
        search = `semantic and keyword, ${this.state(STATE_PROVIDER)}/${this.state(STATE_MODEL)}`;
      } catch (err) {
        search = `keyword only. ${err instanceof Error ? err.message : String(err)}`;
      }
      lines.push(`Search: ${search}`, `Waiting for a vector: ${this.backfill.pending()}`);
      if (this.backfill.lastError) lines.push(`Last embedding error: ${this.backfill.lastError}`);
    } else {
      lines.push("Search: keyword only (requireEmbedding is false)");
    }
    lines.push(
      `Turns waiting for auto-capture: ${db.countPendingCaptures()}`,
      `Last turn recorded: ${db.getLastCommittedTurnAt() ?? "never"}`,
      `Last consolidation: ${db.getState("last_consolidation_at") ?? "never"}`,
      `Database: ${this.memoryDir}`,
    );
    return lines.join("\n");
  }
}

/** The first language listed in the user's USER.md ("Languages: Finnish (native)"). */
function detectUserLanguage(workspaceDir: string): string | undefined {
  try {
    const content = readFileSync(join(workspaceDir, "USER.md"), "utf-8");
    const match = content.match(/(?:Kielet|Languages?)\s*[:：]\s*(\S+)/i);
    return match?.[1]?.replace(/[,;]$/, "");
  } catch {
    return undefined;
  }
}
