/**
 * Embedding providers.
 *
 * OpenAI and Gemini are called directly: that keeps them working when a
 * restrictive `plugins.allow` hides the host's own provider plugins, and lets
 * the plugin insist on an API key (see api-key.ts). Every other provider comes
 * from the host's embedding-provider registry.
 */

import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import {
  getEmbeddingProvider,
  listEmbeddingProviders,
  type EmbeddingProviderAdapter,
} from "openclaw/plugin-sdk/embedding-providers";
import { resolveApiKey } from "./api-key.ts";
import { fetchWithTimeout } from "./http.ts";

/**
 * What the rest of the plugin needs from a provider. Queries and stored
 * documents have separate methods because several providers embed them into
 * different sub-spaces.
 */
export type TextEmbedder = {
  id: string;
  model: string;
  embedQuery(text: string): Promise<number[]>;
  embedDocuments(texts: string[]): Promise<number[][]>;
};

export type EmbeddingContext = {
  cfg: OpenClawConfig;
  agentDir?: string;
};

/**
 * Longest text sent to a provider. Keeps one oversized memory below the
 * smallest common input limit (8k tokens) instead of failing forever; the
 * full text is still stored and keyword-indexed.
 */
const MAX_INPUT_CHARS = 16_000;

// -- Response validation helpers --

/**
 * Validate that a value is an array of numbers, throwing a clear error if not.
 * Used to catch malformed API responses early (e.g. proxy error pages returning
 * 200, rate-limit bodies in a 200 response, schema changes by the provider).
 */
function assertNumberArray(value: unknown, context: string): number[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid embedding response: ${context} is not an array`);
  }
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "number") {
      throw new Error(`Invalid embedding response: ${context}[${i}] is not a number`);
    }
  }
  return value as number[];
}

// -- OpenAI embedding provider --

const OPENAI_DEFAULT_MODEL = "text-embedding-3-small";
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

async function openAiEmbed(
  texts: string[],
  apiKey: string,
  baseUrl: string,
  model: string,
  timeoutMs: number,
): Promise<number[][]> {
  if (texts.length === 0) return [];

  const response = await fetchWithTimeout(
    `${baseUrl}/embeddings`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: texts }),
    },
    timeoutMs,
    "OpenAI Embeddings API call",
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`OpenAI Embeddings API error ${response.status}: ${body.slice(0, 200)}`);
  }

  // Expected shape: { data: [{ embedding: number[], index: number }, ...] }
  const data = (await response.json()) as { data?: unknown } | null;
  if (!data || !Array.isArray(data.data)) {
    throw new Error(
      `OpenAI Embeddings API returned invalid response: missing "data" array`,
    );
  }

  const items = data.data.map((item: unknown, i: number) => {
    if (!item || typeof item !== "object") {
      throw new Error(`OpenAI Embeddings API returned invalid item at index ${i}`);
    }
    const record = item as { embedding?: unknown; index?: unknown };
    if (typeof record.index !== "number") {
      throw new Error(
        `OpenAI Embeddings API returned invalid item at index ${i}: missing numeric "index"`,
      );
    }
    return {
      index: record.index,
      embedding: assertNumberArray(record.embedding, `data[${i}].embedding`),
    };
  });

  items.sort((a: { index: number }, b: { index: number }) => a.index - b.index);
  return items.map((item: { embedding: number[] }) => item.embedding);
}

function createOpenAiProvider(apiKey: string, baseUrl: string, model?: string): TextEmbedder {
  const resolvedModel = model || OPENAI_DEFAULT_MODEL;
  return {
    id: "openai",
    model: resolvedModel,
    async embedQuery(text: string): Promise<number[]> {
      const [result] = await openAiEmbed([text], apiKey, baseUrl, resolvedModel, 30_000);
      return result;
    },
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return openAiEmbed(texts, apiKey, baseUrl, resolvedModel, 60_000);
    },
  };
}

// -- Gemini embedding provider --

const GEMINI_DEFAULT_MODEL = "gemini-embedding-001";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
/** Gemini's batchEmbedContents endpoint enforces a hard limit of 100 items per request. */
const GEMINI_BATCH_LIMIT = 100;

/**
 * Gemini auth goes in the `x-goog-api-key` header, not the URL query string.
 * Keys in URLs leak into proxy logs, APM traces, and error reports.
 */
function geminiHeaders(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-goog-api-key": apiKey,
  };
}

type GeminiTaskType = "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";

async function geminiEmbedSingle(
  text: string,
  apiKey: string,
  model: string,
  timeoutMs: number,
  taskType?: GeminiTaskType,
): Promise<number[]> {
  const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:embedContent`;
  const response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: geminiHeaders(apiKey),
      body: JSON.stringify({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        ...(taskType ? { taskType } : {}),
      }),
    },
    timeoutMs,
    "Gemini embedContent call",
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Gemini Embeddings API error ${response.status}: ${body.slice(0, 200)}`);
  }

  // Expected shape: { embedding: { values: number[] } }
  const data = (await response.json()) as { embedding?: unknown } | null;
  if (!data || !data.embedding || typeof data.embedding !== "object") {
    throw new Error(
      `Gemini Embeddings API returned invalid response: missing "embedding" object`,
    );
  }
  return assertNumberArray(
    (data.embedding as { values?: unknown }).values,
    "embedding.values",
  );
}

async function geminiEmbedBatchChunk(
  texts: string[],
  apiKey: string,
  model: string,
  timeoutMs: number,
  taskType?: GeminiTaskType,
): Promise<number[][]> {
  const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:batchEmbedContents`;
  const response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: geminiHeaders(apiKey),
      body: JSON.stringify({
        requests: texts.map((text) => ({
          model: `models/${model}`,
          content: { parts: [{ text }] },
          ...(taskType ? { taskType } : {}),
        })),
      }),
    },
    timeoutMs,
    "Gemini batchEmbedContents call",
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Gemini Embeddings API error ${response.status}: ${body.slice(0, 200)}`);
  }

  // Expected shape: { embeddings: [{ values: number[] }, ...] }
  const data = (await response.json()) as { embeddings?: unknown } | null;
  if (!data || !Array.isArray(data.embeddings)) {
    throw new Error(
      `Gemini Embeddings API returned invalid response: missing "embeddings" array`,
    );
  }
  return data.embeddings.map((e: unknown, i: number) => {
    if (!e || typeof e !== "object") {
      throw new Error(`Gemini Embeddings API returned invalid item at index ${i}`);
    }
    return assertNumberArray(
      (e as { values?: unknown }).values,
      `embeddings[${i}].values`,
    );
  });
}

async function geminiEmbed(
  texts: string[],
  apiKey: string,
  model: string,
  timeoutMs: number,
  taskType?: GeminiTaskType,
): Promise<number[][]> {
  if (texts.length === 0) return [];

  if (texts.length === 1) {
    const result = await geminiEmbedSingle(texts[0], apiKey, model, timeoutMs, taskType);
    return [result];
  }

  // Chunk to the API's 100-item batch limit. Exceeding it returns 400.
  const results: number[][] = [];
  for (let i = 0; i < texts.length; i += GEMINI_BATCH_LIMIT) {
    const chunk = texts.slice(i, i + GEMINI_BATCH_LIMIT);
    const chunkResults = await geminiEmbedBatchChunk(chunk, apiKey, model, timeoutMs, taskType);
    results.push(...chunkResults);
  }
  return results;
}

/** Accept both `gemini-embedding-001` and `gemini:gemini-embedding-001`. */
function stripGeminiPrefix(model: string): string {
  return model.startsWith("gemini:") ? model.slice("gemini:".length) : model;
}

function createGeminiProvider(apiKey: string, model?: string): TextEmbedder {
  const resolvedModel = stripGeminiPrefix(model || GEMINI_DEFAULT_MODEL);
  return {
    id: "gemini",
    model: resolvedModel,
    async embedQuery(text: string): Promise<number[]> {
      const [result] = await geminiEmbed([text], apiKey, resolvedModel, 30_000, "RETRIEVAL_QUERY");
      return result;
    },
    async embedDocuments(texts: string[]): Promise<number[][]> {
      return geminiEmbed(texts, apiKey, resolvedModel, 60_000, "RETRIEVAL_DOCUMENT");
    },
  };
}

// -- Resolution --

type CreateEmbedder = (ctx: EmbeddingContext, model?: string) => Promise<TextEmbedder>;

const DIRECT_PROVIDERS: Partial<Record<string, CreateEmbedder>> = {
  openai: async ({ cfg, agentDir }, model) =>
    createOpenAiProvider(
      await requireApiKey("openai", cfg, agentDir),
      openAiBaseUrl(cfg),
      model,
    ),
  gemini: async ({ cfg, agentDir }, model) =>
    createGeminiProvider(await requireApiKey("google", cfg, agentDir), model),
};

async function requireApiKey(
  provider: string,
  cfg: OpenClawConfig,
  agentDir?: string,
): Promise<string> {
  const apiKey = await resolveApiKey(provider, cfg, agentDir);
  if (!apiKey) throw new Error(`no API key found for ${provider}`);
  return apiKey;
}

/** A configured OpenAI-compatible endpoint, ignoring the ChatGPT subscription backend. */
function openAiBaseUrl(cfg: OpenClawConfig): string {
  const configured = cfg.models?.providers?.openai?.baseUrl?.trim();
  if (!configured || URL.parse(configured)?.hostname.endsWith("chatgpt.com")) {
    return OPENAI_DEFAULT_BASE_URL;
  }
  return configured.replace(/\/+$/, "");
}

async function createFromHost(
  adapter: EmbeddingProviderAdapter,
  ctx: EmbeddingContext,
  model?: string,
): Promise<TextEmbedder> {
  const { provider } = await adapter.create({
    config: ctx.cfg,
    agentDir: ctx.agentDir,
    model: model ?? adapter.defaultModel ?? "",
  });
  if (!provider) throw new Error("the host adapter returned no provider");
  return {
    id: adapter.id,
    model: provider.model,
    embedQuery: (text) => provider.embed(text, { inputType: "query" }),
    embedDocuments: (texts) => provider.embedBatch(texts, { inputType: "document" }),
  };
}

/**
 * Resolve the provider to use.
 *
 * `auto` tries OpenAI, then Gemini, then whatever the host offers by priority.
 * Each uses its default model, since a model name only fits one provider.
 */
export async function resolveTextEmbedder(
  providerId: string,
  ctx: EmbeddingContext,
  model?: string,
): Promise<TextEmbedder> {
  if (providerId !== "auto") {
    const direct = DIRECT_PROVIDERS[providerId];
    const adapter = direct ? undefined : getEmbeddingProvider(providerId, ctx.cfg);
    if (!direct && !adapter) {
      throw new Error(`Unknown embedding provider "${providerId}"`);
    }
    try {
      return guard(await (direct ? direct(ctx, model) : createFromHost(adapter!, ctx, model)));
    } catch (err) {
      throw new Error(`Embedding provider "${providerId}" is unavailable: ${errorText(err)}`, {
        cause: err,
      });
    }
  }

  const candidates: Array<{ id: string; create: () => Promise<TextEmbedder> }> = [
    ...Object.entries(DIRECT_PROVIDERS).map(([id, create]) => ({ id, create: () => create!(ctx) })),
    ...listEmbeddingProviders(ctx.cfg)
      .filter((a) => !(a.id in DIRECT_PROVIDERS) && typeof a.autoSelectPriority === "number")
      .toSorted((a, b) => a.autoSelectPriority! - b.autoSelectPriority!)
      .map((adapter) => ({ id: adapter.id, create: () => createFromHost(adapter, ctx) })),
  ];
  const errors: string[] = [];
  for (const { id, create } of candidates) {
    try {
      return guard(await create());
    } catch (err) {
      errors.push(`${id}: ${errorText(err)}`);
    }
  }
  throw new Error(`No embedding provider is available (${errors.join("; ")})`);
}

/** Bound input length and reject malformed vectors before they reach the database. */
function guard(embedder: TextEmbedder): TextEmbedder {
  const label = `${embedder.id}/${embedder.model}`;
  const check = (vector: unknown): number[] => {
    if (!Array.isArray(vector) || vector.length === 0 || !vector.every(Number.isFinite)) {
      throw new Error(`Embedding provider ${label} returned an invalid vector`);
    }
    return vector as number[];
  };
  const clip = (text: string) => text.slice(0, MAX_INPUT_CHARS);
  return {
    id: embedder.id,
    model: embedder.model,
    embedQuery: async (text) => check(await embedder.embedQuery(clip(text))),
    embedDocuments: async (texts) => {
      if (texts.length === 0) return [];
      const vectors = await embedder.embedDocuments(texts.map(clip));
      if (!Array.isArray(vectors) || vectors.length !== texts.length) {
        throw new Error(
          `Embedding provider ${label} returned ${
            Array.isArray(vectors) ? vectors.length : "no"
          } vectors for ${texts.length} texts`,
        );
      }
      return vectors.map(check);
    },
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
