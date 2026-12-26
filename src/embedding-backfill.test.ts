import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddingBackfill } from "./embedding-backfill.ts";
import { MemoryManager } from "./memory-manager.ts";

const MINUTE = 60_000;
let dir: string;
let manager: MemoryManager;
let backfill: EmbeddingBackfill;
let dimensions: number | null;
const embedDocuments = vi.fn(async (texts: string[]) => texts.map(() => [1, 0, 0]));

const remember = (content: string) =>
  manager.store({ content, type: "fact", source: "agent_tool", deferEmbedding: true });
const db = () => manager.getDatabase();

beforeEach(() => {
  vi.useFakeTimers();
  embedDocuments.mockReset().mockImplementation(async (texts) => texts.map(() => [1, 0, 0]));
  dimensions = 3;
  dir = mkdtempSync(join(tmpdir(), "backfill-"));
  manager = new MemoryManager(dir, null);
  backfill = new EmbeddingBackfill({ db: db(), embedDocuments, getDimensions: () => dimensions });
});
afterEach(() => {
  backfill.stop();
  manager.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("EmbeddingBackfill", () => {
  it("embeds only what lacks a usable vector", async () => {
    const [good, missing, other] = await Promise.all(
      ["good", "missing", "other model"].map(remember),
    );
    db().setEmbedding(good.id, [0, 1, 0]);
    db().setEmbedding(other.id, [1, 2, 3, 4]);
    expect(backfill.pending()).toBe(2);
    expect(await backfill.run()).toBe(2);
    expect(embedDocuments.mock.calls.flat(2).sort()).toEqual(["missing", "other model"]);
    expect(db().getEmbedding(good.id)).toEqual([0, 1, 0]);
    expect(db().getEmbedding(missing.id)).toEqual([1, 0, 0]);

    embedDocuments.mockClear();
    expect(await backfill.run()).toBe(0);
    expect(embedDocuments).not.toHaveBeenCalled();
  });

  it("does not judge vectors before the provider's dimensions are known", async () => {
    const { id } = await remember("old");
    db().setEmbedding(id, [1, 2]);
    dimensions = null;
    expect(backfill.pending()).toBe(0);
  });

  it("limits one run and continues by itself", async () => {
    for (let i = 0; i < 600; i++) await remember(`memory ${i}`);
    expect(await backfill.run()).toBeLessThanOrEqual(512);
    expect(backfill.pending()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(backfill.pending()).toBe(0);
  });

  it("works around a text the provider refuses", async () => {
    for (const text of ["bad", "one", "two", "three"]) await remember(text);
    embedDocuments.mockImplementation(async (texts) => {
      if (texts.includes("bad")) throw new Error("rejected");
      return texts.map(() => [1, 0, 0]);
    });
    expect(await backfill.run()).toBe(3);
    expect(backfill.pending()).toBe(1);
    // It keeps being offered, ever more rarely.
    embedDocuments.mockClear();
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(embedDocuments.mock.calls.length).toBeGreaterThan(2);
    expect(embedDocuments.mock.calls.length).toBeLessThan(80);
  });

  it("backs off during an outage and recovers by itself", async () => {
    for (let i = 0; i < 40; i++) await remember(`memory ${i}`);
    embedDocuments.mockRejectedValue(new Error("429"));
    expect(await backfill.run()).toBe(0);
    expect(embedDocuments).toHaveBeenCalledTimes(4);
    expect(backfill.lastError).toBe("429");
    await vi.advanceTimersByTimeAsync(12 * 60 * MINUTE);
    expect(embedDocuments.mock.calls.length).toBeLessThan(4 * 20);

    embedDocuments.mockImplementation(async (texts) => texts.map(() => [1, 0, 0]));
    await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE);
    expect(backfill.pending()).toBe(0);
    expect(backfill.lastError).toBeNull();
  });

  it("runs once at a time and does nothing after stop", async () => {
    await remember("memory");
    await Promise.all([backfill.run(), backfill.run()]);
    expect(embedDocuments).toHaveBeenCalledOnce();
    await remember("another");
    backfill.stop();
    backfill.schedule();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(embedDocuments).toHaveBeenCalledOnce();
  });

  it("does not revive a memory deleted during the request", async () => {
    const { id } = await remember("short-lived");
    embedDocuments.mockImplementation(async () => {
      db().deleteMemory(id);
      return [[1, 0, 0]];
    });
    await backfill.run();
    expect(db().hasEmbeddings()).toBe(false);
  });
});
