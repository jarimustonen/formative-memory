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
 * config, mirroring OpenClaw's `resolveCompactionTimeoutMs`.
 *
 * The plugin's nightly consolidation runs under the host's hook/compaction
 * timeout budget. We self-impose the same budget so we stop cleanly *before*
 * the host races us out — at which point our work would otherwise continue
 * unbounded in the background with no one awaiting it.
 *
 * `agents.defaults.compaction.timeoutSeconds` is the operator-facing lever
 * (Success Criteria: "explicit longer timeout"). Falls back to the host's
 * 900s (15 min) embedded-compaction default when unset.
 */
export const DEFAULT_COMPACTION_TIMEOUT_MS = 900_000;
const MAX_SAFE_TIMEOUT_MS = 2_147_000_000;

export function resolveConsolidationTimeoutMs(cfg: unknown): number {
  const raw = (cfg as { agents?: { defaults?: { compaction?: { timeoutSeconds?: unknown } } } })
    ?.agents?.defaults?.compaction?.timeoutSeconds;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.floor(raw) * 1000, MAX_SAFE_TIMEOUT_MS);
  }
  return DEFAULT_COMPACTION_TIMEOUT_MS;
}
