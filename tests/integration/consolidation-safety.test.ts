/**
 * Compaction-safety integration tests.
 *
 * Two regressions for the nightly consolidation cron, which runs in production
 * for Sylvia + Metka:
 *
 * 1. **Race window (SQLITE_BUSY).** The compat audit (docs/v0.6/compat-audit.md)
 *    flags that the plugin's consolidation and the host's own compaction can
 *    contend for the same SQLite file. node:sqlite is synchronous, so genuine
 *    concurrent contention only occurs cross-process (the host runs in its own
 *    process) — it cannot be reproduced with in-process async. What we *can*
 *    and must assert is the failure mode: when a write lock is held past our
 *    busy_timeout, consolidation fails *gracefully* — it returns an error
 *    string instead of throwing, and leaves the DB uncorrupted (clock not
 *    advanced, memories intact) so the next cron tick retries cleanly. This is
 *    the idempotency guarantee under contention.
 *
 * 2. **Abort honored end-to-end.** Driving the real cron path (the captured
 *    `before_agent_reply` heartbeat listener) with a tiny compaction timeout,
 *    consolidation must stop cleanly and still leave the DB consistent (clock
 *    advanced), never thrown half-done.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootPlugin } from "./harness.ts";
import { makeEmbeddingProviderMock, writeFakeAuth } from "./fixtures.ts";

const adapter = makeEmbeddingProviderMock();

vi.mock("openclaw/plugin-sdk/memory-core-host-engine-embeddings", () => ({
  getMemoryEmbeddingProvider: vi.fn(() => adapter),
  listMemoryEmbeddingProviders: vi.fn(() => [adapter]),
}));

const { mockCallLlm } = vi.hoisted(() => ({
  // Slow merge so an externally-fired abort lands mid-flight in the timeout test.
  mockCallLlm: vi.fn(async (prompt: string, _cfg: unknown, signal?: AbortSignal) => {
    if (typeof prompt === "string" && prompt.startsWith("Merge")) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 50);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          // AbortSignal.timeout() aborts with a TimeoutError, not an
          // AbortError — reject with the signal's real reason so the test
          // exercises the production abort-classification path.
          reject(signal.reason ?? new DOMException("timed out", "TimeoutError"));
        });
      });
      return "merged content (stub)";
    }
    return "stub-llm-response";
  }),
}));

vi.mock("../../src/llm-caller.ts", async () => {
  const actual = await vi.importActual<typeof import("../../src/llm-caller.ts")>(
    "../../src/llm-caller.ts",
  );
  return { ...actual, callLlm: mockCallLlm };
});

const boots: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (boots.length) boots.pop()!.cleanup();
  mockCallLlm.mockClear();
});

const CONSOLIDATION_TRIGGER = "__associative_memory_consolidation__";

function dbFile(tmpDir: string): string {
  return join(tmpDir, "memory", "associations.db");
}

describe("compaction safety: consolidation under contention", () => {
  it("fails gracefully (no corruption) when a writer holds the lock past busy_timeout", async () => {
    const boot = bootPlugin();
    boots.push(boot);
    writeFakeAuth(boot.agentDir);

    const store = boot.tool("memory_store");
    await store.execute("c1", { content: "User prefers tabs over spaces", type: "preference" });
    await store.execute("c2", { content: "User prefers tabs (not spaces) for indentation", type: "preference" });

    // A rival connection (stand-in for the host's compaction in its own
    // process) grabs and holds the write lock for the whole run. The plugin's
    // synchronous BEGIN IMMEDIATE waits out busy_timeout and then fails.
    const rival = new DatabaseSync(dbFile(boot.tmpDir));
    rival.exec("BEGIN IMMEDIATE");
    rival.exec("INSERT OR REPLACE INTO state (key, value) VALUES ('rival_probe', 'held')");

    let threw: unknown;
    let text = "";
    try {
      const sleep = boot.commands.find((c) => c.name === "memory-sleep")!;
      const result = await sleep.handler();
      text = String(result.text);
    } catch (err) {
      threw = err;
    }

    rival.exec("ROLLBACK");
    rival.close();

    // Graceful: the command surfaces a failure string, it does not throw out of
    // the handler.
    expect(threw, `handler threw instead of failing gracefully: ${String(threw)}`).toBeUndefined();
    expect(text.toLowerCase()).toContain("failed");

    // Uncorrupted: the pre-merge transaction rolled back atomically, so the
    // clock was never advanced — the next run redoes everything cleanly with no
    // double-decay — and the stored memories are still present.
    const verify = new DatabaseSync(dbFile(boot.tmpDir));
    const clock = verify.prepare(
      "SELECT value FROM state WHERE key = 'last_consolidation_at'",
    ).get() as { value?: string } | undefined;
    expect(clock?.value ?? null).toBeNull();
    const count = verify.prepare("SELECT COUNT(*) AS n FROM memories").get() as { n: number };
    expect(count.n).toBe(2);
    verify.close();

    // The next cron tick retries cleanly now that the lock is released: a
    // second run succeeds and advances the clock. This is the header-level
    // "retries cleanly" guarantee — the failed run left no poison state.
    const sleep2 = boot.commands.find((c) => c.name === "memory-sleep")!;
    const retry = await sleep2.handler();
    expect(retry.text.toLowerCase()).not.toContain("failed");
    const verify2 = new DatabaseSync(dbFile(boot.tmpDir));
    const clock2 = verify2.prepare(
      "SELECT value FROM state WHERE key = 'last_consolidation_at'",
    ).get() as { value?: string } | undefined;
    expect(clock2?.value).toBeTruthy();
    verify2.close();
  });

  it("honors an abort on the cron path and still advances the clock", async () => {
    // timeoutSeconds=1 is the smallest effective deadline; the slow merge mock
    // (and any catch-up) is engineered to outlast it so the abort fires.
    const boot = bootPlugin({
      config: { agents: { defaults: { compaction: { timeoutSeconds: 1 } } } },
    });
    boots.push(boot);
    writeFakeAuth(boot.agentDir);

    const store = boot.tool("memory_store");
    // Many near-duplicate pairs → enough merge work that 1s cannot finish.
    for (let i = 0; i < 12; i++) {
      await store.execute(`p${i}a`, { content: `note variant ${i} alpha beta gamma`, type: "fact" });
      await store.execute(`p${i}b`, { content: `note variant ${i} alpha beta gamma delta`, type: "fact" });
    }

    const listener = boot.events.find((e) => e.event === "before_agent_reply")!;

    // Fire the heartbeat consolidation event the same way the host's cron does.
    const result = await listener.handler(
      { cleanedBody: CONSOLIDATION_TRIGGER },
      { trigger: "heartbeat", workspaceDir: boot.workspaceDir, sessionKey: "main" },
    );

    // The handler is fail-open: it returns handled=true with a notification or
    // nothing, but must never throw. The DB must be consistent afterwards.
    expect(result?.handled).toBe(true);
    const verify = new DatabaseSync(dbFile(boot.tmpDir));
    const clock = verify.prepare(
      "SELECT value FROM state WHERE key = 'last_consolidation_at'",
    ).get() as { value?: string } | undefined;
    // Clock advanced inside the pre-merge transaction regardless of whether the
    // merge phase finished or was cut off by the deadline — the idempotency
    // guarantee holds on the real cron path. (The unit tests in
    // consolidation.test.ts assert the mid-merge abort branch directly.)
    expect(clock?.value).toBeTruthy();
    verify.close();
  });

  it("claims the consolidation event when the host reports trigger \"cron\"", async () => {
    // OpenClaw 2026.12 runs scheduled system events with trigger "cron" instead
    // of "heartbeat"; the nightly consolidation silently stopped claiming them.
    const boot = bootPlugin();
    boots.push(boot);
    writeFakeAuth(boot.agentDir);
    const listener = boot.events.find((e) => e.event === "before_agent_reply")!;

    const ignored = await listener.handler(
      { cleanedBody: CONSOLIDATION_TRIGGER },
      { trigger: "user", workspaceDir: boot.workspaceDir, sessionKey: "main" },
    );
    expect(ignored).toBeUndefined();

    const result = await listener.handler(
      { cleanedBody: `[cron:086553d7 Associative Memory Consolidation] ${CONSOLIDATION_TRIGGER}\nCurrent time: now\n\nThis is an unattended scheduled run.` },
      { trigger: "cron", workspaceDir: boot.workspaceDir, sessionKey: "main" },
    );
    expect(result?.handled).toBe(true);
  });
});
