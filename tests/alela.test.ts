import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { checkStateBased } from "../src/engine/game.ts";
import { processEvents, flushTriggers } from "../src/engine/events.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("alela-cunning-conqueror.txt", "Alela, Cunning Conqueror", ["Island", "Swamp"]);
const mana = (s: GameState, u: number, b = 0) => { s.players[0].manaPool.U += u; s.players[0].manaPool.B += b; };
const cast = (s: GameState, iid: string, targets: Target[] = [], extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets, ...extra } as Action);
const card = (iid: string): Target => ({ kind: "card", iid });
const theirs = (s: GameState, name: string) => {
  const c = Object.values(s.cards).find((x) => x.owner === 1 && x.name === name)!;
  c.zone = "battlefield";
  for (const z of [s.players[1].library, s.players[1].hand]) if (z.includes(c.iid)) z.splice(z.indexOf(c.iid), 1);
  s.battlefield.push(c.iid);
  return c.iid;
};

describe("deck Alela", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Alela, Cunning Conqueror");
    expect(PLANS["Alela, Cunning Conqueror"]).toBeTruthy();
  });
  it("Scion et Tegwyll renforcent les Fées", () => {
    const s = ready();
    const sprite = take(s, 0, "Spellstutter Sprite", "battlefield");
    take(s, 0, "Scion of Oona", "battlefield");
    take(s, 0, "Tegwyll, Duke of Splendor", "battlefield");
    expect(power(cards, s, s.cards[sprite])).toBe(3);
    expect(hasKeyword(cards, s, s.cards[sprite], "Shroud")).toBe(true);
  });
  it("Obyra : une autre Fée qui arrive fait perdre 1 PV", () => {
    let s = ready();
    take(s, 0, "Obyra, Dreaming Duelist", "battlefield");
    const before = s.players[1].life;
    const f = take(s, 0, "Scion of Oona", "hand");
    mana(s, 3);
    s = settle(cast(s, f));
    expect(s.players[1].life).toBe(before - 1);
  });
  it("Cling to Dust : évasion en exilant cinq autres cartes", () => {
    let s = ready();
    const cling = take(s, 0, "Cling to Dust", "graveyard");
    const five = ["Peek", "Forbid", "Flatline", "Soul Shatter", "Peppersmoke"].map((n) => take(s, 0, n, "graveyard"));
    const target = take(s, 0, "Scion of Oona", "graveyard");
    mana(s, 3, 1);
    const life = s.players[0].life;
    s = cast(s, cling, [card(target)], { mode: "escape" });
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: five }));
    expect(s.players[0].life).toBe(life + 3);
    expect(s.cards[five[0]].zone).toBe("exile");
  });
  it("Forbid avec rachat revient en main", () => {
    let s = ready();
    const forbid = take(s, 0, "Forbid", "hand");
    const scion = take(s, 0, "Scion of Oona", "hand");
    const a = take(s, 0, "Peek", "hand");
    const b = take(s, 0, "Flatline", "hand");
    mana(s, 6);
    s = cast(s, scion);
    s = cast(s, forbid, [card(scion)], { mode: "buyback", costChoices: [a, b] });
    s = untilChoice(act(act(act(s, { type: "pass", player: 0 }), { type: "pass", player: 1 }), { type: "pass", player: 2 }));
    expect(s.cards[forbid].zone).toBe("hand");
    expect(s.cards[scion].zone).toBe("graveyard");
  });
  it("Flatline : base 0/1 ; Eaten by Piranhas : squelette 1/1", () => {
    let s = ready();
    const dragon = theirs(s, "Goldspan Dragon");
    const fl = take(s, 0, "Flatline", "hand");
    mana(s, 3);
    s = settle(cast(s, fl));
    expect([power(cards, s, s.cards[dragon]), toughness(cards, s, s.cards[dragon])]).toEqual([0, 1]);
    const piranha = take(s, 0, "Eaten by Piranhas", "hand");
    delete s.cards[dragon].basePT;
    mana(s, 2);
    s = settle(cast(s, piranha, [card(dragon)]));
    expect(power(cards, s, s.cards[dragon])).toBe(1);
    expect(hasKeyword(cards, s, s.cards[dragon], "Flying")).toBe(false);
  });
  it("Rapid Hybridization donne une Grenouille-lézard", () => {
    let s = ready();
    const dragon = theirs(s, "Goldspan Dragon");
    const rh = take(s, 0, "Rapid Hybridization", "hand");
    mana(s, 1);
    s = settle(cast(s, rh, [card(dragon)]));
    expect(named(s, 1, "Frog Lizard").length).toBe(1);
  });
  it("Ojer meurt : revient en Temple avec trois marqueurs", () => {
    let s = ready();
    const ojer = take(s, 0, "Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time", "battlefield");
    s.cards[ojer].damage = 10;
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = settle(s);
    expect(s.cards[ojer].zone).toBe("battlefield");
    expect(s.cards[ojer].transformed).toBe(true);
    expect(s.cards[ojer].counters.time).toBe(3);
  });
  it("Mocking Doppelganger provoque les créatures de même nom", () => {
    let s = ready();
    const elf = theirs(s, "Llanowar Elves");
    const elf2 = Object.values(s.cards).find((c) => c.owner === 2 && c.name === "Llanowar Elves")!;
    elf2.zone = "battlefield";
    s.players[2].library.splice(s.players[2].library.indexOf(elf2.iid), 1);
    s.battlefield.push(elf2.iid);
    const d = take(s, 0, "Mocking Doppelganger", "hand");
    mana(s, 4);
    s = untilChoice(cast(s, d));
    s = settle(answer(s, { iids: [elf] }));
    checkStateBased(cards, s);
    expect(s.cards[elf2.iid].goadedBy).toBe(0);
  });
});
