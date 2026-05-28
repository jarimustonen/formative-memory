/**
 * Abort helpers shared across the consolidation / compaction-safety paths.
 */

/**
 * True when `err` represents a cancelled operation rather than a real failure.
 *
 * Covers the shapes our abort sources actually produce: a `DOMException`/`Error`
 * with `name === "AbortError"` (manual `AbortController`, `fetch`),
 * `name === "TimeoutError"` (`AbortSignal.timeout`, our self-imposed deadline),
 * and the `ABORT_ERR` code some runtimes set. Used to distinguish a deliberate
 * cancellation (finalize committed work, no error notification) from a genuine
 * consolidation failure (surface to the user).
 */
export function isAbortError(err: unknown): boolean {
  if (err == null || typeof err !== "object") return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === "AbortError" || e.name === "TimeoutError" || e.code === "ABORT_ERR";
}

/**
 * Resolve the consolidation deadline (ms) from the host's compaction timeout
 * config, derived from OpenClaw's `resolveCompactionTimeoutMs`.
 *
 * The plugin's nightly consolidation runs under the host's hook/compaction
 * timeout budget. We self-impose a slightly *shorter* budget (the host's value
 * minus a preemption margin) so the abortable merge phase stops cleanly a beat
 * *before* the host races us out — at which point our async work would
 * otherwise continue unbounded in the background with nothing awaiting it.
 * (The margin only helps the async, signal-cooperative parts: it cannot
 * interrupt a synchronous node:sqlite transaction or a busy_timeout wait.)
 *
 * `agents.defaults.compaction.timeoutSeconds` is the operator-facing lever
 * (Success Criteria: "explicit longer timeout"). A value below 1s (e.g. a
 * fractional 0.5) would floor to a 0ms — i.e. immediate — abort, silently
 * stopping consolidation entirely; such values are rejected in favor of the
 * default. Unset/invalid falls back to the host's 900s embedded default.
 */
export const DEFAULT_COMPACTION_TIMEOUT_MS = 900_000;
const MAX_SAFE_TIMEOUT_MS = 2_147_000_000;
/** Fraction of the host budget we allow ourselves, leaving headroom to preempt. */
const PREEMPTION_MARGIN = 0.9;

export function resolveConsolidationTimeoutMs(cfg: unknown): number {
  const raw = (cfg as { agents?: { defaults?: { compaction?: { timeoutSeconds?: unknown } } } })
    ?.agents?.defaults?.compaction?.timeoutSeconds;
  // Require a whole second or more: anything that floors to 0 would abort
  // immediately and is treated as "unset".
  const hostMs =
    typeof raw === "number" && Number.isFinite(raw) && Math.floor(raw) >= 1
      ? Math.min(Math.floor(raw) * 1000, MAX_SAFE_TIMEOUT_MS)
      : DEFAULT_COMPACTION_TIMEOUT_MS;
  return Math.floor(hostMs * PREEMPTION_MARGIN);
}
