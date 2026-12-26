import { describe, expect, it } from "vitest";
import { canCastNow } from "../src/engine/game/costs.ts";
import { declareAttackers, declareBlockers } from "../src/engine/game/combat.ts";
import { emit } from "../src/engine/events.ts";
import { hasKeyword, isCreature, cardData, power, toughness } from "../src/engine/characteristics.ts";
import { destroy, addCounters } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Arahbo, Roar of the World";
const { DECK, ready, take } = harness("arahbo.txt", COMMANDER, ["Forest", "Plains"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, n = 6) => {
  Object.assign(s.players[0].manaPool, { W: 20, G: 20, C: 20 });
  for (let i = 0; i < n; i++) {
    take(s, 0, "Forest", "battlefield");
    take(s, 0, "Plains", "battlefield");
  }
};
const cast = (s: GameState, iid: string, targets: string[] = []) => settle(act(s, { type: "cast", player: 0, iid, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const attack = (s: GameState, ids: string[], defender = 1) => {
  s.step = "declareAttackers";
  s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
  s.pending = { kind: "declareAttackers", player: 0 };
  return act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender })) });
};

describe("deck Arahbo", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("éminence depuis la zone de commandement", () => {
    let s = ready();
    const lion = take(s, 0, "Fleecemane Lion", "battlefield");
    emit(s, { kind: "beginCombat", player: 0 });
    s = settle(s);
    expect(pt(s, lion)).toEqual([6, 6]);
  });

  it("Arahbo double un Chat attaquant après paiement", () => {
    let s = ready();
    lands(s);
    take(s, 0, COMMANDER, "battlefield");
    const lion = take(s, 0, "Fleecemane Lion", "battlefield");
    s = settle(attack(s, [lion]));
    expect(pt(s, lion)[0]).toBeGreaterThanOrEqual(6);
    expect(hasKeyword(cards, s, s.cards[lion], "Trample")).toBe(true);
  });

  it("seigneurs, Lion Sash, Pride Sovereign, Loam Lion", () => {
    let s = ready();
    lands(s);
    const loam = take(s, 0, "Loam Lion", "battlefield");
    expect(pt(s, loam)).toEqual([2, 3]);
    take(s, 0, "King of the Pride", "battlefield");
    expect(pt(s, loam)).toEqual([4, 4]);
    const sash = take(s, 0, "Lion Sash", "battlefield");
    addCounters(s, sash, "+1/+1", 2);
    s = settle(act(s, { type: "activate", player: 0, iid: sash, ability: ab(s, sash, "Équiper"), targets: [{ kind: "card", iid: loam }] }));
    expect(s.cards[sash].attachedTo).toBe(loam);
    expect(isCreature(cardData(cards, s.cards[sash]))).toBe(false);
    expect(pt(s, loam)).toEqual([6, 6]);
  });

  it("Bronzehide Lion revient en aura, Rancor revient en main, Lignify", () => {
    let s = ready();
    lands(s);
    const loam = take(s, 0, "Loam Lion", "battlefield");
    const bronze = take(s, 0, "Bronzehide Lion", "battlefield");
    destroy(s, cards, bronze);
    s = settle(s);
    expect(s.cards[bronze].zone).toBe("battlefield");
    expect(s.cards[bronze].attachedTo).toBe(loam);
    const rancor = take(s, 0, "Rancor", "hand");
    s = cast(s, rancor, [loam]);
    destroy(s, cards, rancor);
    s = settle(s);
    expect(s.cards[rancor].zone).toBe("hand");
    const lig = take(s, 0, "Lignify", "hand");
    s = cast(s, lig, [loam]);
    expect(pt(s, loam)).toEqual([0, 4]);
  });

  it("Brimaz et Nacatl War-Pride créent des attaquants", () => {
    let s = ready();
    take(s, 1, "Llanowar Elves", "battlefield");
    take(s, 1, "Goldspan Dragon", "battlefield");
    const brimaz = take(s, 0, "Brimaz, King of Oreskos", "battlefield");
    const nacatl = take(s, 0, "Nacatl War-Pride", "battlefield");
    s = settle(attack(s, [brimaz, nacatl]));
    expect(named(s, 0, "Cat Soldier").length).toBe(1);
    expect(s.combat?.attacks.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(onBf(s, 0).filter((c) => c.name === "Nacatl War-Pride").length).toBeGreaterThanOrEqual(1);
  });

  it("Nacatl doit être bloquée ; Mirri limite blocs et attaques", () => {
    const s = ready();
    const nacatl = take(s, 0, "Nacatl War-Pride", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const dragon = take(s, 1, "Goldspan Dragon", "battlefield");
    s.combat = { attacks: [{ attacker: nacatl, defender: 1 }], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
    s.step = "declareBlockers";
    expect(() => declareBlockers(cards, s, 1, [])).toThrow(/Nacatl/);
    expect(() => declareBlockers(cards, s, 1, [elf, dragon].map((blocker) => ({ blocker, attacker: nacatl })))).toThrow();
    s.combat = { ...s.combat!, oneBlocker: [1] };
    expect(() => declareBlockers(cards, s, 1, [elf, dragon].map((blocker) => ({ blocker, attacker: nacatl })))).toThrow(/Mirri/);
    const mirri = take(s, 0, "Mirri, Weatherlight Duelist", "battlefield");
    s.cards[mirri].tapped = true;
    s.activePlayer = 1;
    expect(() => declareAttackers(cards, s, 1, [elf, dragon].map((attacker) => ({ attacker, defender: 0 })))).toThrow(/Mirri/);
  });

  it("Deafening Silence, Strength of Will, Choose Your Weapon, Primal Bellow, Unnatural Growth", () => {
    let s = ready();
    lands(s);
    const loam = take(s, 0, "Loam Lion", "battlefield");
    s = cast(s, take(s, 0, "Primal Bellow", "hand"), [loam]);
    expect(pt(s, loam)).toEqual([8, 9]);
    take(s, 0, "Deafening Silence", "battlefield");
    const sig = take(s, 0, "Selesnya Signet", "hand");
    expect(canCastNow(cards, s, 0, s.cards[sig])).toBe(false);
    s = ready();
    lands(s);
    const l2 = take(s, 0, "Loam Lion", "battlefield");
    s = cast(s, take(s, 0, "Strength of Will", "hand"), [l2]);
    s.events.push({ kind: "damage", iid: l2, target: l2, amount: 2, combat: false } as never);
    s = settle(s);
    expect(s.cards[l2].counters["+1/+1"]).toBe(2);
    take(s, 0, "Unnatural Growth", "battlefield");
    emit(s, { kind: "beginCombat", player: 0 });
    s = settle(s);
    // Éminence d'abord (+3/+3, le Lion est un Chat) puis le doublement.
    expect(pt(s, l2)).toEqual([14, 16]);
  });

  it("Aura Shards et Regal Caracal", () => {
    let s = ready();
    lands(s);
    const ring = take(s, 1, "Sol Ring", "battlefield");
    take(s, 0, "Aura Shards", "battlefield");
    s = untilChoice(act(s, { type: "cast", player: 0, iid: take(s, 0, "Regal Caracal", "hand"), targets: [] }));
    let guard = 30;
    while ((s.pending || s.stack.length) && guard-- > 0) {
      const p = s.pending;
      if (p?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [s.cards[ring].zone === "battlefield" ? { kind: "card", iid: ring } : { kind: "card", iid: named(s, 0, "Aura Shards")[0].iid }] });
      else if (p) s = answer(s, { yes: s.cards[ring].zone === "battlefield" });
      else s = untilChoice(s);
    }
    expect(s.cards[ring].zone).toBe("graveyard");
    expect(named(s, 0, "Cat").length).toBe(2);
    expect(hasKeyword(cards, s, named(s, 0, "Cat")[0], "Lifelink")).toBe(true);
  });
});
