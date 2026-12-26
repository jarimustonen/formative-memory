/**
 * API-key lookup for the plugin's own provider calls.
 *
 * The host resolves credentials through the chat auth order. When that order
 * leads to an OAuth subscription, its token is useless for the provider's
 * public API (OpenAI answers 429 credit_balance_exhausted). So only API keys
 * are accepted here, and API-key profiles are tried before the order.
 */

import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import { resolveApiKeyForProvider } from "openclaw/plugin-sdk/provider-auth-runtime";

/** Resolve an API key for `provider`, or null when only other credentials exist. */
export async function resolveApiKey(
  provider: string,
  cfg: OpenClawConfig,
  agentDir?: string,
): Promise<string | null> {
  for (const profileId of apiKeyProfiles(provider, cfg)) {
    try {
      const auth = await resolveApiKeyForProvider({
        provider,
        cfg,
        agentDir,
        profileId,
        lockedProfile: true,
      });
      if (auth.mode === "api-key" && auth.apiKey) return auth.apiKey;
    } catch {
      // No such profile, or it is unusable: try the next one.
    }
  }

  // Environment variables and models.providers.<id>.apiKey.
  try {
    const auth = await resolveApiKeyForProvider({ provider, cfg, agentDir });
    return auth.mode === "api-key" && auth.apiKey ? auth.apiKey : null;
  } catch {
    return null; // the SDK throws when nothing is configured
  }
}

/** `<provider>:default` first, then other API-key profiles named in the config. */
function apiKeyProfiles(provider: string, cfg: OpenClawConfig): string[] {
  const configured = Object.entries(cfg.auth?.profiles ?? {})
    .filter(([, profile]) => profile.provider === provider && profile.mode === "api_key")
    .map(([id]) => id);
  return [...new Set([`${provider}:default`, ...configured])];
}
