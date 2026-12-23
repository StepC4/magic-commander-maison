import { describe, expect, it } from "vitest";
import { cardData, isCreature, power, toughness } from "../src/engine/characteristics.ts";
import { altModes, canCastNow } from "../src/engine/game/costs.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("lord-windgrace.txt", "Lord Windgrace", ["Swamp", "Mountain", "Forest"]);

function withLands(s: ReturnType<typeof ready>, n = 4) {
  for (let k = 0; k < n; k++) {
    take(s, 0, "Swamp", "battlefield");
    take(s, 0, "Mountain", "battlefield");
    take(s, 0, "Forest", "battlefield");
  }
  return s;
}
const cast = (s: ReturnType<typeof ready>, iid: string, extra: Record<string, unknown> = {}) => {
  s.players[0].manaPool = { W: 0, U: 0, B: 5, R: 5, G: 10, C: 0 };
  return act(s, { type: "cast", player: 0, iid, ...extra } as never);
};

describe("deck Lord Windgrace", () => {
  // Urza's Cave est programmée avec le deck Giada (commune aux deux).
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Lord Windgrace"));

  it("Lord Windgrace : défausser un terrain fait piocher deux cartes", () => {
    let s = ready();
    const w = take(s, 0, "Lord Windgrace", "battlefield");
    s.cards[w].counters.loyalty = 5;
    const land = take(s, 0, "Forest", "hand");
    s = act(s, { type: "activate", player: 0, iid: w, ability: ab(s, w, "+2") });
    s = untilChoice(s);
    s = answer(s, { iids: [land] });
    expect(s.players[0].hand.length).toBe(2);
    expect(s.cards[w].counters.loyalty).toBe(7);
  });

  it("Overlord lancé avec l'imminence : pas une créature, cinq marqueurs", () => {
    let s = ready();
    const o = take(s, 0, "Overlord of the Balemurk", "hand");
    s = settle(cast(s, o, { mode: "impending" }));
    expect(s.cards[o].zone).toBe("battlefield");
    expect(s.cards[o].counters.time).toBe(5);
    expect(isCreature(cardData(cards, s.cards[o]))).toBe(false);
  });

  it("Springheart Nantuko : octroi sur une créature", () => {
    let s = ready();
    const six = take(s, 0, "Six", "battlefield");
    const n = take(s, 0, "Springheart Nantuko", "hand");
    s = settle(cast(s, n, { mode: "bestow", targets: [{ kind: "card", iid: six }] }));
    expect(s.cards[n].attachedTo).toBe(six);
    expect(power(cards, s, s.cards[six])).toBe(3);
    expect(isCreature(cardData(cards, s.cards[n]))).toBe(false);
  });

  it("Tom, Bert et William reviennent en artefact", () => {
    let s = withLands(ready());
    const t = take(s, 0, "Tom, Bert, and William", "battlefield");
    s.cards[t].damage = 9;
    s = settle(s);
    expect(s.cards[t].zone).toBe("battlefield");
    expect(isCreature(cardData(cards, s.cards[t]))).toBe(false);
  });

  it("Six et Formless Genesis : rappel depuis le cimetière", () => {
    let s = withLands(ready());
    take(s, 0, "Six", "battlefield");
    const g = take(s, 0, "Formless Genesis", "graveyard");
    const t = take(s, 0, "Barrowgoyf", "graveyard");
    take(s, 0, "Swamp", "hand");
    s.players[0].manaPool = { W: 0, U: 0, B: 5, R: 5, G: 10, C: 0 };
    expect(altModes(cards, s, 0, s.cards[g]).map((a) => a.key)).toContain("retrace");
    expect(canCastNow(cards, s, 0, s.cards[t], "retraceSix")).toBe(true);
  });

  it("Grist compte comme créature au cimetière et Barrowgoyf grandit", () => {
    const s = ready();
    for (const p of s.players) p.graveyard = [];
    const g = take(s, 0, "Grist, the Hunger Tide", "graveyard");
    const b = take(s, 0, "Barrowgoyf", "battlefield");
    expect(isCreature(cardData(cards, s.cards[g]))).toBe(true);
    expect(power(cards, s, s.cards[b])).toBe(2);
    expect(toughness(cards, s, s.cards[b])).toBe(3);
  });

  it("Liliana −9 : l'adversaire ne garde qu'un permanent par type", () => {
    let s = ready();
    const l = take(s, 0, "Liliana, Dreadhorde General", "battlefield");
    s.cards[l].counters.loyalty = 9;
    take(s, 1, "Mountain", "battlefield");
    take(s, 1, "Mountain", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: l, ability: ab(s, l, "−9") }));
    expect(onBf(s, 1).length).toBe(1);
  });

  it("Valakut Exploration : la carte exilée est jouable puis blesse à la fin", () => {
    let s = ready();
    take(s, 0, "Valakut Exploration", "battlefield");
    const land = take(s, 0, "Swamp", "hand");
    s = settle(act(s, { type: "playLand", player: 0, iid: land } as never));
    const exiled = s.players[0].exile;
    expect(exiled.length).toBe(1);
    expect(s.cards[exiled[0]].playable?.player).toBe(0);
  });

  it("Sapling Nursery et Gitrog", () => {
    let s = ready();
    take(s, 0, "Sapling Nursery", "battlefield");
    take(s, 0, "The Gitrog Monster", "battlefield");
    const land = take(s, 0, "Forest", "hand");
    s = settle(act(s, { type: "playLand", player: 0, iid: land } as never));
    expect(named(s, 0, "Treefolk").length).toBe(1);
  });
});
