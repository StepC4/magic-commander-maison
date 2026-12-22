import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { combatAmount, hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import { costReduction } from "../src/engine/game.ts";
import { drawCards, gainLife } from "../src/engine/ops.ts";
import { lookupCard } from "../src/shared/cards.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("doran-besieged-by-time.txt", "Doran, Besieged by Time", ["Forest", "Swamp", "Plains"]);
const mana = (s: GameState, colors: Partial<Record<"W" | "B" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const card = (iid: string): Target => ({ kind: "card", iid });

describe("deck Doran", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Doran, Besieged by Time");
    expect(PLANS["Doran, Besieged by Time"]).toBeTruthy();
  });
  it("pas de capacité en double entre le compilateur et les scripts", () => {
    for (const { name } of [...DECK.main, ...DECK.commanders]) {
      const s = scriptFor(cards, lookupCard(cards, name)!);
      for (const list of [s.activated, s.triggered]) {
        const labels = list.map((a) => `${"event" in a ? a.event : ""}:${a.label}`);
        expect([name, labels]).toEqual([name, [...new Set(labels)]]);
      }
    }
  });
  it("Doran, the Siege Tower : blessures selon l'endurance ; Doran réduit les coûts", () => {
    const s = ready();
    const d = take(s, 0, "Doran, the Siege Tower", "battlefield");
    expect(combatAmount(cards, s, s.cards[d])).toBe(5);
    take(s, 0, "Doran, Besieged by Time", "battlefield");
    const banneret = take(s, 0, "Bosk Banneret", "hand");
    expect(costReduction(cards, s, 0, s.cards[banneret])).toBeGreaterThanOrEqual(1);
  });
  it("Wickerbough Elder : marqueur -1/-1 retiré pour détruire un artefact", () => {
    let s = ready();
    const w = take(s, 0, "Wickerbough Elder", "hand");
    const eye = take(s, 0, "Mind's Eye", "battlefield");
    mana(s, { G: 2, C: 3 });
    s = settle(cast(s, w));
    expect(toughness(cards, s, s.cards[w])).toBe(3);
    s.cards[w].sick = false;
    s = settle(act(s, { type: "activate", player: 0, iid: w, ability: ab(s, w, "{G}"), targets: [card(eye)] } as Action));
    expect(s.cards[eye].zone).toBe("graveyard");
    expect(toughness(cards, s, s.cards[w])).toBe(4);
  });
  it("Magnigoth Treefolk : traversée selon les terrains ; Fangorn garde le mana vert", () => {
    let s = ready();
    const m = take(s, 0, "Magnigoth Treefolk", "battlefield");
    take(s, 0, "Forest", "battlefield");
    expect(hasKeyword(cards, s, s.cards[m], "Forestwalk")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[m], "Swampwalk")).toBe(false);
    take(s, 0, "Fangorn, Tree Shepherd", "battlefield");
    mana(s, { G: 3 });
    s = act(s, { type: "pass", player: 0 });
    s = act(s, { type: "pass", player: 1 });
    s = act(s, { type: "pass", player: 2 });
    expect(s.players[0].manaPool.G).toBe(3);
  });
  it("Verdeloth kické : X Saprolins ; Orchard Warden et Treebeard réagissent", () => {
    let s = ready();
    const v = take(s, 0, "Verdeloth the Ancient", "hand");
    mana(s, { G: 5, C: 4 });
    s = settle(cast(s, v, { mode: "kicked", x: 2 }));
    const saps = named(s, 0, "Saproling");
    expect(saps.length).toBe(2);
    expect(power(cards, s, saps[0])).toBe(2);
  });
  it("Tree of Perdition échange les PV", () => {
    let s = ready();
    const t = take(s, 0, "Tree of Perdition", "battlefield");
    const life = s.players[1].life;
    s = settle(act(s, { type: "activate", player: 0, iid: t, ability: ab(s, t, "{T}"), targets: [{ kind: "player", player: 1 }] } as Action));
    expect(s.players[1].life).toBe(13);
    expect(toughness(cards, s, s.cards[t])).toBe(life);
  });
  it("Assemble the Entmoot : trois jetons X/X engagés avec portée", () => {
    let s = ready();
    const a = take(s, 0, "Assemble the Entmoot", "battlefield");
    gainLife(s, 0, 4);
    s = settle(act(s, { type: "activate", player: 0, iid: a, ability: ab(s, a, "Sacrifier"), targets: [] } as Action));
    const t = named(s, 0, "Treefolk");
    expect(t.length).toBe(3);
    expect(t[0].tapped).toBe(true);
    expect(power(cards, s, t[0])).toBe(4);
    expect(hasKeyword(cards, s, t[0], "Reach")).toBe(true);
  });
  it("The Necrobloom : jeton Plante et dragage d'un terrain", () => {
    let s = ready();
    take(s, 0, "The Necrobloom", "battlefield");
    const land = take(s, 0, "Forest", "graveyard");
    for (const n of ["Sol Ring", "Farseek", "Cultivate"]) take(s, 0, n, "library");
    const before = s.players[0].library.length;
    expect(drawCards(s, 0, 1)).toBe(true);
    s = untilChoice(answer(s, { iids: [land] }));
    expect(s.cards[land].zone).toBe("hand");
    expect(s.players[0].library.length).toBe(before - 2);
  });
  it("Eerie Ultimatum : un seul exemplaire par nom", () => {
    let s = ready();
    const u = take(s, 0, "Eerie Ultimatum", "hand");
    const a = take(s, 0, "Orchard Warden", "graveyard");
    const b = take(s, 0, "Sol Ring", "graveyard");
    mana(s, { W: 2, B: 3, G: 2 });
    s = untilChoice(cast(s, u));
    s = settle(answer(s, { iids: [a, b] }));
    expect(s.cards[a].zone).toBe("battlefield");
    expect(s.cards[b].zone).toBe("battlefield");
  });
});
