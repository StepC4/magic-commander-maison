import { describe, it, expect } from "vitest";
import { addRecord, deckStats, matchups, overview, playerStats, sanitizeRecords, type GameRecord } from "../src/shared/stats.ts";

const rec = (decks: string[], winner: number, minutes = 30, turns = 10, teams?: number[]): GameRecord => ({
  at: new Date(2026, 0, 1, 0, decks.length + winner).toISOString(),
  durationMs: minutes * 60000,
  turns,
  format: "commander",
  players: decks.map((deck, i) => ({ name: i ? "Ordi" : "Stéphane", deck, ai: i > 0, won: teams ? teams[i] === teams[winner] : i === winner })),
  ...(teams ? { teams } : {}),
});

describe("statistiques de parties", () => {
  const recs = [rec(["A", "B", "C"], 0, 20, 8), rec(["A", "B", "C"], 1, 40, 12), rec(["A", "B"], 0, 30, 10)];

  it("compte victoires et durée par deck", () => {
    const a = deckStats(recs).find((d) => d.deck === "A")!;
    expect(a).toMatchObject({ games: 3, wins: 2 });
    expect(a.avgMinutes).toBeCloseTo(30);
    expect(a.avgTurns).toBeCloseTo(10);
  });

  it("face à face entre decks", () => {
    const ab = matchups(recs).find((m) => m.deck === "A" && m.versus === "B")!;
    expect(ab).toMatchObject({ games: 3, wins: 2 });
    expect(matchups(recs).find((m) => m.deck === "B" && m.versus === "C")).toMatchObject({ games: 2, wins: 1 });
  });

  it("les coéquipiers ne sont pas des adversaires", () => {
    const team = rec(["A", "B", "C", "D"], 0, 30, 10, [0, 0, 1, 1]);
    const m = matchups([team]);
    expect(m.find((x) => x.deck === "A" && x.versus === "B")).toBeUndefined();
    expect(m.find((x) => x.deck === "A" && x.versus === "C")).toMatchObject({ games: 1, wins: 1 });
    expect(m.find((x) => x.deck === "C" && x.versus === "A")).toMatchObject({ games: 1, wins: 0 });
  });

  it("résumé et joueurs", () => {
    expect(overview(recs)).toMatchObject({ games: 3, longestMinutes: 40 });
    expect(overview([]).games).toBe(0);
    expect(playerStats(recs).find((p) => p.name === "Stéphane")).toMatchObject({ games: 3, wins: 2 });
    expect(playerStats(recs).some((p) => p.name === "Ordi")).toBe(false);
  });

  it("filtre les données abîmées et borne l'historique", () => {
    expect(sanitizeRecords([recs[0], { at: 1 }, null, "x"])).toHaveLength(1);
    expect(sanitizeRecords("pas une liste")).toEqual([]);
    expect(addRecord(Array(5000).fill(recs[0]), recs[1])).toHaveLength(5000);
  });
});

import { buildRecord } from "../src/shared/stats.ts";
import type { GameState } from "../src/engine/types.ts";

describe("buildRecord", () => {
  const st = (winner: number, teams?: number[][]) =>
    ({ format: "commander", turn: 9, winner, ai: [1], teams, players: [{ id: 0, name: "S" }, { id: 1, name: "Ordi" }, { id: 2, name: "X" }, { id: 3, name: "Y" }] }) as unknown as GameState;
  it("gagnant et durée", () => {
    const r = buildRecord(st(0), ["A", "B", "C", "D"], 1000, 61000);
    expect(r.durationMs).toBe(60000);
    expect(r.players.map((p) => p.won)).toEqual([true, false, false, false]);
    expect(r.players[1].ai).toBe(true);
  });
  it("équipe gagnante et partie nulle", () => {
    const r = buildRecord(st(0, [[0, 2], [1, 3]]), ["A", "B", "C", "D"], 0, 1);
    expect(r.players.map((p) => p.won)).toEqual([true, false, true, false]);
    expect(r.teams).toEqual([0, 1, 0, 1]);
    expect(buildRecord(st(-1), ["A", "B", "C", "D"], 0, 1).draw).toBe(true);
  });
});
