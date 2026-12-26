import { describe, expect, it, vi } from "vitest";
import {
  formatDetailedReport,
  buildSummaryPrompt,
  formatConsolidationNotification,
  formatConsolidationErrorNotification,
  formatMergeSkippedNotice,
  formatPendingVectorsNotice,
  formatTemporalDetailedReport,
  buildTemporalSummaryPrompt,
  formatTemporalNotification,
  formatTemporalErrorNotification,
} from "./consolidation-notification.ts";
import type { ConsolidationResult } from "./consolidation.ts";

const baseResult: ConsolidationResult = {
  ok: true,
  summary: {
    catchUpDecayed: 0,
    reinforced: 5,
    decayed: 3,
    pruned: 1,
    prunedAssociations: 2,
    merged: 2,
    transitioned: 0,
    exposuresGc: 4,
  },
  durationMs: 142,
  aborted: false,
  timings: { preMergeSyncMs: 12, mergeMs: 120, finalizeMs: 10 },
};

describe("formatDetailedReport", () => {
  it("produces the technical report format", () => {
    const text = formatDetailedReport(baseResult);
    expect(text).toContain("Memory consolidation complete (142ms)");
    expect(text).toContain("Reinforced: 5");
    expect(text).toContain("Decayed: 3");
    expect(text).toContain("Pruned: 1 memories + 2 associations");
    expect(text).toContain("Merged: 2");
    expect(text).toContain("Exposure GC: 4");
  });

  it("includes catch-up info when non-zero", () => {
    const result = { ...baseResult, summary: { ...baseResult.summary, catchUpDecayed: 7 } };
    const text = formatDetailedReport(result);
    expect(text).toContain("Catch-up decayed: 7");
  });

  it("omits catch-up info when zero", () => {
    const text = formatDetailedReport(baseResult);
    expect(text).not.toContain("Catch-up");
  });
});

describe("buildSummaryPrompt", () => {
  it("includes consolidation data", () => {
    const prompt = buildSummaryPrompt(baseResult.summary);
    expect(prompt).toContain("Memories strengthened: 5");
    expect(prompt).toContain("Memories faded: 3");
    expect(prompt).toContain("Duplicate memories merged: 2");
  });

  it("includes persona hint when provided", () => {
    const prompt = buildSummaryPrompt(baseResult.summary, "a playful cat named Kisu");
    expect(prompt).toContain("a playful cat named Kisu");
    expect(prompt).toContain("Match this voice");
  });

  it("omits catch-up line when zero", () => {
    const prompt = buildSummaryPrompt(baseResult.summary);
    expect(prompt).not.toContain("Catch-up");
  });

  it("includes catch-up line when non-zero", () => {
    const summary = { ...baseResult.summary, catchUpDecayed: 3 };
    const prompt = buildSummaryPrompt(summary);
    expect(prompt).toContain("Catch-up fading");
  });
});

describe("formatConsolidationNotification", () => {
  // Notification level contract for SUCCESS path (this function):
  //   off     → null (no notification)
  //   errors  → null (no notification — errors are surfaced by caller catch blocks)
  //   summary → LLM-generated text
  //   detailed → technical report
  //
  // Error path is handled by caller catch blocks in index.ts, not by this function.

  it("returns null when level is off", async () => {
    const result = await formatConsolidationNotification(baseResult, {
      level: "off",
      llm: null,
    });
    expect(result).toBeNull();
  });

  it("returns null when level is errors (success path)", async () => {
    const result = await formatConsolidationNotification(baseResult, {
      level: "errors",
      llm: null,
    });
    expect(result).toBeNull();
  });

  it("returns detailed report when level is detailed", async () => {
    const result = await formatConsolidationNotification(baseResult, {
      level: "detailed",
      llm: null,
    });
    expect(result).toContain("Memory consolidation complete (142ms)");
    expect(result).toContain("Reinforced: 5");
  });

  it("calls LLM and returns summary when level is summary", async () => {
    const mockCallLlm = vi.fn().mockResolvedValue("I tidied up my memories while you were away.");

    const result = await formatConsolidationNotification(baseResult, {
      level: "summary",
      llm: mockCallLlm,
    });

    expect(mockCallLlm).toHaveBeenCalledOnce();
    expect(result).toBe("I tidied up my memories while you were away.");

  });

  it("falls back to short message when LLM fails", async () => {
    const mockCallLlm = vi.fn().mockRejectedValue(new Error("rate limit exceeded"));

    const result = await formatConsolidationNotification(baseResult, {
      level: "summary",
      llm: mockCallLlm,
    });

    expect(result).toBe("Memory maintenance complete.");

  });

  it("falls back to short message when no LLM config available", async () => {
    const result = await formatConsolidationNotification(baseResult, {
      level: "summary",
      llm: null,
    });

    expect(result).toBe("Memory maintenance complete.");
  });

  it("uses short timeout and token limit for LLM call", async () => {
    const mockCallLlm = vi.fn().mockResolvedValue("Done.");

    await formatConsolidationNotification(baseResult, {
      level: "summary",
      llm: mockCallLlm,
    });

    const config = mockCallLlm.mock.calls[0][1];
    expect(config.maxTokens).toBe(1024);
    expect(config.timeoutMs).toBe(30_000);

  });
});

describe("formatTemporalDetailedReport", () => {
  it("reports count when non-zero", () => {
    expect(formatTemporalDetailedReport(3)).toBe("Temporal transitions: 3 updated.");
  });

  it("reports no transitions needed when zero", () => {
    expect(formatTemporalDetailedReport(0)).toBe("No temporal transitions needed.");
  });
});

describe("buildTemporalSummaryPrompt", () => {
  it("includes count info", () => {
    const prompt = buildTemporalSummaryPrompt(5);
    expect(prompt).toContain("5 memories");
  });

  it("mentions nothing needed when count is zero", () => {
    const prompt = buildTemporalSummaryPrompt(0);
    expect(prompt).toContain("No memories needed time updates");
  });
});

describe("formatTemporalNotification", () => {
  // Same notification level contract as formatConsolidationNotification.
  // See comment above for the full level → behavior table.

  it("returns null when level is off", async () => {
    const result = await formatTemporalNotification(3, { level: "off", llm: null });
    expect(result).toBeNull();
  });

  it("returns null when level is errors (success path)", async () => {
    const result = await formatTemporalNotification(3, { level: "errors", llm: null });
    expect(result).toBeNull();
  });

  it("returns detailed report when level is detailed", async () => {
    const result = await formatTemporalNotification(3, { level: "detailed", llm: null });
    expect(result).toBe("Temporal transitions: 3 updated.");
  });

  it("returns null for summary when count is zero and LLM available", async () => {
    const mockCallLlm = vi.fn();
    const result = await formatTemporalNotification(0, {
      level: "summary",
      llm: mockCallLlm,
    });
    expect(result).toBeNull();
  });

  it("calls LLM for summary when count > 0", async () => {
    const mockCallLlm = vi.fn().mockResolvedValue("Some events have arrived!");

    const result = await formatTemporalNotification(2, {
      level: "summary",
      llm: mockCallLlm,
    });

    expect(mockCallLlm).toHaveBeenCalledOnce();
    expect(result).toBe("Some events have arrived!");

  });

  it("falls back on LLM failure", async () => {
    const mockCallLlm = vi.fn().mockRejectedValue(new Error("timeout"));

    const result = await formatTemporalNotification(2, {
      level: "summary",
      llm: mockCallLlm,
    });

    expect(result).toBe("Temporal memory review complete.");

  });

  it("falls back to short message when no LLM config and count > 0", async () => {
    const result = await formatTemporalNotification(3, { level: "summary", llm: null });
    expect(result).toBe("Temporal memory review complete.");
  });

  it("returns null when no LLM config and count is 0", async () => {
    const result = await formatTemporalNotification(0, { level: "summary", llm: null });
    expect(result).toBeNull();
  });
});

// -- Error notification tests --

describe("formatConsolidationErrorNotification", () => {
  const testError = new Error("database locked");

  it("returns null when level is off", () => {
    const result = formatConsolidationErrorNotification(testError, {
      notification: "off",
      errorNotification: true,
    });
    expect(result).toBeNull();
  });

  it("returns concise message when level is errors", () => {
    const result = formatConsolidationErrorNotification(testError, {
      notification: "errors",
      errorNotification: true,
    });
    expect(result).toBe("Memory maintenance encountered an issue — I'll retry next cycle.");
  });

  it("returns concise message when level is summary", () => {
    const result = formatConsolidationErrorNotification(testError, {
      notification: "summary",
      errorNotification: true,
    });
    expect(result).toBe("Memory maintenance encountered an issue — I'll retry next cycle.");
  });

  it("returns full error details when level is detailed", () => {
    const result = formatConsolidationErrorNotification(testError, {
      notification: "detailed",
      errorNotification: true,
    });
    expect(result).toBe("Memory consolidation failed: database locked");
  });

  it("returns null when errorNotification is false", () => {
    const result = formatConsolidationErrorNotification(testError, {
      notification: "detailed",
      errorNotification: false,
    });
    expect(result).toBeNull();
  });

  it("handles non-Error objects", () => {
    const result = formatConsolidationErrorNotification("string error", {
      notification: "detailed",
      errorNotification: true,
    });
    expect(result).toBe("Memory consolidation failed: string error");
  });
});

describe("formatTemporalErrorNotification", () => {
  const testError = new Error("connection timeout");

  it("returns null when level is off", () => {
    const result = formatTemporalErrorNotification(testError, {
      notification: "off",
      errorNotification: true,
    });
    expect(result).toBeNull();
  });

  it("returns concise message when level is summary", () => {
    const result = formatTemporalErrorNotification(testError, {
      notification: "summary",
      errorNotification: true,
    });
    expect(result).toBe("Temporal memory review encountered an issue — I'll retry next cycle.");
  });

  it("returns full error details when level is detailed", () => {
    const result = formatTemporalErrorNotification(testError, {
      notification: "detailed",
      errorNotification: true,
    });
    expect(result).toBe("Temporal transitions failed: connection timeout");
  });

  it("returns null when errorNotification is false", () => {
    const result = formatTemporalErrorNotification(testError, {
      notification: "summary",
      errorNotification: false,
    });
    expect(result).toBeNull();
  });
});

describe("problems found by a consolidation that otherwise succeeded", () => {
  const on = { notification: "errors", errorNotification: true } as const;
  const muted = { notification: "errors", errorNotification: false } as const;
  const off = { notification: "off", errorNotification: true } as const;

  it("reports memories that cannot get a vector", () => {
    const notice = formatPendingVectorsNotice(3, "429 no credit", on);
    expect(notice).toContain("3 memories are stored");
    expect(notice).toContain("429 no credit");
    expect(formatPendingVectorsNotice(1, null, on)).toContain("1 memory is stored");
    expect(formatPendingVectorsNotice(0, "429", on)).toBeNull();
    expect(formatPendingVectorsNotice(3, "429", muted)).toBeNull();
    expect(formatPendingVectorsNotice(3, "429", off)).toBeNull();
  });

  it("reports duplicates that could not be merged", () => {
    expect(formatMergeSkippedNotice("no model", on)).toContain("no model");
    expect(formatMergeSkippedNotice(undefined, on)).toBeNull();
    expect(formatMergeSkippedNotice("no model", muted)).toBeNull();
  });
});
