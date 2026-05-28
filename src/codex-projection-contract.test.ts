/**
 * Codex thread-projection contract test.
 *
 * Context: docs/v0.6/codex-applicability.md. The Codex harness is unreachable
 * in the current Sylvia/Metka deployment, but if an OpenAI/Codex agent model
 * is ever selected, the autoCapture path consumes the canonical AgentMessage
 * turn that the host hands to `afterTurn(params)` — specifically
 * `extractTurnContent(params.messages, params.prePromptMessageCount)` and
 * `userTurnKey(params.messages)`. v2026.5.18 thread-level projection changes
 * how turns are projected, so this test pins the message *shape* our extract
 * helpers must tolerate.
 *
 * The fixtures below mirror the canonical `AgentMessage` shape that OpenClaw's
 * own Codex projection reads in
 * `extensions/codex/src/app-server/context-engine-projection.ts` (v2026.5.26):
 *   - `content` is a string OR an array of parts;
 *   - text parts are `{ type: "text", text: string }`;
 *   - non-text parts use `reasoning` / `toolCall` / `tool_use` /
 *     `toolResult` / `tool_result` / `image` discriminants;
 *   - assistant messages carry extra metadata (`api`, `provider`, `model`,
 *     `usage`, `stopReason`, `timestamp`) that our helpers must ignore.
 *
 * If OpenClaw's canonical text-part discriminant ever stops being `"text"`,
 * these assertions break — which is the signal to revisit the decision doc.
 */
import { describe, expect, it } from "vitest";
import { extractRoleText, extractTurnContent, userTurnKey } from "./context-engine.ts";

// A Codex/openai-responses-projected turn: array content mixing a reasoning
// block, text blocks, and a tool call/result, plus harness metadata fields.
const codexProjectedTurn: unknown[] = [
  // --- prior history (prePromptMessageCount = 2) ---
  { role: "user", content: "earlier question", timestamp: 1 },
  {
    role: "assistant",
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5-codex",
    usage: { input: 10, output: 5 },
    stopReason: "stop",
    timestamp: 2,
    content: [{ type: "text", text: "earlier answer" }],
  },
  // --- current turn (index >= 2) ---
  {
    role: "user",
    timestamp: 3,
    content: [
      { type: "text", text: "What database does the billing service use?" },
    ],
  },
  {
    role: "assistant",
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5-codex",
    usage: { input: 42, output: 18 },
    stopReason: "stop",
    timestamp: 4,
    content: [
      { type: "reasoning", text: "internal chain-of-thought — must NOT be captured" },
      { type: "toolCall", name: "grep", input: { pattern: "DATABASE_URL" } },
      { type: "text", text: "It uses PostgreSQL, configured via DATABASE_URL." },
    ],
  },
  {
    role: "tool",
    timestamp: 5,
    content: [{ type: "tool_result", toolUseId: "t1", text: "DATABASE_URL=postgres://…" }],
  },
];

const PRE_PROMPT_COUNT = 2;

describe("Codex thread-projection contract: extractTurnContent", () => {
  it("extracts the current turn's user+assistant text from projected AgentMessages", () => {
    const result = extractTurnContent(codexProjectedTurn, PRE_PROMPT_COUNT);
    expect(result).not.toBeNull();
    expect(result).toContain("What database does the billing service use?");
    expect(result).toContain("It uses PostgreSQL, configured via DATABASE_URL.");
  });

  it("ignores reasoning, toolCall, and tool_result parts (no leakage into memory)", () => {
    const result = extractTurnContent(codexProjectedTurn, PRE_PROMPT_COUNT) ?? "";
    expect(result).not.toContain("internal chain-of-thought");
    expect(result).not.toContain("grep");
    expect(result).not.toContain("postgres://");
  });

  it("honours prePromptMessageCount: prior-turn text is excluded", () => {
    const result = extractTurnContent(codexProjectedTurn, PRE_PROMPT_COUNT) ?? "";
    expect(result).not.toContain("earlier question");
    expect(result).not.toContain("earlier answer");
  });

  it("tolerates string content as well as array content", () => {
    const stringTurn: unknown[] = [
      { role: "user", content: "How do I rotate the API key?", timestamp: 1 },
      {
        role: "assistant",
        api: "openai-responses",
        provider: "openai",
        model: "gpt-5-codex",
        content: "Run `acme keys rotate` and update the secret store.",
        timestamp: 2,
      },
    ];
    const result = extractTurnContent(stringTurn, 0);
    expect(result).toContain("How do I rotate the API key?");
    expect(result).toContain("acme keys rotate");
  });
});

describe("Codex thread-projection contract: extractRoleText", () => {
  it("aggregates only text parts for a given role", () => {
    const turn = codexProjectedTurn.slice(PRE_PROMPT_COUNT);
    expect(extractRoleText(turn, "assistant")).toBe(
      "It uses PostgreSQL, configured via DATABASE_URL.",
    );
    expect(extractRoleText(turn, "user")).toBe(
      "What database does the billing service use?",
    );
  });
});

describe("Codex thread-projection contract: userTurnKey", () => {
  it("derives a stable key from the last user message with array content", () => {
    const key1 = userTurnKey(codexProjectedTurn);
    const key2 = userTurnKey(codexProjectedTurn);
    expect(key1).not.toBeNull();
    expect(key1).toBe(key2);
  });

  it("changes when the last user message content changes", () => {
    const altered = codexProjectedTurn.map((m, i) =>
      i === 2 ? { role: "user", timestamp: 3, content: [{ type: "text", text: "different question" }] } : m,
    );
    expect(userTurnKey(altered)).not.toBe(userTurnKey(codexProjectedTurn));
  });
});
