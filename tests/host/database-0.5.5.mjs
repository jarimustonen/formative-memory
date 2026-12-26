/** A small memory database exactly as formative-memory 0.5.5 leaves it. */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { embed } from "./stub-server.mjs";

// Schema version 5, copied from the 0.5.5 release.
const SCHEMA = `
CREATE TABLE memories (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
  temporal_state TEXT NOT NULL DEFAULT 'past', temporal_anchor TEXT, created_at TEXT NOT NULL,
  strength REAL NOT NULL DEFAULT 1.0, source TEXT NOT NULL, consolidated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE associations (
  memory_a TEXT NOT NULL, memory_b TEXT NOT NULL, weight REAL NOT NULL DEFAULT 0.0,
  created_at TEXT NOT NULL, last_updated_at TEXT,
  PRIMARY KEY (memory_a, memory_b), CHECK (memory_a < memory_b)
);
CREATE TABLE memory_embeddings (id TEXT PRIMARY KEY, embedding BLOB NOT NULL);
CREATE VIRTUAL TABLE memory_fts USING fts5(
  id UNINDEXED, content, type, tokenize='unicode61 remove_diacritics 2', prefix='2,3,4'
);
CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE turn_memory_exposure (
  session_id TEXT NOT NULL, turn_id TEXT NOT NULL, memory_id TEXT NOT NULL, mode TEXT NOT NULL,
  score REAL, retrieval_mode TEXT, message_index INTEGER, created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, turn_id, memory_id, mode)
);
CREATE TABLE message_memory_attribution (
  message_id TEXT NOT NULL, memory_id TEXT NOT NULL, evidence TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= -1.0 AND confidence <= 1.0),
  turn_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT,
  reinforcement_applied INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (message_id, memory_id)
);
CREATE TABLE memory_aliases (
  old_id TEXT PRIMARY KEY, new_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
);
`;

const DAY = 86_400_000;

export function createDatabase055(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  const memory = (content, type, strength, ageDays, consolidated) => ({
    id: createHash("sha256").update(content).digest("hex"),
    type,
    content,
    temporal_state: "none",
    temporal_anchor: null,
    created_at: new Date(Date.now() - ageDays * DAY).toISOString(),
    strength,
    source: consolidated ? "consolidation" : "agent_tool",
    consolidated: consolidated ? 1 : 0,
  });
  const memories = [
    memory("The sailing boat is in winter storage in Kotka", "fact", 0.82, 90, true),
    memory("Mother's birthday is on the ninth of March", "event", 0.6, 80, false),
    memory("The summer cottage has no running water", "fact", 0.35, 70, false),
  ];
  const withoutVector = memories[2].content;
  for (const m of memories) {
    db.prepare("INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(...Object.values(m));
    db.prepare("INSERT INTO memory_fts VALUES (?, ?, ?)").run(m.id, m.content, m.type);
    if (m.content !== withoutVector) {
      const vector = Buffer.from(new Float32Array(embed(m.content)).buffer);
      db.prepare("INSERT INTO memory_embeddings VALUES (?, ?)").run(m.id, vector);
    }
  }
  const [memory_a, memory_b] = [memories[0].id, memories[2].id].toSorted();
  const associations = [{ memory_a, memory_b, weight: 0.45 }];
  db.prepare("INSERT INTO associations VALUES (?, ?, 0.45, ?, NULL)").run(
    memory_a,
    memory_b,
    memories[0].created_at,
  );
  const state = {
    schema_version: "5",
    embedding_provider_id: "openai",
    embedding_model: "text-embedding-3-small",
    migration_completed_at: memories[0].created_at,
    workspace_cleanup_completed_at: memories[0].created_at,
    // Consolidation stopped running two months ago.
    last_consolidation_at: new Date(Date.now() - 60 * DAY).toISOString(),
  };
  for (const [key, value] of Object.entries(state)) {
    db.prepare("INSERT INTO state VALUES (?, ?)").run(key, value);
  }
  db.close();
  return { memories, associations, withoutVector, dimensions: embed("x").length };
}
