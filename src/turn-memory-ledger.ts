/**
 * Turn Memory Ledger
 *
 * Tracks which memories were involved in a turn: injected by assemble(),
 * returned by tools, or stored. The turn's provenance is written from it.
 */

export class TurnMemoryLedger {
  /** Memories auto-injected via assemble() systemPromptAddition. */
  readonly autoInjected = new Map<string, { score: number }>();
  /** Memories returned by memory_search tool (visible in transcript). */
  readonly searchResults = new Map<string, { score: number; query: string }>();
  /** Memories retrieved by memory_get tool (visible in transcript). */
  readonly explicitlyOpened = new Set<string>();
  /** Memories stored via memory_store this turn (visible in transcript). */
  readonly storedThisTurn = new Set<string>();

  addAutoInjected(id: string, score: number): void {
    this.autoInjected.set(id, { score });
  }

  addSearchResults(results: Array<{ id: string; score: number; query: string }>): void {
    for (const r of results) this.searchResults.set(r.id, { score: r.score, query: r.query });
  }

  addExplicitlyOpened(id: string): void {
    this.explicitlyOpened.add(id);
  }

  addStoredThisTurn(id: string): void {
    this.storedThisTurn.add(id);
  }
}

const MAX_SESSIONS = 200;

/**
 * One ledger per session. The host builds a new context engine for every turn
 * and runs sessions side by side, so the ledger lives outside the engine and is
 * shared with the tools through the session key.
 */
export class TurnLedgers {
  private readonly sessions = new Map<
    string,
    { turnKey: string | null; ledger: TurnMemoryLedger }
  >();

  /** The current turn's ledger. */
  current(sessionKey: string): TurnMemoryLedger {
    return (this.sessions.get(sessionKey) ?? this.start(sessionKey, null)).ledger;
  }

  /** Enter a turn: returns a fresh ledger unless `turnKey` is already current. */
  begin(sessionKey: string, turnKey: string): TurnMemoryLedger {
    const entry = this.sessions.get(sessionKey);
    return (entry?.turnKey === turnKey ? entry : this.start(sessionKey, turnKey)).ledger;
  }

  /** Forget a turn once its provenance has been written. */
  finish(sessionKey: string): void {
    this.sessions.delete(sessionKey);
  }

  private start(sessionKey: string, turnKey: string | null) {
    this.sessions.delete(sessionKey);
    const entry = { turnKey, ledger: new TurnMemoryLedger() };
    this.sessions.set(sessionKey, entry);
    if (this.sessions.size > MAX_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value!);
    }
    return entry;
  }
}
