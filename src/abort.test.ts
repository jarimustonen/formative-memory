import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPACTION_TIMEOUT_MS,
  isAbortError,
  resolveConsolidationTimeoutMs,
} from "./abort.ts";

describe("isAbortError", () => {
  it("recognizes AbortError (manual AbortController / fetch)", () => {
    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(isAbortError(AbortSignal.abort().reason)).toBe(true);
  });

  it("recognizes TimeoutError (AbortSignal.timeout — the production deadline)", () => {
    expect(isAbortError(new DOMException("timed out", "TimeoutError"))).toBe(true);
  });

  it("recognizes the ABORT_ERR code", () => {
    expect(isAbortError({ code: "ABORT_ERR" })).toBe(true);
  });

  it("does NOT classify ordinary failures as aborts", () => {
    expect(isAbortError(new Error("SQLITE_BUSY: database is locked"))).toBe(false);
    expect(isAbortError(new TypeError("boom"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError("aborted")).toBe(false);
  });
});

describe("resolveConsolidationTimeoutMs", () => {
  const cfgWith = (timeoutSeconds: unknown) => ({
    agents: { defaults: { compaction: { timeoutSeconds } } },
  });

  it("applies a preemption margin below the host budget", () => {
    // 100s configured → strictly less than 100_000ms so we stop before the host.
    const ms = resolveConsolidationTimeoutMs(cfgWith(100));
    expect(ms).toBeLessThan(100_000);
    expect(ms).toBeGreaterThan(0);
  });

  it("falls back to (margin-adjusted) default when unset", () => {
    const expected = Math.floor(DEFAULT_COMPACTION_TIMEOUT_MS * 0.9);
    expect(resolveConsolidationTimeoutMs(undefined)).toBe(expected);
    expect(resolveConsolidationTimeoutMs({})).toBe(expected);
    expect(resolveConsolidationTimeoutMs(cfgWith("nope"))).toBe(expected);
  });

  it("rejects sub-second / fractional values that would floor to an immediate abort", () => {
    const expected = Math.floor(DEFAULT_COMPACTION_TIMEOUT_MS * 0.9);
    // 0.5s would floor to 0ms → AbortSignal.timeout(0) → consolidation never
    // runs. Treat as unset instead of self-sabotage.
    expect(resolveConsolidationTimeoutMs(cfgWith(0.5))).toBe(expected);
    expect(resolveConsolidationTimeoutMs(cfgWith(0))).toBe(expected);
    expect(resolveConsolidationTimeoutMs(cfgWith(-5))).toBe(expected);
  });

  it("never returns 0 for a valid whole-second budget", () => {
    expect(resolveConsolidationTimeoutMs(cfgWith(1))).toBeGreaterThan(0);
  });
});
