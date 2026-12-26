/**
 * Auto-capture: extracts durable facts from finished turns with a language
 * model and stores them as memories.
 *
 * Turns wait in the database (committed_turns.capture_text) until extraction
 * succeeds, so neither a model outage nor a restart loses them. Extraction runs
 * in the background and never delays a reply.
 */

import { buildExtractionPrompt, parseExtractionResponse } from "./fact-extraction.ts";
import type { LlmCall } from "./llm.ts";
import type { Logger } from "./logger.ts";
import type { MemoryManager } from "./memory-manager.ts";

const MAX_ATTEMPTS = 6;
/** Wait after attempt n: 5 min, 10 min, 20 min … about 5 hours in all. */
const FIRST_RETRY_MS = 5 * 60_000;

export type AutoCaptureOptions = {
  manager: MemoryManager;
  getLlm: () => Promise<LlmCall>;
  getSalienceContent?: () => string | null;
  logger?: Logger;
};

export class AutoCapture {
  private readonly options: AutoCaptureOptions;
  private readonly abort = new AbortController();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: AutoCaptureOptions) {
    this.options = options;
  }

  /** Work through the turns that are due. Safe to call at any time. */
  run(): Promise<void> {
    this.running ??= this.drain()
      .catch((err) => this.options.logger?.warn("auto-capture: could not process turns", err))
      .finally(() => {
        this.running = null;
        this.scheduleRetry();
      });
    return this.running;
  }

  stop(): void {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleRetry(): void {
    if (this.abort.signal.aborted || this.timer) return;
    if (this.options.manager.getDatabase().countPendingCaptures() === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, FIRST_RETRY_MS);
    this.timer.unref();
  }

  private async drain(): Promise<void> {
    const { manager, logger } = this.options;
    const db = manager.getDatabase();
    while (!this.abort.signal.aborted) {
      const now = Date.now();
      const turn = db.claimCapture(
        new Date(now).toISOString(),
        new Date(now + FIRST_RETRY_MS).toISOString(),
      );
      if (!turn) return;
      try {
        await this.extract(turn.text);
        if (this.abort.signal.aborted) return;
        db.finishCapture(turn.turnKey);
      } catch (err) {
        if (this.abort.signal.aborted) return;
        const reason = err instanceof Error ? err.message : String(err);
        if (turn.attempts >= MAX_ATTEMPTS) {
          logger?.error(
            `auto-capture: gave up on a turn after ${turn.attempts} attempts (${reason})`,
          );
          db.finishCapture(turn.turnKey);
          continue;
        }
        const wait = FIRST_RETRY_MS * 2 ** (turn.attempts - 1);
        db.postponeCapture(turn.turnKey, new Date(now + wait).toISOString());
        logger?.warn(`auto-capture: extraction failed, will retry (${reason})`);
        return; // the model is probably unavailable for the other turns too
      }
    }
  }

  private async extract(text: string): Promise<void> {
    const { manager, getLlm, getSalienceContent, logger } = this.options;
    const llm = await getLlm();
    const response = await llm(buildExtractionPrompt(text, getSalienceContent?.() ?? null), {
      signal: this.abort.signal,
    });
    const facts = parseExtractionResponse(response);
    for (const fact of facts) {
      if (this.abort.signal.aborted) return;
      await manager.store({ content: fact.content, type: fact.type, source: "auto_capture" });
    }
    logger?.debug(`auto-capture: stored ${facts.length} facts`);
  }
}
