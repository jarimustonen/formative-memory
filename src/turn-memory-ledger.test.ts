import { describe, expect, it } from "vitest";
import { TurnLedgers } from "./turn-memory-ledger.ts";

describe("TurnLedgers", () => {
  it("keeps one ledger through a turn and starts a new one for the next", () => {
    const ledgers = new TurnLedgers();
    const first = ledgers.begin("s", "turn 1");
    first.addAutoInjected("a", 0.9);
    ledgers.current("s").addStoredThisTurn("b");
    expect(ledgers.begin("s", "turn 1")).toBe(first);
    expect([...first.storedThisTurn]).toEqual(["b"]);
    expect(ledgers.begin("s", "turn 2").autoInjected.size).toBe(0);
  });

  it("separates sessions and forgets finished turns", () => {
    const ledgers = new TurnLedgers();
    ledgers.current("s1").addExplicitlyOpened("a");
    expect(ledgers.current("s2").explicitlyOpened.size).toBe(0);
    ledgers.finish("s1");
    expect(ledgers.current("s1").explicitlyOpened.size).toBe(0);
  });

  it("does not grow without limit", () => {
    const ledgers = new TurnLedgers();
    ledgers.current("old").addExplicitlyOpened("a");
    for (let i = 0; i < 200; i++) ledgers.current(`s${i}`);
    expect(ledgers.current("old").explicitlyOpened.size).toBe(0);
  });
});
