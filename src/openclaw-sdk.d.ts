/**
 * Types for OpenClaw SDK subpaths that ship without declarations.
 *
 * `openclaw/plugin-sdk/embedding-providers` and `provider-auth-runtime` are
 * supported runtime entry points, but the package has no `.d.ts` for them.
 * Only what this plugin uses is declared; tests/host exercises it for real.
 */

declare module "openclaw/plugin-sdk/embedding-providers" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

  export type EmbeddingCallOptions = {
    signal?: AbortSignal;
    inputType?: "query" | "document";
  };

  export type EmbeddingProvider = {
    id: string;
    model: string;
    embed(input: string, options?: EmbeddingCallOptions): Promise<number[]>;
    embedBatch(inputs: string[], options?: EmbeddingCallOptions): Promise<number[][]>;
  };

  export type EmbeddingProviderAdapter = {
    id: string;
    defaultModel?: string;
    /** Lower is preferred. Absent when the provider must be chosen explicitly. */
    autoSelectPriority?: number;
    create(options: {
      config: OpenClawConfig;
      agentDir?: string;
      model: string;
    }): Promise<{ provider: EmbeddingProvider | null }>;
  };

  export function getEmbeddingProvider(
    id: string,
    cfg?: OpenClawConfig,
  ): EmbeddingProviderAdapter | undefined;
  export function listEmbeddingProviders(cfg?: OpenClawConfig): EmbeddingProviderAdapter[];
}

declare module "openclaw/plugin-sdk/provider-auth-runtime" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

  export function resolveApiKeyForProvider(params: {
    provider: string;
    cfg?: OpenClawConfig;
    agentDir?: string;
    profileId?: string;
    /** Fail instead of falling back to another profile. */
    lockedProfile?: boolean;
  }): Promise<{ apiKey?: string; profileId?: string; source: string; mode: string }>;
}
