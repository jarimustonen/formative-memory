import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveLlm } from "./llm.ts";
import { nullLogger } from "./logger.ts";

const { callLlm, resolveApiKey } = vi.hoisted(() => ({
  callLlm: vi.fn(async (..._args: any[]) => "direct answer"),
  resolveApiKey: vi.fn(async (..._args: any[]): Promise<string | null> => "sk-key"),
}));
vi.mock("./llm-caller.ts", () => ({ callLlm }));
vi.mock("./api-key.ts", () => ({ resolveApiKey }));

const complete = vi.fn();
const host = { complete } as any;
const logger = { ...nullLogger, warn: vi.fn() };
const resolve = (config: { provider?: string; model?: string }, cfg = {} as OpenClawConfig) =>
  resolveLlm({ config, cfg, host, logger });

beforeEach(() => {
  vi.clearAllMocks();
  complete.mockResolvedValue({ text: "host answer", provider: "p", model: "m" });
});

describe("resolveLlm", () => {
  it("runs on the host's utility model by default", async () => {
    const llm = await resolve({});
    expect(await llm("hello", { maxTokens: 10 })).toBe("host answer");
    expect(complete.mock.calls[0][0]).toMatchObject({
      messages: [{ role: "user", content: "hello" }],
      useUtilityModel: true,
      maxTokens: 10,
    });
    expect(resolveApiKey).not.toHaveBeenCalled();
  });

  it("treats an empty answer from the host as a failure", async () => {
    complete.mockResolvedValue({ text: " ", provider: "p", model: "m", stopReason: "error" });
    await expect((await resolve({}))("hello")).rejects.toThrow("p/m returned no text (error)");
  });

  it("calls a configured provider directly", async () => {
    expect(await (await resolve({ provider: "deepseek" }))("hello")).toBe("direct answer");
    expect(callLlm.mock.calls[0][1]).toMatchObject({
      provider: "openai",
      apiKey: "sk-key",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-v4-flash",
    });
    await (
      await resolve({ provider: "anthropic", model: "claude-x" })
    )("hello");
    expect(callLlm.mock.calls[1][1]).toMatchObject({ provider: "anthropic", model: "claude-x" });
  });

  it("sends another provider's key only to that provider's own endpoint", async () => {
    const cfg = { models: { providers: { groq: { baseUrl: "https://groq.test/v1" } } } } as any;
    await (
      await resolve({ provider: "groq", model: "llama" }, cfg)
    )("hello");
    expect(callLlm.mock.calls[0][1]).toMatchObject({
      baseUrl: "https://groq.test/v1",
      model: "llama",
    });

    // Without a known endpoint there is nowhere safe to send it.
    expect(await (await resolve({ provider: "groq", model: "llama" }))("hello")).toBe(
      "host answer",
    );
    expect(callLlm).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("falls back to the host with a warning when the provider has no key", async () => {
    resolveApiKey.mockResolvedValueOnce(null);
    expect(await (await resolve({ provider: "openai" }))("hello")).toBe("host answer");
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
