import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { power } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, cards, harness, missingCards, named, settle } from "./setup/deck-harness.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";

const extra = readFileSync(new URL("../data/extra-cards.txt", import.meta.url), "utf8");
const NAMES = parseDeckList(extra.split(/sideboard de la liste Ashling de Stéphane\.\r?\n/)[1]).main.map((c) => c.name);
// Le harnais ajoute aux terrains les cartes du sideboard testées.
const { ready, take } = harness("ashling-the-limitless.txt", "Ashling, the Limitless", ["Mountain", "Forest", "Aethersnipe", "Lord of Extinction", "Jegantha, the Wellspring", "Fling", "Ingot Chewer"]);

const mana = (s: GameState, c: Partial<Record<"R" | "U" | "C", number>>) => {
  for (const [k, n] of Object.entries(c)) s.players[0].manaPool[k as "R"] += n!;
};

describe("sideboard Ashling", () => {
  it("toutes les cartes du sideboard sont gérées", () => {
    expect(NAMES.length).toBeGreaterThan(30);
    expect(missingCards(NAMES)).toEqual([]);
  });
  it("Lord of Extinction compte tous les cimetières", () => {
    const s = ready();
    const l = take(s, 0, "Lord of Extinction", "battlefield");
    take(s, 0, "Fling", "graveyard");
    expect(power(cards, s, s.cards[l])).toBe(s.players.reduce((n, p) => n + p.graveyard.length, 0));
  });
  it("Fling : la force de la créature sacrifiée en blessures", () => {
    let s = ready();
    const l = take(s, 0, "Aethersnipe", "battlefield");
    const f = take(s, 0, "Fling", "hand");
    mana(s, { R: 2 });
    const before = s.players[1].life;
    s = settle(act(s, { type: "cast", player: 0, iid: f, targets: [{ kind: "player", player: 1 }], costChoices: [l] } as Action));
    expect(before - s.players[1].life).toBe(4);
  });
  it("Jegantha : son mana ne paie pas le générique", () => {
    let s = ready();
    const j = take(s, 0, "Jegantha, the Wellspring", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: j, ability: ab(s, j, "{T}"), targets: [] } as Action);
    const chewer = take(s, 0, "Ingot Chewer", "hand"); // {4}{R}
    expect(() => act(s, { type: "cast", player: 0, iid: chewer, targets: [] } as Action)).toThrow();
    mana(s, { C: 4 });
    s = act(s, { type: "cast", player: 0, iid: chewer, targets: [] } as Action);
    expect(s.cards[chewer].zone).toBe("stack");
  });
  it("Ingot Chewer évoqué est sacrifié", () => {
    let s = ready();
    const chewer = take(s, 0, "Ingot Chewer", "hand");
    mana(s, { R: 1 });
    s = settle(act(s, { type: "cast", player: 0, iid: chewer, targets: [], mode: "evoke" } as Action));
    expect(named(s, 0, "Ingot Chewer").length).toBe(0);
    expect(s.cards[chewer].zone).toBe("graveyard");
  });
});
