import { describe, expect, it } from "vitest";
import { harness, act, settle, ab, named, expectDeckCovered, cards } from "./setup/deck-harness.ts";
import { power, cardData } from "../src/engine/characteristics.ts";
import { moveCard } from "../src/engine/ops.ts";
import { canCastNow, altModes } from "../src/engine/game.ts";

const { DECK, ready, take } = harness("millicent.txt", "Millicent, Restless Revenant", ["Plains", "Island"]);
const lands = (s: ReturnType<typeof ready>, n: number) => {
  for (let i = 0; i < n; i++) take(s, 0, i % 2 ? "Island" : "Plains", "battlefield");
};

describe("deck Millicent", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Millicent, Restless Revenant"));

  it("Millicent : un Esprit non-jeton qui meurt donne un jeton Esprit volant ; les seigneurs le renforcent", () => {
    let s = ready();
    take(s, 0, "Millicent, Restless Revenant", "battlefield");
    take(s, 0, "Supreme Phantom", "battlefield");
    take(s, 0, "Empyrean Eagle", "battlefield");
    const w = take(s, 0, "Clarion Spirit", "battlefield");
    moveCard(s, w, "graveyard");
    s = settle(s);
    const tokens = named(s, 0, "Spirit");
    expect(tokens.length).toBe(1);
    expect(power(cards, s, tokens[0])).toBe(3);
  });

  it("Dorothea revient par perturbation puis est exilée au lieu d'aller au cimetière", () => {
    let s = ready();
    lands(s, 4);
    const host = take(s, 0, "Supreme Phantom", "battlefield");
    const d = take(s, 0, "Dorothea, Vengeful Victim // Dorothea's Retribution", "graveyard");
    expect(altModes(cards, s, 0, s.cards[d]).map((a) => a.key)).toContain("transformed");
    expect(canCastNow(cards, s, 0, s.cards[d], "transformed")).toBe(true);
    for (const iid of s.battlefield.filter((i) => ["Plains", "Island"].includes(s.cards[i].name)).slice(0, 3)) s = act(s, { type: "tapForMana", player: 0, iid, color: s.cards[iid].name === "Plains" ? "W" : "U" });
    s = act(s, { type: "cast", player: 0, iid: d, x: 0, targets: [{ kind: "card", iid: host }], mode: "transformed" });
    s = settle(s);
    expect(s.cards[d].zone).toBe("battlefield");
    expect(s.cards[d].attachedTo).toBe(host);
    expect(cardData(cards, s.cards[d]).name).toBe("Dorothea's Retribution");
    moveCard(s, d, "graveyard");
    expect(s.cards[d].zone).toBe("exile");
  });

  it("Katilda compte les Esprits et enchantements", () => {
    const s = ready();
    const k = take(s, 0, "Katilda, Dawnhart Martyr // Katilda's Rising Dawn", "battlefield");
    take(s, 0, "Supreme Phantom", "battlefield");
    expect(power(cards, s, s.cards[k])).toBe(3); // 2 (Katilda, Phantom) + 1 du seigneur
  });

  it("Kira contrecarre le premier ciblage du tour", () => {
    let s = ready();
    take(s, 0, "Kira, Great Glass-Spinner", "battlefield");
    const w = take(s, 0, "Mausoleum Wanderer", "battlefield");
    const duneyard = take(s, 0, "Accursed Duneyard", "battlefield");
    lands(s, 2);
    for (const iid of s.battlefield.filter((i) => ["Plains", "Island"].includes(s.cards[i].name))) s = act(s, { type: "tapForMana", player: 0, iid, color: s.cards[iid].name === "Plains" ? "W" : "U" });
    s = act(s, { type: "activate", player: 0, iid: duneyard, ability: ab(s, duneyard, "{2}"), targets: [{ kind: "card", iid: w }], x: 0 });
    s = settle(s);
    expect(s.cards[w].regen ?? 0).toBe(0);
  });

  it("Kami of False Hope prévient les blessures de combat", () => {
    let s = ready();
    const k = take(s, 0, "Kami of False Hope", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: k, ability: ab(s, k, "Sacrifier"), targets: [], x: 0 });
    s = settle(s);
    expect(s.combatFog).toBe(s.turn);
  });

  it("Spell Queller exile un sort et le rend à son départ", () => {
    let s = ready();
    lands(s, 6);
    const q = take(s, 0, "Spell Queller", "hand");
    const clarion = take(s, 0, "Clarion Spirit", "hand");
    const tap = (n: number) => {
      for (const iid of s.battlefield.filter((i) => ["Plains", "Island"].includes(s.cards[i].name) && !s.cards[i].tapped).slice(0, n)) s = act(s, { type: "tapForMana", player: 0, iid, color: s.cards[iid].name === "Plains" ? "W" : "U" });
    };
    tap(2);
    s = act(s, { type: "cast", player: 0, iid: clarion, x: 0, targets: [] });
    tap(3);
    s = act(s, { type: "cast", player: 0, iid: q, x: 0, targets: [] });
    s = settle(s);
    expect(s.cards[q].zone).toBe("battlefield");
    expect(s.cards[clarion].zone).toBe("exile");
    moveCard(s, q, "graveyard");
    s = settle(s);
    expect(s.cards[clarion].zone).toBe("battlefield");
  });

  it("Rattlechains donne le flash aux sorts d'Esprit", () => {
    const s = ready();
    take(s, 0, "Rattlechains", "battlefield");
    const c = take(s, 0, "Clarion Spirit", "hand");
    s.step = "end";
    lands(s, 2);
    expect(canCastNow(cards, s, 0, s.cards[c])).toBe(true);
  });
});
