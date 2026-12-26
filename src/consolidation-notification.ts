/**
 * Consolidation notification formatting.
 *
 * Success notifications are routed based on the configured level:
 *
 *   off      → null (no notification)
 *   errors   → null (no notification — only errors are surfaced)
 *   summary  → LLM-generated natural-language summary
 *   detailed → technical report with counts
 *
 * Error notifications respect the level:
 *
 *   off                → null (silent, even on errors)
 *   errors/summary     → concise, non-technical message
 *   detailed           → full error details
 *
 * Additionally, `errorNotification: false` in config suppresses errors
 * at any level.
 */

import type { NotificationLevel } from "./config.ts";
import type { ConsolidationResult, ConsolidationSummary } from "./consolidation.ts";
import type { LlmCall } from "./llm.ts";
import type { Logger } from "./logger.ts";
import { nullLogger } from "./logger.ts";

export type NotificationContext = {
  /** Notification level from config. */
  level: NotificationLevel;
  /** Used to write the summary. */
  llm: LlmCall | null;
  /** Bot persona hint for the LLM summary (e.g. "friendly assistant named Kisu"). */
  personaHint?: string;
  logger?: Logger;
};

/**
 * Format the detailed technical report (current behavior).
 */
export function formatDetailedReport(result: ConsolidationResult): string {
  const s = result.summary;
  const catchUpInfo = s.catchUpDecayed > 0 ? `Catch-up decayed: ${s.catchUpDecayed}, ` : "";
  return (
    `Memory consolidation complete (${result.durationMs}ms).\n` +
    catchUpInfo +
    `Reinforced: ${s.reinforced}, Decayed: ${s.decayed}, ` +
    `Pruned: ${s.pruned} memories + ${s.prunedAssociations} associations, ` +
    `Merged: ${s.merged}, Transitioned: ${s.transitioned}, ` +
    `Exposure GC: ${s.exposuresGc}`
  );
}

/**
 * Build the LLM prompt for generating a natural-language summary.
 */
export function buildSummaryPrompt(summary: ConsolidationSummary, personaHint?: string): string {
  const parts: string[] = [];

  parts.push(
    "You are generating a short notification about a memory maintenance cycle that just completed.",
  );
  parts.push("Write 1–3 sentences summarizing what happened in a natural, conversational tone.");
  parts.push("Focus on what matters to the user — skip zeros and uninteresting details.");
  parts.push(
    "Do NOT mention technical terms like 'reinforcement', 'decay', 'pruning', 'GC', or 'associations'.",
  );
  parts.push("Use metaphors related to memory, sleep, or organizing thoughts.");

  if (personaHint) {
    parts.push(`\nPersona: ${personaHint}. Match this voice and style.`);
  }

  parts.push("\nRaw consolidation data:");
  parts.push(`- Memories strengthened: ${summary.reinforced}`);
  parts.push(`- Memories faded: ${summary.decayed}`);
  parts.push(`- Memories removed: ${summary.pruned}`);
  parts.push(`- Duplicate memories merged: ${summary.merged}`);
  parts.push(`- Temporal transitions: ${summary.transitioned}`);
  if (summary.catchUpDecayed > 0) {
    parts.push(`- Catch-up fading (missed cycles): ${summary.catchUpDecayed}`);
  }

  parts.push("\nRespond with ONLY the notification text, nothing else.");

  return parts.join("\n");
}

// -- Temporal transition notifications --

/**
 * Format the detailed temporal transitions report.
 */
export function formatTemporalDetailedReport(count: number): string {
  return count > 0 ? `Temporal transitions: ${count} updated.` : "No temporal transitions needed.";
}

/**
 * Build the LLM prompt for a temporal transition summary.
 */
export function buildTemporalSummaryPrompt(count: number, personaHint?: string): string {
  const parts: string[] = [];

  parts.push("You are generating a short notification about a scheduled temporal memory review.");
  parts.push("Write 1–2 sentences summarizing what happened in a natural, conversational tone.");
  parts.push(
    "Temporal transitions mean some memories about future events became present or past, based on their dates.",
  );
  parts.push(
    "Do NOT use technical terms. Use natural language about time passing, events arriving, or dates changing.",
  );

  if (personaHint) {
    parts.push(`\nPersona: ${personaHint}. Match this voice and style.`);
  }

  if (count > 0) {
    parts.push(
      `\n${count} memories had their time perspective updated (e.g. a future event is now happening, or a present event is now in the past).`,
    );
  } else {
    parts.push("\nNo memories needed time updates right now — everything is current.");
  }

  parts.push("\nRespond with ONLY the notification text, nothing else.");

  return parts.join("\n");
}

/**
 * Generate a notification for temporal transitions.
 *
 * Returns the notification text, or null if level is "off" or "errors".
 * The "errors" level suppresses success notifications — actual errors are
 * handled by the caller's catch block, not by this function.
 */
export async function formatTemporalNotification(
  count: number,
  ctx: NotificationContext,
): Promise<string | null> {
  const log = ctx.logger ?? nullLogger;

  if (ctx.level === "off" || ctx.level === "errors") {
    return null;
  }

  if (ctx.level === "detailed") {
    return formatTemporalDetailedReport(count);
  }

  // level === "summary"
  if (!ctx.llm) {
    log.debug("temporal-notification: no LLM config, falling back to short message");
    return count > 0 ? TEMPORAL_FALLBACK_MESSAGE : null;
  }

  // Skip LLM call when nothing happened — not worth the cost
  if (count === 0) {
    return null;
  }

  try {
    const prompt = buildTemporalSummaryPrompt(count, ctx.personaHint);
    const text = await ctx.llm(prompt, { maxTokens: 1024, timeoutMs: 30_000 });
    return text.trim();
  } catch (err) {
    log.warn(
      `temporal-notification: LLM summary failed, using fallback: ${err instanceof Error ? err.message : String(err)}`,
    );
    return TEMPORAL_FALLBACK_MESSAGE;
  }
}

const TEMPORAL_FALLBACK_MESSAGE = "Temporal memory review complete.";
const FALLBACK_MESSAGE = "Memory maintenance complete.";

// -- Pending vectors --

/**
 * Tell the user when memories have been waiting for a vector over a whole
 * nightly run. This is what makes a long embedding outage visible: everything
 * else keeps working in keyword-only mode.
 */
export function formatPendingVectorsNotice(
  pending: number,
  lastError: string | null,
  ctx: ErrorNotificationContext,
): string | null {
  if (pending === 0 || ctx.notification === "off" || !ctx.errorNotification) return null;
  const count = pending === 1 ? "1 memory is" : `${pending} memories are`;
  const reason = lastError ? ` Last error: ${lastError.slice(0, 200)}` : "";
  return `${count} stored but can only be found by keyword, because embeddings are failing.${reason} I'll keep retrying; /memory-status shows the details.`;
}

/** Tell the user that duplicates pile up because the language model is unavailable. */
export function formatMergeSkippedNotice(
  mergeError: string | undefined,
  ctx: ErrorNotificationContext,
): string | null {
  if (!mergeError || ctx.notification === "off" || !ctx.errorNotification) return null;
  return `Duplicate memories were not merged, because the language model failed: ${mergeError.slice(0, 200)}`;
}

// -- Error notification formatting --

const CONSOLIDATION_ERROR_SHORT =
  "Memory maintenance encountered an issue — I'll retry next cycle.";
const TEMPORAL_ERROR_SHORT = "Temporal memory review encountered an issue — I'll retry next cycle.";

export type ErrorNotificationContext = {
  /** Notification level from config (controls verbosity). */
  notification: NotificationLevel;
  /** Whether error notifications are enabled (default true). */
  errorNotification: boolean;
};

/**
 * Format an error notification for a failed consolidation.
 *
 * Notifies unless level is "off" or `errorNotification` is explicitly `false`.
 * The notification level controls verbosity:
 *   - off → null (silent)
 *   - errors/summary → concise, non-technical message
 *   - detailed → full error details
 *
 * Returns the notification text, or null if error notifications are suppressed.
 */
export function formatConsolidationErrorNotification(
  error: unknown,
  ctx: ErrorNotificationContext,
): string | null {
  if (ctx.notification === "off" || !ctx.errorNotification) return null;

  if (ctx.notification === "detailed") {
    return `Memory consolidation failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  return CONSOLIDATION_ERROR_SHORT;
}

/**
 * Format an error notification for failed temporal transitions.
 *
 * Same contract as `formatConsolidationErrorNotification`.
 */
export function formatTemporalErrorNotification(
  error: unknown,
  ctx: ErrorNotificationContext,
): string | null {
  if (ctx.notification === "off" || !ctx.errorNotification) return null;

  if (ctx.notification === "detailed") {
    return `Temporal transitions failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  return TEMPORAL_ERROR_SHORT;
}

/**
 * Generate a notification for a consolidation result.
 *
 * Returns the notification text, or null if level is "off" or "errors".
 * The "errors" level suppresses success notifications — actual errors are
 * handled by the caller's catch block, not by this function.
 * Never throws — LLM failures degrade gracefully to a short fallback.
 */
export async function formatConsolidationNotification(
  result: ConsolidationResult,
  ctx: NotificationContext,
): Promise<string | null> {
  const log = ctx.logger ?? nullLogger;

  if (ctx.level === "off" || ctx.level === "errors") {
    return null;
  }

  if (ctx.level === "detailed") {
    return formatDetailedReport(result);
  }

  // level === "summary"
  if (!ctx.llm) {
    log.debug("consolidation-notification: no LLM config, falling back to short message");
    return FALLBACK_MESSAGE;
  }

  try {
    const prompt = buildSummaryPrompt(result.summary, ctx.personaHint);
    const text = await ctx.llm(prompt, { maxTokens: 1024, timeoutMs: 30_000 });
    return text.trim();
  } catch (err) {
    log.warn(
      `consolidation-notification: LLM summary failed, using fallback: ${err instanceof Error ? err.message : String(err)}`,
    );
    return FALLBACK_MESSAGE;
  }
}
