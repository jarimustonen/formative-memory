/**
 * Consolidation ("sleep") — Phase 4
 *
 * Batch process that strengthens associations, decays unused
 * memories, merges duplicates, and prunes dead memories.
 * Synchronous and blocking in V1.
 *
 * Architecture: v2 §9, §13.
 */

import {
  applyCatchUpDecay,
  applyDecay,
  applyPruning,
  applyReinforcement,
  applyTemporalTransitions,
  provenanceGC,
  updateCoRetrievalAssociations,
  updateTransitiveAssociations,
} from "./consolidation-steps.ts";
import type { MemoryDatabase, MemoryRow } from "./db.ts";
import type { Logger } from "./logger.ts";
import { nullLogger } from "./logger.ts";
import {
  findMergeCandidatesDelta,
  MERGE_SOURCE_MIN_STRENGTH,
  MERGE_TARGET_MIN_STRENGTH,
  type MemoryCandidate,
} from "./merge-candidates.ts";
import { executeMerges, type EmbedderFn, type MergeContentProducer } from "./merge-execution.ts";
import { isAbortError } from "./abort.ts";

export type ConsolidationParams = {
  db: MemoryDatabase;
  /** Content producer for merges. In production this calls an LLM. */
  mergeContentProducer?: MergeContentProducer;
  /** Embedding generator for merged memories. */
  embedder?: EmbedderFn;
  /** Logger instance. Falls back to nullLogger (silent). */
  logger?: Logger;
  /**
   * Cooperative cancellation. When this fires, consolidation stops merging at
   * the next pair boundary and runs finalization, leaving the DB consistent
   * (the deterministic pre-merge phase + clock advance already committed
   * atomically). The host's compaction/hook timeouts are the motivating
   * trigger.
   */
  signal?: AbortSignal;
};

export type ConsolidationSummary = {
  catchUpDecayed: number;
  reinforced: number;
  decayed: number;
  pruned: number;
  prunedAssociations: number;
  merged: number;
  transitioned: number;
  exposuresGc: number;
};

/**
 * Wall-clock duration of each consolidation phase, in milliseconds.
 *
 * `preMergeSyncMs` is the synchronous, blocking pre-merge transaction — the
 * figure that must stay well under the host's compaction/hook timeout budget.
 * `mergeMs` is the async (LLM-bound) merge phase. `finalizeMs` is the
 * finalization transaction (GC).
 */
export type ConsolidationPhaseTimings = {
  preMergeSyncMs: number;
  mergeMs: number;
  finalizeMs: number;
};

/** Thrown by a content producer when the language model cannot be used. */
export class MergeUnavailableError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "MergeUnavailableError";
  }
}

export type ConsolidationResult = {
  ok: boolean;
  /** Why duplicates were left unmerged, when the language model was unavailable. */
  mergeError?: string;
  /** True when the run was cut short by `signal`; pre-merge work still committed. */
  aborted: boolean;
  summary: ConsolidationSummary;
  durationMs: number;
  timings: ConsolidationPhaseTimings;
};

/**
 * Run the full consolidation process.
 *
 * Pre-merge steps (reinforcement, decay, associations, pruning) run
 * in a single transaction. Merge execution runs separately because
 * the content producer may be async (LLM call). Finalization
 * (GC, timestamp update) runs in its own transaction.
 *
 * Working memories stay working — only merge results get consolidated.
 * This is intentional: consolidated status means "produced by merging
 * multiple memories" and grants slower decay (0.977 vs 0.906).
 * Unique unmerged memories remain working and depend on retrieval
 * reinforcement to maintain their strength.
 *
 * If no mergeContentProducer is provided, the merge phase is skipped entirely.
 * Concatenation is not acceptable — merging requires an LLM to produce
 * coherent, deduplicated content.
 */
export async function runConsolidation(params: ConsolidationParams): Promise<ConsolidationResult> {
  const start = Date.now();
  const log = params.logger ?? nullLogger;
  const signal = params.signal;
  const timings: ConsolidationPhaseTimings = { preMergeSyncMs: 0, mergeMs: 0, finalizeMs: 0 };
  let aborted = false;

  // Capture cutoff before any queries to prevent race with concurrent writes.
  // Memories/exposures arriving after this point will be picked up next run.
  const consolidationCutoff = new Date().toISOString();
  // The merge delta keys off the *previous* cutoff. It is read inside the
  // pre-merge transaction (below) under the BEGIN IMMEDIATE write lock — not
  // here — so a concurrent writer cannot advance the clock between the read and
  // the decay it feeds. Captured into this outer binding for the merge phase.
  let previousConsolidationAt: string | null = null;

  const summary: ConsolidationSummary = {
    catchUpDecayed: 0,
    reinforced: 0,
    decayed: 0,
    pruned: 0,
    prunedAssociations: 0,
    merged: 0,
    transitioned: 0,
    exposuresGc: 0,
  };

  log.info("consolidation: starting");

  // If cancellation already fired before we touched the DB, do nothing.
  // Returning all-zero with aborted=true keeps the DB untouched and the clock
  // unadvanced, so the next run redoes everything cleanly.
  if (signal?.aborted) {
    log.warn("consolidation: aborted before start; no work performed");
    return { ok: true, aborted: true, summary, durationMs: Date.now() - start, timings };
  }

  // Transaction 1: Pre-merge deterministic steps.
  //
  // The previous clock is read AND advanced *inside this transaction*,
  // atomically with decay. This is the idempotency guarantee: the read of
  // last_consolidation_at, the decay it drives, and the clock-advance all
  // commit together or not at all, under the same BEGIN IMMEDIATE write lock.
  // If the process dies or is aborted during the async merge phase below, the
  // next run sees the advanced clock and will not re-decay (which would
  // silently corrupt memory strengths over time). Reading the clock inside the
  // lock also prevents a concurrent writer from advancing it between the read
  // and the decay. The synchronous (node:sqlite) transaction cannot be
  // interrupted mid-flight, so there is no partial-commit window within this
  // block (but note: an AbortSignal cannot interrupt it either — see the merge
  // phase for where cancellation actually takes effect).
  const preMergeStart = Date.now();
  params.db.transaction(() => {
    previousConsolidationAt = params.db.getState("last_consolidation_at");
    // Phase 4.0 — Catch-up decay for missed cycles
    let lastConsolidationMs: number | null = null;
    if (previousConsolidationAt) {
      const ms = new Date(previousConsolidationAt).getTime();
      if (Number.isFinite(ms)) lastConsolidationMs = ms;
    }
    summary.catchUpDecayed = applyCatchUpDecay(params.db, lastConsolidationMs, Date.now(), log);

    // Phase 4.1 — Reinforcement + decay
    summary.reinforced = applyReinforcement(params.db, log);
    summary.decayed = applyDecay(params.db, log);
    // Phase 4.2 — Associations + temporal transitions
    updateCoRetrievalAssociations(params.db, log);
    updateTransitiveAssociations(params.db, 100, log);
    summary.transitioned = applyTemporalTransitions(params.db, log);
    // Phase 4.3 — Pre-merge pruning
    const pruneResult = applyPruning(params.db, log);
    summary.pruned = pruneResult.memoriesPruned;
    summary.prunedAssociations = pruneResult.associationsPruned;

    // Advance the clock atomically with the deterministic phases above.
    params.db.setState("last_consolidation_at", consolidationCutoff);
  });
  timings.preMergeSyncMs = Date.now() - preMergeStart;

  // Phase 4.4–4.5 — Merge (delta: new/exposed sources vs strength-filtered targets).
  // Best-effort and abortable: the deterministic state is already durable, so a
  // cut-short merge phase only defers some merges to a later run (un-merged
  // sources re-qualify on their next exposure). Each individual merge runs in
  // its own transaction inside executeMerges, so a mid-merge abort cannot leave
  // a half-written merge.
  const mergeStart = Date.now();
  // A non-abort merge error is deferred (not rethrown immediately) so that
  // finalization GC still runs; it is rethrown after finalization below.
  let pendingError: unknown;
  let mergeError: string | undefined;
  try {
    if (params.mergeContentProducer && !signal?.aborted) {
      const sourceMems = params.db.getMergeSources(
        MERGE_SOURCE_MIN_STRENGTH,
        previousConsolidationAt,
      );
      const targetMems = params.db.getMergeTargets(MERGE_TARGET_MIN_STRENGTH);

      log.debug(`merge: ${sourceMems.length} sources, ${targetMems.length} targets`);

      // Bulk-load embeddings only for relevant candidate IDs
      const uniqueIds = [...new Set([...sourceMems, ...targetMems].map((m) => m.id))];
      const embeddingMap = params.db.getEmbeddingsByIds(uniqueIds);

      const toCandidate = (m: MemoryRow): MemoryCandidate => ({
        id: m.id,
        content: m.content,
        type: m.type,
        embedding: embeddingMap.get(m.id) ?? null,
      });

      const pairs = findMergeCandidatesDelta(
        sourceMems.map(toCandidate),
        targetMems.map(toCandidate),
      );

      if (pairs.length > 0) {
        log.info(`merge: ${pairs.length} candidate pairs found`);
        // executeMerges absorbs in-flight abort itself and returns partial
        // results, so summary.merged stays accurate even when the deadline
        // fires mid-merge. A non-abort error still propagates here.
        const mergeOutcome = await executeMerges(
          params.db,
          pairs,
          params.mergeContentProducer,
          params.embedder,
          log,
          signal,
        );
        summary.merged = mergeOutcome.results.length;
        aborted = mergeOutcome.aborted;
      }
    } else if (signal?.aborted) {
      aborted = true;
    }
  } catch (err) {
    // Only a genuine cancellation is a controlled stop. We classify on the
    // error itself (isAbortError), NOT on signal.aborted — otherwise a real DB
    // failure (SQLITE_BUSY/IOERR/constraint) that happens to coincide with an
    // already-fired deadline would be silently downgraded to a benign abort and
    // never surfaced. Production DB-integrity failures must propagate.
    if (isAbortError(err)) {
      aborted = true;
      log.warn("consolidation: merge phase aborted; finalizing committed work");
    } else if (err instanceof MergeUnavailableError) {
      // Everything else is done and the duplicates do no harm until next time.
      mergeError = err.message;
      log.warn(`consolidation: duplicates not merged (${err.message})`);
    } else {
      // Defer rethrow so finalization GC still runs (see below).
      pendingError = err;
    }
  }
  timings.mergeMs = Date.now() - mergeStart;

  // Transaction 2: Finalization (GC). The clock was already advanced in T1, so
  // this is purely provenance garbage collection. It always runs — after
  // success, after a controlled abort, and even when a non-abort merge error is
  // pending — preserving the guarantee that GC is never skipped.
  const finalizeStart = Date.now();
  try {
    summary.exposuresGc = params.db.transaction(() => provenanceGC(params.db, 30, log));
  } catch (gcErr) {
    if (pendingError) {
      // A merge error is already on its way up; do not let a secondary GC
      // failure mask it. Log and let the original error propagate below.
      log.warn(
        `consolidation: finalization GC failed while a merge error was pending (suppressed): ${gcErr instanceof Error ? gcErr.message : String(gcErr)}`,
      );
    } else {
      // No pending error: a GC failure is a genuine DB problem (disk full,
      // corruption, lock) and must surface rather than be swallowed.
      throw gcErr;
    }
  }
  timings.finalizeMs = Date.now() - finalizeStart;

  if (pendingError) throw pendingError;

  const s = summary;
  log.info(
    `consolidation: done in ${Date.now() - start}ms${aborted ? " (aborted)" : ""} — reinforced=${s.reinforced} decayed=${s.decayed} pruned=${s.pruned}+${s.prunedAssociations} merged=${s.merged} transitioned=${s.transitioned} | sync=${timings.preMergeSyncMs}ms merge=${timings.mergeMs}ms finalize=${timings.finalizeMs}ms`,
  );

  return {
    ok: true,
    ...(mergeError ? { mergeError } : {}),
    aborted,
    summary,
    durationMs: Date.now() - start,
    timings,
  };
}
