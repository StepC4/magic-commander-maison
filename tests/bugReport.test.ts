import { describe, it, expect } from "vitest";
import { buildBugReport, bugReportFileName } from "../src/renderer/game/bugReport.ts";
import type { GameState } from "../src/engine/types.ts";

describe("rapport de bug", () => {
  it("contient la table, le journal et la note", () => {
    const s = { turn: 3, step: "main1", activePlayer: 0, priority: 0, winner: null, pending: null, players: [{ name: "A", life: 40 }], log: [{ turn: 1, text: "x" }] } as unknown as GameState;
    const r = buildBugReport(s, { version: "1.0", note: "oups", previous: [s, s, s, s, s] });
    expect(r.log).toHaveLength(1);
    expect(r.state).toBe(s);
    expect(r.note).toBe("oups");
    expect(r.previousStates).toHaveLength(3);
    expect(r.summary.players[0].life).toBe(40);
    expect(bugReportFileName(new Date("2026-12-22T18:30:05Z"))).toBe("bug-magic-2026-12-22T18-30-05.json");
  });
});
