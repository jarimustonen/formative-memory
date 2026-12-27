/**
 * Real-host test: installs the packed plugin into a disposable OpenClaw home,
 * starts the gateway and talks to the agent. The only fake part is the model
 * provider (stub-server.mjs).
 *
 *   node tests/host/run.mjs [openclaw-version]
 *
 * Without a version it uses the OpenClaw in node_modules. Set KEEP=1 to keep the
 * temporary directory for inspection.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { createDatabase055 } from "./database-0.5.5.mjs";
import { startStub } from "./stub-server.mjs";

const run = promisify(execFile);
const repo = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "formative-host-"));
const home = join(root, "home");
const stateDir = join(home, ".openclaw");
const memoryDir = join(stateDir, "memory/associative");
const configPath = join(stateDir, "openclaw.json");
const TOKEN = "host-test";

const env = {
  PATH: process.env.PATH,
  TMPDIR: root,
  HOME: home,
  OPENCLAW_STATE_DIR: stateDir,
  NO_COLOR: "1",
};

let gateway;
let log = "";
let stub;

function step(name) {
  console.log(`• ${name}`);
}

async function until(what, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function installHost(version) {
  if (!version) return join(repo, "node_modules/openclaw/openclaw.mjs");
  const dir = join(root, "host");
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), "{}");
  await run("npm", ["install", `openclaw@${version}`, "--no-audit", "--no-fund"], { cwd: dir });
  return join(dir, "node_modules/openclaw/openclaw.mjs");
}

async function main() {
  const bin = await installHost(process.argv[2]);
  const openclaw = async (...args) =>
    (await run(process.execPath, [bin, ...args], { env, maxBuffer: 64 << 20 })).stdout;
  const say = (message, session = "main") =>
    openclaw("agent", "--session-key", `agent:main:${session}`, "--message", message);
  const query = (sql, ...args) => {
    const db = new DatabaseSync(join(memoryDir, "associations.db"), { readOnly: true });
    try {
      return db.prepare(sql).all(...args);
    } finally {
      db.close();
    }
  };
  const memory = (content) =>
    query(
      `SELECT m.*, length(e.embedding) / 4 AS dimensions FROM memories m
       LEFT JOIN memory_embeddings e ON e.id = m.id WHERE m.content = ?`,
      content,
    )[0];
  const editConfig = (edit) => {
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    edit(config);
    writeFileSync(configPath, JSON.stringify(config, null, 2));
  };

  console.log((await openclaw("--version")).trim());
  stub = await startStub();
  mkdirSync(memoryDir, { recursive: true });
  mkdirSync(join(home, "workspace"));

  // -- Install and upgrade --

  const old = createDatabase055(join(memoryDir, "associations.db"));
  await run("pnpm", ["pack", "--pack-destination", root], { cwd: repo });
  const tarball = join(
    root,
    readdirSync(root).find((name) => name.endsWith(".tgz")),
  );
  const port = await freePort();
  const model = { id: "main", name: "main", contextWindow: 128_000, maxTokens: 4096 };
  writeFileSync(
    configPath,
    JSON.stringify({
      gateway: { mode: "local", port, auth: { mode: "token", token: TOKEN } },
      agents: { defaults: { workspace: join(home, "workspace"), model: { primary: "stub/main" } } },
      models: {
        providers: {
          stub: {
            baseUrl: stub.baseUrl,
            apiKey: "stub",
            api: "openai-completions",
            models: [model],
          },
          openai: { baseUrl: stub.baseUrl, models: [] },
        },
      },
      // A chat order that only knows the subscription, as on a real host.
      auth: { order: { openai: ["openai:subscription"] } },
    }),
  );
  const agentDir = join(stateDir, "agents/main/agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "auth-profiles.json"),
    JSON.stringify({
      version: 1,
      profiles: {
        "openai:subscription": {
          type: "oauth",
          provider: "openai",
          access: "oauth-token",
          refresh: "none",
          expires: Date.now() + 86_400_000,
        },
        "openai:default": { type: "api_key", provider: "openai", key: "sk-api-key" },
      },
    }),
  );

  step("installs the packed plugin and takes both slots");
  // Moves the credentials above into the host's own store.
  await openclaw("doctor", "--fix", "--non-interactive").catch(() => {});
  await openclaw("plugins", "install", tarball, "--force", "--accept-capabilities");
  editConfig((config) => {
    assert.equal(config.plugins.slots.memory, "formative-memory");
    assert.equal(config.plugins.slots.contextEngine, "formative-memory");
    // The setup from the README.
    config.plugins.entries["memory-core"] = { enabled: false };
    // With several agents the host names no default, only a system agent.
    config.agents.ownership = "explicit";
    config.agents.defaults.systemAgent = { agentId: "main" };
    config.agents.entries = {
      helper: { workspace: join(home, "helper") },
      main: { workspace: join(home, "workspace") },
    };
    config.plugins.entries["formative-memory"] = {
      enabled: true,
      hooks: { allowConversationAccess: true },
      config: { verbose: true, consolidation: { notification: "errors" } },
    };
  });

  step("starts on a 0.5.5 database without losing anything");
  gateway = spawn(process.execPath, [bin, "gateway", "run"], { env });
  for (const stream of [gateway.stdout, gateway.stderr]) stream.on("data", (d) => (log += d));
  await until("the gateway", () => /startup service|http server listening/.test(log), 120_000);
  await until("missing vectors to be filled in", () => memory(old.withoutVector)?.dimensions);
  for (const before of old.memories) {
    const { dimensions, ...after } = memory(before.content);
    assert.deepEqual({ ...after }, before);
    assert.equal(dimensions, old.dimensions);
  }
  assert.deepEqual(
    query("SELECT memory_a, memory_b, weight FROM associations").map((row) => ({ ...row })),
    old.associations,
  );
  const embedded = stub.state.embeddings.flatMap((call) => call.inputs);
  assert.deepEqual(
    embedded.filter((text) => old.memories.some((m) => m.content === text)),
    [old.withoutVector],
    "only the memory without a vector is embedded",
  );
  assert.ok(
    stub.state.embeddings.every((call) => call.auth === "Bearer sk-api-key"),
    `uses the API key, not the subscription: ${stub.state.embeddings[0].auth}`,
  );

  // -- Conversation --

  step("leaves a helper agent that runs first without memory");
  await openclaw("agent", "--agent", "helper", "--message", "Where is the sailing boat?");
  assert.ok(stub.state.chats.length > 0);
  assert.ok(
    !stub.state.chats.some((chat) => JSON.stringify(chat.messages).includes("<memory_context>")),
  );
  assert.equal(query("SELECT * FROM committed_turns").length, 0);

  step("recalls into the prompt");
  await say("Where does the sailing boat spend the winter?");
  const prompt = JSON.stringify(stub.state.chats.at(-1)?.messages);
  const recallCall = stub.state.chats.find((chat) =>
    JSON.stringify(chat.messages).includes("<memory_context>"),
  );
  assert.ok(recallCall, `no memories in the prompt: ${prompt.slice(-600)}`);
  assert.match(JSON.stringify(recallCall.messages), /winter storage in Kotka/);
  assert.doesNotMatch(log, /degraded to "legacy"/);

  step("stores and searches through the tools");
  await say("STORE: The spare key is under the blue flowerpot");
  assert.ok(memory("The spare key is under the blue flowerpot").dimensions);
  const found = await say("SEARCH: spare key flowerpot");
  assert.match(found, /under the blue flowerpot/);
  assert.match(found, /hybrid/);

  step("captures facts from a finished turn");
  await say("CAPTURE: The cat is called Miso");
  await until("auto-capture", () => memory("The cat is called Miso")?.dimensions);
  assert.equal(memory("The cat is called Miso").source, "auto_capture");
  const turns = query("SELECT * FROM committed_turns");
  assert.equal(turns.length, 4);
  const exposures = query("SELECT DISTINCT mode FROM turn_memory_exposure").map((row) => row.mode);
  assert.deepEqual(exposures.sort(), ["auto_injected", "tool_search_returned", "tool_store"]);

  // -- Embedding outage --

  step("keeps memories and says so when embeddings fail");
  stub.state.failEmbeddings = true;
  const stored = await say("STORE: The dentist moved to Harbour Street");
  assert.match(stored, /pending/);
  assert.equal(memory("The dentist moved to Harbour Street").dimensions, null);
  assert.match(await say("SEARCH: dentist Harbour Street"), /bm25-only[^]*moved to Harbour Street/);
  assert.ok(
    stub.state.chats.some((chat) => JSON.stringify(chat.messages).includes("keyword-only mode")),
  );

  // -- Consolidation --

  const consolidate = async () => {
    const { jobs } = JSON.parse(await openclaw("cron", "list", "--all", "--json"));
    const job = jobs.find((j) => j.name === "Associative Memory Consolidation");
    assert.ok(job, "the nightly job is registered");
    const at = () => query("SELECT value FROM state WHERE key = 'last_consolidation_at'")[0]?.value;
    const before = at();
    await openclaw("cron", "run", job.id);
    await until("consolidation", () => at() !== before);
  };

  step("consolidates on schedule, during the outage");
  await consolidate();
  assert.equal(memory("The dentist moved to Harbour Street").dimensions, null);
  for (const { content } of old.memories) assert.ok(memory(content), `lost: ${content}`);

  step("fills in the vector and merges duplicates after the outage");
  stub.state.failEmbeddings = false;
  await say("STORE: User prefers tabs over spaces");
  await say("STORE: User prefers tabs not spaces");
  await consolidate();
  await until("the vector", () => memory("The dentist moved to Harbour Street").dimensions);
  await until("the merge", () => memory("Merged: tabs, never spaces")?.dimensions);
  assert.ok(
    !stub.state.chats.some((chat) =>
      JSON.stringify(chat.messages.at(-1)).includes("__associative_memory"),
    ),
    "the scheduled trigger never reaches the model",
  );

  step("answers /memory-status");
  const rpc = (method, params) =>
    openclaw("gateway", "call", method, "--json", "--params", JSON.stringify(params));
  await rpc("chat.send", {
    sessionKey: "agent:main:main",
    message: "/memory-status",
    idempotencyKey: "status",
  });
  const status = await until("the status reply", async () => {
    const history = await rpc("chat.history", { sessionKey: "agent:main:main", limit: 3 });
    return history.includes("Waiting for a vector") && history;
  });
  assert.match(status, /Search: semantic and keyword, openai\/text-embedding-3-small/);
  assert.match(status, /Waiting for a vector: 0/);

  step("reports no errors");
  const problems = log
    .split("\n")
    .filter((line) => /\[formative-memory\] \[(warn|error)\]|context engine/i.test(line))
    .filter((line) => !/credit_balance_exhausted|→ OPEN/.test(line));
  assert.deepEqual(problems, []);
}

let failed = false;
try {
  await main();
  console.log("OK");
} catch (err) {
  failed = true;
  console.error(err);
  const lines = log.split("\n").filter((line) => !line.includes("startup phase"));
  for (const chat of stub?.state.chats.slice(-3) ?? []) {
    const tail = chat.messages.slice(-3).map((m) => JSON.stringify(m).slice(-1500));
    console.error(
      `--- model request (tools: ${(chat.tools ?? []).map((t) => t.function.name).join(", ")})\n${tail.join("\n")}`,
    );
  }
  console.error(`--- gateway log (last 80 lines)\n${lines.slice(-80).join("\n")}`);
} finally {
  if (gateway && gateway.exitCode === null) {
    const exited = new Promise((done) => gateway.once("exit", done));
    gateway.kill();
    await Promise.race([exited, new Promise((done) => setTimeout(done, 15_000))]);
    gateway.kill("SIGKILL");
  }
  await stub?.close();
  if (process.env.KEEP) console.log(`Kept ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
