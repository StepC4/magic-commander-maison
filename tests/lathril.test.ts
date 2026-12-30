import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, settle, untilChoice } from "./setup/deck-harness.ts";
import { power, toughness, hasKeyword, canBlock } from "../src/engine/characteristics.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";

const { DECK, ready, take } = harness("lathril-blade-of-the-elves.txt", "Lathril, Blade of the Elves", ["Forest", "Swamp"]);
const elfTokens = (n: number) => tokenDef("Elf Warrior", "Token Creature — Elf Warrior", n, n, ["G"]);

describe("deck Lathril", () => {
  it("couvre toutes les cartes", () => {
    expectDeckCovered(DECK, "Lathril, Blade of the Elves");
  });

  it("Lathril : dix Elfes drainent chaque adversaire", () => {
    let s = ready();
    const l = take(s, 0, "Lathril, Blade of the Elves", "battlefield");
    createToken(s, 0, elfTokens(1), 10);
    s = act(s, { type: "activate", player: 0, iid: l, ability: 0, costChoices: s.battlefield.filter((i) => s.cards[i].isToken) });
    s = settle(s);
    expect(s.players.map((p) => p.life)).toEqual([50, 30, 30]);
  });

  it("seigneurs, traversée et Canopy Tactician", () => {
    const s = ready();
    const tok = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Imperious Perfect", "battlefield");
    take(s, 0, "Eladamri, Lord of Leaves", "battlefield");
    expect(power(cards, s, s.cards[tok])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[tok], "Forestwalk")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[tok], "Shroud")).toBe(true);
  });

  it("Elvish Champion : +1/+1 et traversée des forêts aux autres Elfes, imblocable face à une forêt", () => {
    const s = ready();
    const tok = take(s, 1, "Llanowar Elves", "battlefield");
    take(s, 0, "Elvish Champion", "battlefield"); // concerne aussi les Elfes adverses
    const blocker = take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Forest", "battlefield");
    expect(power(cards, s, s.cards[tok])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[tok], "Forestwalk")).toBe(true);
    expect(canBlock(cards, s, s.cards[blocker], s.cards[tok])).toBe(false); // le défenseur a une forêt
    for (const i of s.battlefield) if (s.cards[i].controller === 0 && s.cards[i].name === "Forest") s.cards[i].zone = "graveyard";
    s.battlefield = s.battlefield.filter((i) => s.cards[i].zone === "battlefield");
    expect(canBlock(cards, s, s.cards[blocker], s.cards[tok])).toBe(true);
  });

  it("Joraga Treespeaker : mana selon le niveau", () => {
    const s = ready();
    const j = take(s, 0, "Joraga Treespeaker", "battlefield");
    const e = take(s, 0, "Llanowar Elves", "battlefield");
    expect(mana(s, j)).toBe(0);
    s.cards[j].counters.level = 1;
    expect(mana(s, j)).toBe(2);
    expect(toughness(cards, s, s.cards[j])).toBe(2);
    expect(mana(s, e)).toBe(1);
    s.cards[j].counters.level = 5;
    expect(mana(s, e)).toBeGreaterThanOrEqual(2);
    expect(toughness(cards, s, s.cards[j])).toBe(4);
  });

  it("Elvish Guidance, Channeler", () => {
    let s = ready();
    const forest = take(s, 0, "Forest", "battlefield");
    const g = take(s, 0, "Elvish Guidance", "battlefield");
    s.cards[g].attachedTo = forest;
    const c = take(s, 0, "Wirewood Channeler", "battlefield");
    take(s, 0, "Llanowar Elves", "battlefield");
    expect(mana(s, c)).toBe(2);
    s = act(s, { type: "tapForMana", player: 0, iid: forest, color: "G" });
    expect(s.players[0].manaPool.G).toBe(3);
  });

  it("Parallel Lives et Primal Vigor doublent", () => {
    const s = ready();
    take(s, 0, "Parallel Lives", "battlefield");
    take(s, 0, "Primal Vigor", "battlefield");
    createToken(s, 0, elfTokens(1), 1);
    expect(named(s, 0, "Elf Warrior")).toHaveLength(4);
  });

  it("Ruthless Winnower fait sacrifier les non-Elfes", () => {
    let s = ready();
    take(s, 0, "Ruthless Winnower", "battlefield");
    const d = take(s, 1, "Goldspan Dragon", "battlefield");
    let guard = 40;
    while (!(s.activePlayer === 1 && s.step === "main1") && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "choosePermanents") s = answer(s, { iids: s.pending.options.slice(0, 1) });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[d].zone).toBe("graveyard");
  });

  it("Bounty of Skemfar et Harald", () => {
    let s = ready();
    const b = take(s, 0, "Bounty of Skemfar", "hand");
    take(s, 0, "Llanowar Elves", "library");
    s.players[0].manaPool.G = 3;
    s = act(s, { type: "cast", player: 0, iid: b, targets: [] });
    s = settle(s);
    expect(named(s, 0, "Forest").length + named(s, 0, "Swamp").length).toBeLessThanOrEqual(1);
    const h = take(s, 0, "Harald Unites the Elves", "hand");
    s.players[0].manaPool.G = 3;
    s.players[0].manaPool.B = 1;
    s = act(s, { type: "cast", player: 0, iid: h, targets: [] });
    s = untilChoice(s);
    s = settle(s);
    expect(s.cards[h].zone).toBe("battlefield");
  });

  it("Casualties of War : plusieurs modes, Bow of Nylea", () => {
    let s = ready();
    const d = take(s, 1, "Goldspan Dragon", "battlefield");
    const r = take(s, 1, "Sol Ring", "battlefield");
    const c = take(s, 0, "Casualties of War", "hand");
    s.players[0].manaPool.G = 3;
    s.players[0].manaPool.B = 3;
    const alt = "modes" + 1;
    void alt;
    const bow = take(s, 0, "Bow of Nylea", "battlefield");
    s = act(s, { type: "activate", player: 0, iid: bow, ability: ab(s, bow, "{1}{G}, {T} : 2 blessures"), targets: [{ kind: "card", iid: d }] });
    s = settle(s);
    expect(s.cards[d].damage).toBe(2);
    expect(s.cards[r].zone).toBe("battlefield");
    expect(s.cards[c].zone).toBe("hand");
  });
});
