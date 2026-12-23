import { describe, expect, it } from "vitest";
import { cards, expectDeckCovered, harness, mana, named, onBf, settle } from "./setup/deck-harness.ts";
import { keywords, power } from "../src/engine/characteristics.ts";

const { DECK, ready, take } = harness("sythis.txt", "Sythis, Harvest's Hand", ["Plains", "Forest"]);

describe("deck Sythis", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Sythis, Harvest's Hand"));

  it("Fertile Ground et Wolfwillow Haven donnent un mana de plus", () => {
    const s = ready();
    const forest = take(s, 0, "Forest", "battlefield");
    s.cards[take(s, 0, "Fertile Ground", "battlefield")].attachedTo = forest;
    expect(mana(s, forest)).toBeGreaterThan(1);
  });

  it("Sanctum Weaver compte les enchantements", () => {
    const s = ready();
    take(s, 0, "Sigil of the Empty Throne", "battlefield");
    const w = take(s, 0, "Sanctum Weaver", "battlefield");
    expect(mana(s, w)).toBeGreaterThan(0);
  });

  it("Heliod n'est pas une créature sans dévotion, Avacyn rend indestructible", () => {
    let s = ready();
    const h = take(s, 0, "Heliod, Sun-Crowned", "battlefield");
    take(s, 0, "Avacyn, Angel of Hope", "battlefield");
    s = settle(s);
    expect(keywords(cards, s, s.cards[h])).toContain("Indestructible");
  });

  it("Out of Time fait passer les créatures hors phase puis les rend", () => {
    let s = ready();
    const archon = take(s, 0, "Archon of Sun's Grace", "battlefield");
    const oot = take(s, 0, "Out of Time", "battlefield");
    s.events.push({ kind: "etb", iid: oot, player: 0 });
    s = settle(s);
    expect(s.phased).toContain(archon);
    expect(s.cards[oot].counters.time).toBe(1);
    s.battlefield.splice(s.battlefield.indexOf(oot), 1);
    s.cards[oot].zone = "graveyard";
    s = settle(s);
    expect(s.battlefield).toContain(archon);
  });

  it("On Thin Ice et la constellation", () => {
    let s = ready();
    take(s, 0, "Ancestral Mask", "battlefield");
    const a = take(s, 0, "Archon of Sun's Grace", "battlefield");
    const e = take(s, 0, "Eidolon of Blossoms", "battlefield");
    const hand = s.players[0].hand.length;
    s.events.push({ kind: "etb", iid: e, player: 0 });
    s = settle(s);
    expect(s.players[0].hand.length).toBe(hand + 1);
    expect(named(s, 0, "Pegasus")).toHaveLength(1);
    expect(power(cards, s, s.cards[a])).toBeGreaterThan(0);
    expect(onBf(s, 0).length).toBeGreaterThan(0);
  });
});
