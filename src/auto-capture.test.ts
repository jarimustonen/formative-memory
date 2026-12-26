import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoCapture } from "./auto-capture.ts";
import { nullLogger } from "./logger.ts";
import { MemoryManager } from "./memory-manager.ts";

const MINUTE = 60_000;
let dir: string;
let manager: MemoryManager;
let capture: AutoCapture;
const llm = vi.fn();
const logger = { ...nullLogger, warn: vi.fn(), error: vi.fn() };

const queue = (key: string, text: string) =>
  manager.getDatabase().insertCommittedTurn(key, new Date().toISOString(), text);
const contents = () =>
  manager
    .getDatabase()
    .getAllMemories()
    .map((m) => m.content);
const answer = (...facts: string[]) =>
  JSON.stringify(facts.map((content) => ({ type: "fact", content })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  llm.mockReset();
  dir = mkdtempSync(join(tmpdir(), "capture-"));
  manager = new MemoryManager(dir, null);
  capture = new AutoCapture({ manager, getLlm: async () => llm, logger });
});
afterEach(() => {
  capture.stop();
  manager.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("AutoCapture", () => {
  it("stores the facts of every waiting turn, oldest first", async () => {
    queue("t1", "User: first");
    vi.advanceTimersByTime(1000);
    queue("t2", "User: second");
    llm.mockResolvedValueOnce(answer("A", "B")).mockResolvedValueOnce("[]");
    await capture.run();
    expect(llm.mock.calls.map(([prompt]) => /User: (\w+)$/.exec(prompt)![1])).toEqual([
      "first",
      "second",
    ]);
    expect(contents().sort()).toEqual(["A", "B"]);
    expect(manager.getDatabase().getAllMemories()[0].source).toBe("auto_capture");
    expect(manager.getDatabase().countPendingCaptures()).toBe(0);
  });

  it("retries by itself after a model outage", async () => {
    queue("t1", "User: hello");
    queue("t2", "User: again");
    llm.mockRejectedValueOnce(new Error("overloaded"));
    await capture.run();
    expect(llm).toHaveBeenCalledOnce(); // no point in trying the others now
    expect(manager.getDatabase().countPendingCaptures()).toBe(2);

    llm.mockResolvedValue(answer("Remembered"));
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(contents()).toEqual(["Remembered"]);
    expect(manager.getDatabase().countPendingCaptures()).toBe(0);
  });

  it("continues after a restart", async () => {
    queue("t1", "User: hello");
    llm.mockImplementation(
      (_prompt, { signal }) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
    const interrupted = capture.run();
    await vi.advanceTimersByTimeAsync(0);
    capture.stop();
    await interrupted;
    expect(manager.getDatabase().countPendingCaptures()).toBe(1);

    vi.advanceTimersByTime(6 * MINUTE);
    llm.mockReset().mockResolvedValue(answer("Remembered"));
    capture = new AutoCapture({ manager, getLlm: async () => llm, logger });
    await capture.run();
    expect(contents()).toEqual(["Remembered"]);
  });

  it("waits out a long outage, but does not keep the text forever", async () => {
    const DAY = 24 * 60 * MINUTE;
    queue("t1", "User: hello");
    llm.mockRejectedValue(new Error("no model"));
    await capture.run();
    await vi.advanceTimersByTimeAsync(29 * DAY);
    expect(manager.getDatabase().countPendingCaptures()).toBe(1);
    expect(llm.mock.calls.length).toBeLessThan(150);
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(manager.getDatabase().countPendingCaptures()).toBe(0);
  });

  it("does not take an unusable answer for an empty one", async () => {
    queue("t1", "User: hello");
    llm.mockResolvedValueOnce('[{"type": "fact", "content":').mockResolvedValueOnce(answer("Kept"));
    await capture.run();
    expect(manager.getDatabase().countPendingCaptures()).toBe(1);
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(contents()).toEqual(["Kept"]);

    queue("t2", "User: hopeless");
    llm.mockReset().mockResolvedValue("I cannot help with that.");
    await capture.run();
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(llm).toHaveBeenCalledTimes(3);
    expect(manager.getDatabase().countPendingCaptures()).toBe(0);
  });
});
