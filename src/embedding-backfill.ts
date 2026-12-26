/**
 * Fills in vectors for memories that were stored without one.
 *
 * A memory lacks a vector when embeddings were failing as it was stored, or
 * when `/memory-reembed` dropped the old vectors. The missing row in
 * memory_embeddings is the only marker, so databases from earlier versions are
 * picked up as they are.
 *
 * Work is bounded per run, and a run without progress doubles the wait before
 * the next one, up to an hour.
 */

import type { MemoryDatabase, MemoryRow } from "./db.ts";
import type { Logger } from "./logger.ts";

const BATCH_SIZE = 32;
const MAX_PER_RUN = 500;
const MIN_DELAY_MS = 60_000;
const MAX_DELAY_MS = 60 * 60_000;
/** Consecutive single-text failures that mean the provider is down, not the text. */
const OUTAGE_AFTER = 3;

export type EmbeddingBackfillOptions = {
  db: MemoryDatabase;
  embedDocuments: (texts: string[]) => Promise<number[][]>;
  /** Vector length of the current provider, once known. */
  getDimensions: () => number | null;
  logger?: Logger;
};

export class EmbeddingBackfill {
  private readonly options: EmbeddingBackfillOptions;
  /** Texts that failed on their own; tried again after everything else. */
  private readonly deferred = new Set<string>();
  private running: Promise<number> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private delayMs = MIN_DELAY_MS;
  private stopped = false;
  /** Why the last attempt failed; null once a vector has been stored. */
  lastError: string | null = null;

  constructor(options: EmbeddingBackfillOptions) {
    this.options = options;
  }

  pending(): number {
    return this.options.db.countMemoriesNeedingEmbedding(this.options.getDimensions());
  }

  /** Run soon if anything is waiting. Cheap to call after every store or search. */
  schedule(): void {
    if (this.stopped || this.timer || this.running || this.pending() === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run().catch(() => {});
    }, this.delayMs);
    this.timer.unref();
  }

  /** Embed up to MAX_PER_RUN memories now. Returns how many got a vector. */
  run(): Promise<number> {
    this.running ??= this.fill().finally(() => {
      this.running = null;
      this.schedule();
    });
    return this.running;
  }

  /** Wait for a run in progress to end. */
  async idle(): Promise<void> {
    await this.running?.catch(() => {});
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async fill(): Promise<number> {
    let embedded = 0;
    let attempted = 0;
    while (attempted < MAX_PER_RUN && !this.stopped) {
      const rows = this.nextBatch();
      if (rows.length === 0) break;
      attempted += rows.length;
      const { stored, outage } = await this.embed(rows);
      embedded += stored;
      if (outage) break;
    }
    if (attempted > 0) {
      this.delayMs = embedded > 0 ? MIN_DELAY_MS : Math.min(this.delayMs * 2, MAX_DELAY_MS);
      const left = this.stopped ? 0 : this.pending();
      this.options.logger?.info(
        `backfill: embedded ${embedded} memories, ${left} left${left > 0 && this.lastError ? ` (${this.lastError})` : ""}`,
      );
    }
    return embedded;
  }

  private nextBatch(): MemoryRow[] {
    const { db, getDimensions } = this.options;
    const rows = db.getMemoriesNeedingEmbedding(BATCH_SIZE + this.deferred.size, getDimensions());
    const fresh = rows.filter((row) => !this.deferred.has(row.id));
    if (fresh.length > 0) return fresh.slice(0, BATCH_SIZE);
    // Only texts that failed before are left: give them another chance next run.
    this.deferred.clear();
    return [];
  }

  private async embed(rows: MemoryRow[]): Promise<{ stored: number; outage: boolean }> {
    try {
      const vectors = await this.options.embedDocuments(rows.map((row) => row.content));
      rows.forEach((row, i) => this.save(row.id, vectors[i]));
      return { stored: rows.length, outage: false };
    } catch (err) {
      this.lastError = errorText(err);
    }

    // One bad text must not block the rest, so find out which it is.
    let stored = 0;
    let failuresInRow = 0;
    for (const row of rows) {
      if (this.stopped) break;
      try {
        const [vector] = await this.options.embedDocuments([row.content]);
        this.save(row.id, vector);
        stored++;
        failuresInRow = 0;
      } catch (err) {
        this.lastError = errorText(err);
        this.deferred.add(row.id);
        if (++failuresInRow >= OUTAGE_AFTER) return { stored, outage: true };
      }
    }
    return { stored, outage: false };
  }

  private save(id: string, vector: number[]): void {
    // The memory may have been merged or pruned while the request was running.
    if (this.stopped || !this.options.db.getMemory(id)) return;
    this.options.db.setEmbedding(id, vector);
    this.lastError = null;
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
