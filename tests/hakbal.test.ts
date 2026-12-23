import { describe, expect, it } from "vitest";
import { expectDeckCovered, harness, settle, cards, act } from "./setup/deck-harness.ts";
import { power } from "../src/engine/characteristics.ts";
import { explore } from "../src/engine/cards/lib/library.ts";
import { kopalaTax } from "../src/engine/ward.ts";

const { DECK, ready, take } = harness("hakbal.txt", "Hakbal of the Surging Soul", ["Forest", "Island"]);

describe("deck Hakbal", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Hakbal of the Surging Soul"));

  it("les seigneurs renforcent les Ondins", () => {
    const s = ready();
    const scout = take(s, 0, "Cenote Scout", "battlefield");
    take(s, 0, "Lord of Atlantis", "battlefield");
    take(s, 0, "Mist Dancer", "battlefield");
    expect(power(cards, s, s.cards[scout])).toBe(3);
  });

  it("Topography Tracker double l'exploration, question après question", () => {
    let s = ready();
    const scout = take(s, 0, "Cenote Scout", "battlefield");
    take(s, 0, "Topography Tracker", "battlefield");
    take(s, 0, "Cold-Eyed Selkie", "library");
    take(s, 0, "Lord of Atlantis", "library");
    explore(cards, s, scout);
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: true });
    expect(s.pending?.kind).toBe("yesNo");
    s = act(s, { type: "choose", player: 0, yes: false });
    expect(s.cards[scout].counters["+1/+1"]).toBe(2);
    expect(s.players[0].graveyard.length).toBe(1);
  });

  it("Kopala taxe les sorts adverses qui ciblent un Ondin", () => {
    const s = ready();
    const k = take(s, 0, "Kopala, Warden of Waves", "battlefield");
    expect(kopalaTax(cards, s, 1, [{ kind: "card", iid: k }])).toBe(2);
    expect(kopalaTax(cards, s, 0, [{ kind: "card", iid: k }])).toBe(0);
  });

  it("Summon: Leviathan renvoie les créatures non marines", () => {
    let s = ready();
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    const lord = take(s, 0, "Lord of Atlantis", "battlefield");
    take(s, 0, "Summon: Leviathan", "hand");
    s.players[0].manaPool.U = 6;
    s = act(s, { type: "cast", player: 0, iid: s.players[0].hand[0], x: 0, targets: [] });
    s = settle(s);
    expect(s.cards[dragon].zone).toBe("hand");
    expect(s.cards[lord].zone).toBe("battlefield");
  });

  it("Temporal Trespass donne un tour et s'exile", () => {
    let s = ready();
    const t = take(s, 0, "Temporal Trespass", "hand");
    s.players[0].manaPool.U = 11;
    s = act(s, { type: "cast", player: 0, iid: t, x: 0, targets: [] });
    s = settle(s);
    expect(s.extraTurns).toEqual([0]);
    expect(s.cards[t].zone).toBe("exile");
  });

  it("Mindspring Merfolk : l'épuisement ne sert qu'une fois", () => {
    let s = ready();
    const m = take(s, 0, "Mindspring Merfolk", "battlefield");
    s.players[0].manaPool.U = 6;
    s = settle(act(s, { type: "activate", player: 0, iid: m, ability: 0, x: 1, targets: [] }));
    expect(s.cards[m].counters["+1/+1"]).toBe(1);
    s.cards[m].tapped = false;
    s.players[0].manaPool.U = 6;
    expect(() => act(s, { type: "activate", player: 0, iid: m, ability: 0, x: 1, targets: [] })).toThrow();
  });
});
