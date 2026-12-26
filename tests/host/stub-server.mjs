/**
 * Stub model provider for the real-host test: an OpenAI-compatible server for
 * chat completions and embeddings. No keys, no network.
 *
 * Chat behaviour is driven by what the user said last:
 *   "STORE: <text>"  → calls memory_store, then answers "stored"
 *   "SEARCH: <text>" → calls memory_search, then echoes the tool result
 * Prompts from the plugin itself (fact extraction, merge) get canned answers.
 */
import { createServer } from "node:http";

const DIM = 64;

/** Token-hash vector: texts sharing words are close, which is all we need. */
export function embed(text) {
  const v = Array.from({ length: DIM }, () => 0);
  for (const token of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 0;
    for (const ch of token) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % DIM] += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");

function answer(messages) {
  // The host may add context messages after what the user said.
  const isCommand = (m) => m.role === "user" && /(STORE|SEARCH): /.test(textOf(m.content));
  const last = messages.findLast((m) => m.role === "user" || m.role === "tool");
  const text = textOf(last?.content);
  if (text.includes("You are a memory extraction system")) {
    const said = /User: CAPTURE: ([^\n]+)/.exec(text)?.[1];
    return {
      text: said
        ? JSON.stringify([
            { reasoning: "test", durable_beyond_current_task: true, type: "fact", content: said },
          ])
        : "[]",
    };
  }
  if (text.startsWith("Merge these two memory notes"))
    return { text: "Merged: tabs, never spaces" };

  const from = messages.findLastIndex(isCommand);
  const lastAnswer = messages.findLastIndex((m) => m.role === "assistant" && !m.tool_calls);
  if (from > lastAnswer) {
    const result = messages.slice(from).findLast((m) => m.role === "tool");
    if (result) return { text: `TOOL RESULT: ${textOf(result.content)}` };
    const [, command, argument] = /(STORE|SEARCH): ([^\n]+)/.exec(textOf(messages[from].content));
    return command === "STORE"
      ? { tool: "memory_store", args: { content: argument, type: "fact" } }
      : { tool: "memory_search", args: { query: argument } };
  }
  return { text: "Understood, noted for the conversation." };
}

export async function startStub() {
  const state = { chats: [], embeddings: [], failEmbeddings: false };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url.endsWith("/embeddings")) {
      const inputs = [body.input].flat();
      state.embeddings.push({
        inputs,
        auth: req.headers.authorization,
        failed: state.failEmbeddings,
      });
      if (state.failEmbeddings) {
        return json(429, { error: { code: "credit_balance_exhausted", message: "no credit" } });
      }
      return json(200, {
        data: inputs.map((input, index) => ({ index, embedding: embed(input) })),
        model: body.model,
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    }
    if (!req.url.endsWith("/chat/completions")) return json(200, { data: [] });

    state.chats.push(body);
    const reply = answer(body.messages);
    // Older hosts keep plugin tools behind Tool Search instead of listing them.
    if (reply.tool && !body.tools?.some((tool) => tool.function.name === reply.tool)) {
      reply.args = { id: reply.tool, args: reply.args };
      reply.tool = "tool_call";
    }
    const id = `stub-${state.chats.length}`;
    const message = reply.tool
      ? {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              index: 0,
              id: `call_${state.chats.length}`,
              type: "function",
              function: { name: reply.tool, arguments: JSON.stringify(reply.args) },
            },
          ],
        }
      : { role: "assistant", content: reply.text };
    const finish = reply.tool ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    if (!body.stream) {
      return json(200, {
        id,
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message, finish_reason: finish }],
        usage,
      });
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (choices, extra = {}) =>
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: body.model, choices, ...extra })}\n\n`,
      );
    send([{ index: 0, delta: message, finish_reason: null }]);
    send([{ index: 0, delta: {}, finish_reason: finish }]);
    send([], { usage });
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    state,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
