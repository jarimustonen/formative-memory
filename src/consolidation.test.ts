import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runConsolidation } from "./consolidation.ts";
import { MemoryDatabase } from "./db.ts";

let tmpDir: string;
let db: MemoryDatabase;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "consolidation-test-"));
  db = new MemoryDatabase(join(tmpDir, "test.db"));
});

afterEach(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

function insertMemory(
  id: string,
  content: string,
  opts?: { strength?: number; source?: string; consolidated?: boolean },
) {
  db.insertMemory({
    id,
    type: "fact",
    content,
    temporal_state: "none",
    temporal_anchor: null,
    created_at: "2026-03-01T00:00:00Z",
    strength: opts?.strength ?? 0.8,
    source: (opts?.source ?? "agent_tool") as any,
    consolidated: opts?.consolidated ?? false,
  });
  db.insertFts(id, content, "fact");
}

describe("runConsolidation", () => {
  it("writes last_consolidation_at on success", async () => {
    expect(db.getState("last_consolidation_at")).toBeNull();

    await runConsolidation({ db });

    const timestamp = db.getState("last_consolidation_at");
    expect(timestamp).not.toBeNull();
    expect(new Date(timestamp!).getTime()).not.toBeNaN();
  });

  it("returns ok and summary", async () => {
    const result = await runConsolidation({ db });

    expect(result.ok).toBe(true);
    expect(result.summary).toEqual({
      catchUpDecayed: 0,
      reinforced: 0,
      decayed: 0,
      pruned: 0,
      prunedAssociations: 0,
      merged: 0,
      transitioned: 0,
      exposuresGc: 0,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("overwrites previous consolidation timestamp", async () => {
    db.setState("last_consolidation_at", "2026-01-01T00:00:00Z");

    await runConsolidation({ db });

    const timestamp = db.getState("last_consolidation_at")!;
    expect(timestamp).not.toBe("2026-01-01T00:00:00Z");
  });

  it("full cycle: reinforce, decay, prune, merge", async () => {
    // Two similar memories that should merge
    insertMemory("mem-a", "Team chose PostgreSQL for the database layer");
    insertMemory("mem-b", "Team chose PostgreSQL for the database backend");

    // Attribution for mem-a (will be reinforced)
    db.upsertAttribution({
      messageId: "t1:msg:1",
      memoryId: "mem-a",
      evidence: "tool_search_returned",
      confidence: 0.3,
      turnId: "t1",
      createdAt: "2026-03-01T00:00:00Z",
    });

    // Exposure for co-retrieval
    db.insertExposure({
      sessionId: "s1",
      turnId: "t1",
      memoryId: "mem-a",
      mode: "tool_search_returned",
      score: 0.8,
      retrievalMode: "hybrid",
      createdAt: "2026-03-01T00:00:00Z",
    });
    db.insertExposure({
      sessionId: "s1",
      turnId: "t1",
      memoryId: "mem-b",
      mode: "auto_injected",
      score: 0.7,
      retrievalMode: "hybrid",
      createdAt: "2026-03-01T00:00:00Z",
    });

    // A weak memory that should be pruned
    insertMemory("mem-weak", "barely relevant", { strength: 0.03 });

    const result = await runConsolidation({ db });

    expect(result.ok).toBe(true);
    expect(result.summary.reinforced).toBe(1); // mem-a reinforced
    expect(result.summary.decayed).toBe(3); // all 3 memories decayed (before pruning)
    expect(result.summary.pruned).toBeGreaterThanOrEqual(1); // mem-weak pruned
    // Merge depends on Jaccard similarity — these texts are similar enough
    // The exact merge count depends on threshold, but the pipeline runs without error
  });

  it("computes catch-up cycles from last_consolidation_at", async () => {
    insertMemory("mem-a", "content A", { strength: 0.8 });

    // Set last consolidation 5 days ago → 4 catch-up cycles
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    db.setState("last_consolidation_at", fiveDaysAgo);

    const result = await runConsolidation({ db });
    expect(result.summary.catchUpDecayed).toBe(1); // 1 memory affected
  });

  it("no catch-up when last consolidation was recent", async () => {
    insertMemory("mem-a", "content A");

    // Set last consolidation 12 hours ago → 0 catch-up cycles (floor(0.5) - 1 < 0)
    const halfDayAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    db.setState("last_consolidation_at", halfDayAgo);

    const result = await runConsolidation({ db });
    expect(result.summary.catchUpDecayed).toBe(0);
  });

  it("no catch-up on first consolidation (no last_consolidation_at)", async () => {
    insertMemory("mem-a", "content A");

    const result = await runConsolidation({ db });
    expect(result.summary.catchUpDecayed).toBe(0);
  });

  it("is idempotent on second run (reinforcement not re-applied)", async () => {
    insertMemory("mem-a", "content A");

    db.upsertAttribution({
      messageId: "t1:msg:1",
      memoryId: "mem-a",
      evidence: "tool_search_returned",
      confidence: 0.3,
      turnId: "t1",
      createdAt: "2026-03-01T00:00:00Z",
    });

    // First run
    const result1 = await runConsolidation({ db });
    const strengthAfterFirst = db.getMemory("mem-a")!.strength;

    // Second run — reinforcement should not re-apply
    const result2 = await runConsolidation({ db });
    const strengthAfterSecond = db.getMemory("mem-a")!.strength;

    expect(result1.summary.reinforced).toBe(1);
    expect(result2.summary.reinforced).toBe(0);
    // Strength changes only due to decay on second run
    expect(strengthAfterSecond).toBeLessThan(strengthAfterFirst);
  });

  it("working memories remain working after consolidation (no promotion)", async () => {
    insertMemory("mem-a", "content A", { strength: 0.8 });
    insertMemory("mem-b", "content B", { strength: 0.6 });

    await runConsolidation({ db });

    // Both memories should still be working (consolidated=0)
    const memA = db.getMemory("mem-a")!;
    const memB = db.getMemory("mem-b")!;
    expect(memA.consolidated).toBe(0);
    expect(memB.consolidated).toBe(0);
  });

  it("applies correct decay rates: working ×0.906, consolidated ×0.977", async () => {
    insertMemory("mem-working", "working content", { strength: 1.0, consolidated: false });
    insertMemory("mem-consolidated", "consolidated content", { strength: 1.0, consolidated: true });

    await runConsolidation({ db });

    const working = db.getMemory("mem-working")!;
    const consolidated = db.getMemory("mem-consolidated")!;

    // Working decays faster than consolidated
    expect(working.strength).toBeCloseTo(0.906, 3);
    expect(consolidated.strength).toBeCloseTo(0.977, 3);
    expect(working.strength).toBeLessThan(consolidated.strength);
  });

  it("records per-phase timings that sum within the total", async () => {
    const result = await runConsolidation({ db });
    expect(result.timings.preMergeSyncMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.mergeMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.finalizeMs).toBeGreaterThanOrEqual(0);
    const sum =
      result.timings.preMergeSyncMs + result.timings.mergeMs + result.timings.finalizeMs;
    // Phases run sequentially, so their sum cannot exceed the wall-clock total
    // (small epsilon for the bookkeeping between phase boundaries).
    expect(sum).toBeLessThanOrEqual(result.durationMs + 5);
  });
});

// -- AbortSignal + idempotency (compaction-safety) --
//
// These guard production DB integrity for the nightly consolidation cron: a
// run that is cut short (host hook/compaction timeout) must leave the DB in a
// consistent state and must never double-decay on the next run.

describe("runConsolidation — abort / idempotency", () => {
  /** A stub merge producer: concatenates content (no LLM). */
  const stubProducer = async (
    a: { id: string; content: string; type: string },
    b: { id: string; content: string; type: string },
  ) => ({ content: `${a.content} ${b.content}`, type: a.type });

  it("no-ops when the signal is already aborted, leaving the clock untouched", async () => {
    db.setState("last_consolidation_at", "2026-01-01T00:00:00Z");
    insertMemory("m1", "alpha beta gamma", { strength: 0.9 });

    const result = await runConsolidation({
      db,
      mergeContentProducer: stubProducer,
      signal: AbortSignal.abort(),
    });

    expect(result.aborted).toBe(true);
    expect(result.summary.decayed).toBe(0);
    // Clock not advanced — the next run will redo everything cleanly.
    expect(db.getState("last_consolidation_at")).toBe("2026-01-01T00:00:00Z");
    // No work touched the memory.
    expect(db.getMemory("m1")!.strength).toBeCloseTo(0.9, 5);
  });

  it("advances the clock and commits pre-merge work even when merge aborts mid-flight", async () => {
    // First-run semantics (no prior clock): every strong memory is a merge
    // source, so both near-duplicate pairs are candidates.
    expect(db.getState("last_consolidation_at")).toBeNull();
    // Two independent near-duplicate pairs → two merge candidates.
    insertMemory("p1a", "alpha beta gamma delta epsilon", { strength: 0.9 });
    insertMemory("p1b", "alpha beta gamma delta epsilon zeta", { strength: 0.9 });
    insertMemory("p2a", "kappa lambda omicron sigma upsilon", { strength: 0.9 });
    insertMemory("p2b", "kappa lambda omicron sigma upsilon tau", { strength: 0.9 });

    // Abort the run from inside the first merge: the loop checks the signal at
    // the next pair boundary and stops, so exactly one merge lands.
    const controller = new AbortController();
    let calls = 0;
    const abortingProducer = async (
      a: { id: string; content: string; type: string },
      b: { id: string; content: string; type: string },
    ) => {
      calls++;
      controller.abort();
      return stubProducer(a, b);
    };

    const result = await runConsolidation({
      db,
      mergeContentProducer: abortingProducer,
      signal: controller.signal,
    });

    expect(result.aborted).toBe(true);
    expect(calls).toBe(1);
    expect(result.summary.merged).toBe(1);
    // The one merge actually committed (not just counted): a consolidation-
    // sourced memory now exists. Guards against a regression that aborts the
    // in-flight merge transaction yet still increments the count.
    const consolidatedRows = db.getAllMemories().filter((m) => m.source === "consolidation");
    expect(consolidatedRows.length).toBe(1);
    // Pre-merge transaction committed: decay ran and the clock advanced past
    // the stale value. This is the idempotency guarantee — a crash here cannot
    // cause the next run to re-apply catch-up decay for the same window.
    expect(result.summary.decayed).toBeGreaterThan(0);
    const advanced = db.getState("last_consolidation_at");
    expect(advanced).not.toBeNull();
    expect(new Date(advanced!).getTime()).not.toBeNaN();
  });

  it("central invariant: rerun after a mid-merge abort applies no catch-up double-decay", async () => {
    insertMemory("p1a", "alpha beta gamma delta epsilon", { strength: 1.0 });
    insertMemory("p1b", "alpha beta gamma delta epsilon zeta", { strength: 1.0 });
    insertMemory("solo", "an unrelated standalone memory", { strength: 1.0 });

    // Run 1: the deadline fires while the first merge's LLM call is in flight,
    // surfacing as a TimeoutError rejection. T1 has already committed decay +
    // clock advance by then.
    const deadlineProducer = async () => {
      throw new DOMException("operation timed out", "TimeoutError");
    };
    const r1 = await runConsolidation({ db, mergeContentProducer: deadlineProducer });
    expect(r1.aborted).toBe(true);
    const soloAfterRun1 = db.getMemory("solo")!.strength;
    expect(soloAfterRun1).toBeCloseTo(0.906, 3); // exactly one decay step

    // Run 2: a normal, immediate run. Because run 1 advanced the clock inside
    // T1, run 2 must NOT re-apply catch-up decay — only a single normal step.
    const r2 = await runConsolidation({ db });
    expect(r2.summary.catchUpDecayed).toBe(0);
    expect(db.getMemory("solo")!.strength).toBeCloseTo(0.906 * 0.906, 3);
  });

  it("rethrows a non-abort merge error but keeps the DB consistent (clock advanced, GC ran)", async () => {
    insertMemory("p1a", "alpha beta gamma delta epsilon", { strength: 1.0 });
    insertMemory("p1b", "alpha beta gamma delta epsilon zeta", { strength: 1.0 });
    insertMemory("solo", "an unrelated standalone memory", { strength: 1.0 });

    const boom = async () => {
      throw new Error("LLM provider exploded");
    };

    // A genuine (non-abort) merge failure must propagate — it must NOT be
    // silently downgraded to a successful/aborted run.
    await expect(
      runConsolidation({ db, mergeContentProducer: boom }),
    ).rejects.toThrow("LLM provider exploded");

    // But the pre-merge transaction already committed: clock advanced, decay
    // applied once. The next run therefore does not double-decay.
    const clock = db.getState("last_consolidation_at");
    expect(clock).not.toBeNull();
    expect(db.getMemory("solo")!.strength).toBeCloseTo(0.906, 3);

    const r2 = await runConsolidation({ db });
    expect(r2.summary.catchUpDecayed).toBe(0);
    expect(db.getMemory("solo")!.strength).toBeCloseTo(0.906 * 0.906, 3);
  });

  it("classifies a TimeoutError from the merge producer as a controlled abort (no throw)", async () => {
    insertMemory("p1a", "alpha beta gamma delta epsilon", { strength: 1.0 });
    insertMemory("p1b", "alpha beta gamma delta epsilon zeta", { strength: 1.0 });

    // AbortSignal.timeout() rejects in-flight fetches with a TimeoutError, not
    // an AbortError — the production deadline path. Verify isAbortError's
    // TimeoutError branch keeps this a clean abort rather than a thrown failure.
    const timeoutProducer = async () => {
      throw new DOMException("operation timed out", "TimeoutError");
    };

    const result = await runConsolidation({ db, mergeContentProducer: timeoutProducer });
    expect(result.ok).toBe(true);
    expect(result.aborted).toBe(true);
    expect(result.summary.merged).toBe(0);
    // T1 still committed.
    expect(db.getState("last_consolidation_at")).not.toBeNull();
  });

  it("is idempotent: a rerun after an aborted run does not double-decay", async () => {
    insertMemory("solo", "standalone memory content", { strength: 1.0 });

    // Aborted-before-start run does nothing.
    const r1 = await runConsolidation({ db, signal: AbortSignal.abort() });
    expect(r1.aborted).toBe(true);
    expect(db.getMemory("solo")!.strength).toBeCloseTo(1.0, 5);

    // A real (un-aborted) run decays once.
    await runConsolidation({ db });
    expect(db.getMemory("solo")!.strength).toBeCloseTo(0.906, 3);

    // Immediately rerunning must not apply catch-up decay (clock is current),
    // only the single normal decay step.
    const r3 = await runConsolidation({ db });
    expect(r3.summary.catchUpDecayed).toBe(0);
    expect(db.getMemory("solo")!.strength).toBeCloseTo(0.906 * 0.906, 3);
  });
});
