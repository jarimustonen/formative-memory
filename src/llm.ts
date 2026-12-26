/**
 * Language model access for background work: fact extraction, merging,
 * notifications and migration.
 *
 * By default the host runs the completion on its utility model, so every
 * credential the host supports works, including subscriptions. Setting
 * `llm.provider` calls that provider's API directly with an API key instead.
 */

import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { resolveApiKey } from "./api-key.ts";
import type { AssociativeMemoryConfig } from "./config.ts";
import { callLlm, type LlmProvider } from "./llm-caller.ts";
import type { Logger } from "./logger.ts";

export type LlmCall = (prompt: string, options?: LlmCallOptions) => Promise<string>;
export type LlmCallOptions = { signal?: AbortSignal; maxTokens?: number; timeoutMs?: number };

type DirectProvider = {
  api: LlmProvider;
  /** Provider id the host stores credentials under. */
  authProvider: string;
  baseUrl?: string;
  defaultModel: string;
};

const DIRECT_PROVIDERS: Record<string, DirectProvider> = {
  anthropic: { api: "anthropic", authProvider: "anthropic", defaultModel: "claude-haiku-5-5" },
  openai: { api: "openai", authProvider: "openai", defaultModel: "gpt-5.4-mini" },
  google: { api: "google", authProvider: "google", defaultModel: "gemini-3.5-flash-lite" },
  deepseek: {
    api: "openai",
    authProvider: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-v4-flash",
  },
};

const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 60_000;

type HostLlm = OpenClawPluginApi["runtime"]["llm"];

export async function resolveLlm(params: {
  config: AssociativeMemoryConfig["llm"];
  cfg: OpenClawConfig;
  agentDir?: string;
  host: HostLlm;
  logger?: Logger;
}): Promise<LlmCall> {
  const { config, cfg, agentDir, host, logger } = params;
  if (!config.provider) {
    if (config.model) logger?.warn("llm.model is ignored because llm.provider is not set");
    return hostLlm(host);
  }

  // Other providers must be OpenAI-compatible endpoints known to the host.
  const direct =
    DIRECT_PROVIDERS[config.provider] ?? configuredEndpoint(config.provider, config.model, cfg);
  if (!direct) {
    logger?.warn(
      `llm.provider "${config.provider}" needs both llm.model and models.providers.${config.provider}.baseUrl; using the host's model instead`,
    );
    return hostLlm(host);
  }
  const apiKey = await resolveApiKey(direct.authProvider, cfg, agentDir);
  if (!apiKey) {
    logger?.warn(`No API key found for llm.provider "${config.provider}"; using the host's model`);
    return hostLlm(host);
  }
  return (prompt, options = {}) =>
    callLlm(
      prompt,
      {
        provider: direct.api,
        apiKey,
        baseUrl: direct.baseUrl,
        model: config.model ?? direct.defaultModel,
        maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      },
      options.signal,
    );
}

function configuredEndpoint(
  provider: string,
  model: string | undefined,
  cfg: OpenClawConfig,
): DirectProvider | null {
  const baseUrl = cfg.models?.providers?.[provider]?.baseUrl;
  if (!baseUrl || !model) return null;
  return { api: "openai", authProvider: provider, baseUrl, defaultModel: model };
}

function hostLlm(host: HostLlm): LlmCall {
  return async (prompt, options = {}) => {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const result = await host.complete({
      messages: [{ role: "user", content: prompt }],
      useUtilityModel: true,
      maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      purpose: "formative-memory",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!result.text.trim()) {
      throw new Error(
        `${result.provider}/${result.model} returned no text (${result.stopReason ?? "unknown reason"})`,
      );
    }
    return result.text;
  };
}
