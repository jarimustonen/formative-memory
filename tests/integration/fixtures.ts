/**
 * Shared fixtures for integration tests.
 *
 * Centralizing these prevents adapter-shape drift between test files. If the
 * MemoryEmbeddingProviderAdapter contract or AuthProfileStore schema changes
 * upstream, there is one place to update.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";

/**
 * Deterministic, content-aware embedding: tokens hash into buckets so
 * queries sharing tokens score higher than unrelated text. Strong enough
 * for store→search round-trip coverage; **not** a substitute for
 * real semantic ranking (see embedding-provider-contract).
 */
export function tokenHashEmbedding(text: string, dim = 1536): number[] {
  const v = Array.from<number>({ length: dim }).fill(0);
  for (const token of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 0;
    for (let i = 0; i < token.length; i++) h = (h * 31 + token.charCodeAt(i)) >>> 0;
    v[h % dim]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

/** Constant vector — for smoke-only paths that just need an embedQuery call. */
export function constantEmbedding(dim = 1536): number[] {
  return Array.from({ length: dim }, () => 0.1);
}

export interface EmbeddingProviderMock {
  id: string;
  defaultModel: string;
  autoSelectPriority: number;
  create: ReturnType<typeof vi.fn>;
  embedQuery: ReturnType<typeof vi.fn>;
  embedBatch: ReturnType<typeof vi.fn>;
}

/**
 * Build a MemoryEmbeddingProviderAdapter-shaped mock. The returned `create`
 * spy resolves to a provider exposing the embed functions also exposed at
 * top level so tests can assert against either side.
 */
export function makeEmbeddingProviderMock(opts: {
  id?: string;
  model?: string;
  autoSelectPriority?: number;
  embed?: (text: string) => number[];
} = {}): EmbeddingProviderMock {
  const id = opts.id ?? "openai";
  const model = opts.model ?? "text-embedding-3-small";
  const autoSelectPriority = opts.autoSelectPriority ?? 20;
  const embed = opts.embed ?? ((text: string) => tokenHashEmbedding(text));
  const embedQuery = vi.fn(async (text: string) => embed(text));
  const embedBatch = vi.fn(async (texts: string[]) => texts.map((t) => embed(t)));
  const create = vi.fn(async () => ({
    provider: { id, model, embedQuery, embedBatch },
  }));
  return { id, defaultModel: model, autoSelectPriority, create, embedQuery, embedBatch };
}

/**
 * Stamp an AuthProfileStore-shaped auth-profiles.json into agentDir so the
 * SDK's resolveApiKeyForProvider finds a (fake) key. Used by the standalone
 * fallback path and by tests that need /memory-sleep to see an LLM config.
 */
export function writeFakeAuth(agentDir: string, provider = "openai"): void {
  writeFileSync(
    join(agentDir, "auth-profiles.json"),
    JSON.stringify({
      version: 1,
      profiles: {
        [`${provider}:default`]: {
          type: "api_key",
          provider,
          key: "sk-test-fake",
        },
      },
    }),
  );
}
