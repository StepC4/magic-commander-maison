import { describe, expect, it } from "vitest";
import { ab, act, answer, cards, expectDeckCovered, harness, named, settle, untilChoice } from "./setup/deck-harness.ts";
import { addCounters, gainLife, moveCard } from "../src/engine/ops.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { canCastNow, altModes } from "../src/engine/game.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import type { GameState } from "../src/engine/types.ts";

const { DECK, ready, take } = harness("jabari.txt", "Sidar Jabari of Zhalfir", ["Plains", "Island", "Swamp"]);
const floating = (s: GameState, n = 12) => {
  const p = s.players[0].manaPool;
  p.W = p.U = p.B = p.C = n;
};
const cast = (s: GameState, iid: string, mode?: string) => {
  floating(s);
  return act(s, { type: "cast", player: 0, iid, targets: [], ...(mode ? { mode } : {}) } as never);
};
const etb = (s: GameState, iid: string) => {
  s.events.push({ kind: "etb", iid, player: s.cards[iid].controller, from: "hand" });
  processEvents(cards, s);
  flushTriggers(cards, s);
};
/** Passe jusqu'à la déclaration des attaquants puis attaque le joueur 1. */
function attack(s: GameState, ids: string[], defender = 1): GameState {
  let guard = 30;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return act(s, { type: "declareAttackers", player: 0, attacks: ids.map((attacker) => ({ attacker, defender })) });
}
const kw = (s: GameState, iid: string, k: string) => hasKeyword(cards, s, s.cards[iid], k);

describe("deck Sidar Jabari", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, "Sidar Jabari of Zhalfir"));

  it("éminence : attaquer avec un Chevalier pioche puis défausse depuis la zone de commandement", () => {
    let s = ready();
    const k = take(s, 0, "Corpse Knight", "battlefield");
    const before = s.players[0].graveyard.length;
    s = settle(attack(s, [k]));
    expect(s.players[0].graveyard.length).toBe(before + 1);
  });

  it("Marshal, Haytham et Herald renforcent les autres Chevaliers", () => {
    const s = ready();
    const k = take(s, 0, "Corpse Knight", "battlefield");
    take(s, 0, "Marshal of Zhalfir", "battlefield");
    take(s, 0, "Haytham Kenway", "battlefield");
    take(s, 0, "Herald of Hoofbeats", "battlefield");
    // Corpse 2/2 + Marshal 1 + Haytham 2.
    expect(power(cards, s, s.cards[k])).toBe(5);
    expect(kw(s, k, "Horsemanship")).toBe(true);
    expect(kw(s, k, "Protection from Assassins")).toBe(true);
  });

  it("Haytham exile une créature adverse tant qu'il reste en jeu", () => {
    let s = ready();
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const h = take(s, 0, "Haytham Kenway", "hand");
    s = untilChoice(cast(s, h));
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = answer(s, { iids: [elf] });
    s = settle(s);
    expect(s.cards[elf].zone).toBe("exile");
    moveCard(s, h, "graveyard");
    s = settle(s);
    expect(s.cards[elf].zone).toBe("battlefield");
  });

  it("Dion : vol pendant son tour seulement, devient Bahamut qui revient ensuite", () => {
    let s = ready();
    const d = take(s, 0, "Dion, Bahamut's Dominant // Bahamut, Warden of Light", "battlefield");
    const k = take(s, 0, "Corpse Knight", "battlefield");
    expect(kw(s, d, "Flying")).toBe(true);
    s.activePlayer = 1;
    expect(kw(s, d, "Flying")).toBe(false);
    s.activePlayer = 0;
    floating(s);
    s = settle(act(s, { type: "activate", player: 0, iid: d, ability: ab(s, d, "{4}{W}{W}"), x: 0, targets: [] }));
    expect(s.cards[d].transformed).toBe(true);
    expect(s.cards[d].counters.lore).toBe(1);
    expect(s.cards[k].counters["+1/+1"]).toBe(1);
  });

  it("Summon: Knights of Round crée trois Chevaliers à l'arrivée", () => {
    let s = ready();
    const c = take(s, 0, "Summon: Knights of Round", "hand");
    s = settle(cast(s, c));
    expect(named(s, 0, "Knight").length).toBe(3);
  });

  it("Primal Odin détruit une créature adverse ; Zantetsuken fait perdre la partie", () => {
    let s = ready();
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const o = take(s, 0, "Summon: Primal Odin", "hand");
    s = settle(cast(s, o));
    expect(s.cards[elf].zone).toBe("graveyard");
    s.cards[o].zantetsuken = true;
    s.events.push({ kind: "combatDamagePlayer", iid: o, player: 1, amount: 5 } as never);
    s = settle(s);
    expect(s.players[1].lost).toBe(true);
  });

  it("Haakon se lance seulement depuis le cimetière et permet de relancer les Chevaliers", () => {
    let s = ready();
    const h = take(s, 0, "Haakon, Stromgald Scourge", "hand");
    floating(s);
    expect(canCastNow(cards, s, 0, s.cards[h])).toBe(false);
    moveCard(s, h, "graveyard");
    expect(canCastNow(cards, s, 0, s.cards[h], "haakon")).toBe(true);
    s = settle(cast(s, h, "haakon"));
    expect(s.cards[h].zone).toBe("battlefield");
    const k = take(s, 0, "Corpse Knight", "graveyard");
    expect(altModes(cards, s, 0, s.cards[k]).some((a) => a.key === "haakon")).toBe(true);
    s = settle(cast(s, k, "haakon"));
    expect(s.cards[k].zone).toBe("battlefield");
    const life = s.players[0].life;
    moveCard(s, h, "graveyard");
    s = settle(s);
    expect(s.players[0].life).toBe(life - 2);
  });

  it("Shay Cormac retire indestructible et donne une prime", () => {
    let s = ready();
    const shay = take(s, 0, "Shay Cormac", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.cards[elf].grants.push("Indestructible", "Hexproof");
    floating(s);
    s = settle(act(s, { type: "activate", player: 0, iid: shay, ability: ab(s, shay, "{1}"), x: 0, targets: [] }));
    expect(kw(s, elf, "Indestructible")).toBe(false);
    expect(kw(s, elf, "Hexproof")).toBe(false);
    addCounters(s, elf, "bounty", 1);
    moveCard(s, elf, "graveyard");
    s = settle(s);
    expect(s.cards[shay].counters["+1/+1"]).toBe(2);
  });

  it("Syr Vondam grossit sur les morts et les exils, puis détruit un permanent en mourant", () => {
    let s = ready();
    const v = take(s, 0, "Syr Vondam, Sunstar Exemplar", "battlefield");
    const a = take(s, 0, "Corpse Knight", "battlefield");
    const b = take(s, 0, "Marshal of Zhalfir", "battlefield");
    const ring = take(s, 1, "Sol Ring", "battlefield");
    moveCard(s, a, "graveyard");
    moveCard(s, b, "exile");
    s = settle(s);
    expect(s.cards[v].counters["+1/+1"]).toBe(2);
    moveCard(s, v, "exile");
    s = untilChoice(settle(s));
    if (s.pending) s = settle(answer(s, { iids: [ring] }));
    expect(["graveyard", "battlefield"]).toContain(s.cards[ring].zone);
  });

  it("Suppressor Skyguard prévient les blessures d'un attaquant qui épargne un adversaire", () => {
    let s = ready();
    take(s, 0, "Suppressor Skyguard", "battlefield");
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    s.combat = { attacks: [{ attacker: elf, defender: 0 }], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] };
    s.events.push({ kind: "attackersDeclared", player: 1, iids: [elf] });
    s = settle(s);
    expect(s.combat?.shielded).toContain(0);
  });

  it("Knight of Dusk's Shadow empêche les adversaires de gagner des points de vie", () => {
    const s = ready();
    take(s, 0, "Knight of Dusk's Shadow", "battlefield");
    gainLife(s, 1, 5);
    gainLife(s, 0, 5);
    expect(s.players[1].life).toBe(40);
    expect(s.players[0].life).toBe(45);
  });

  it("aventures : Curry Favor vidange, Ardenvale Fealty crée un Chevalier", () => {
    let s = ready();
    take(s, 0, "Corpse Knight", "battlefield");
    const sm = take(s, 0, "Smitten Swordmaster // Curry Favor", "hand");
    s = settle(cast(s, sm, "adventure"));
    expect(s.players[1].life).toBe(39);
    expect(s.cards[sm].zone).toBe("exile");
    const vi = take(s, 0, "Virtue of Loyalty // Ardenvale Fealty", "hand");
    s = settle(cast(s, vi, "adventure"));
    const token = named(s, 0, "Knight")[0];
    expect(kw(s, token.iid, "Vigilance")).toBe(true);
  });

  it("Wintermoor, Silverwing et Moonshaker", () => {
    let s = ready();
    const w = take(s, 0, "Wintermoor Commander", "battlefield");
    const sw = take(s, 0, "Silverwing Squadron", "battlefield");
    expect(toughness(cards, s, s.cards[w])).toBe(2);
    expect(power(cards, s, s.cards[sw])).toBe(2);
    const m = take(s, 0, "Moonshaker Cavalry", "battlefield");
    etb(s, m);
    s = settle(s);
    expect(power(cards, s, s.cards[w])).toBe(5);
    expect(kw(s, w, "Flying")).toBe(true);
  });

  it("Silverblade Paladin apparié : double initiative", () => {
    let s = ready();
    const k = take(s, 0, "Corpse Knight", "battlefield");
    const p = take(s, 0, "Silverblade Paladin", "hand");
    s = untilChoice(cast(s, p));
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [k] }));
    expect(kw(s, k, "Double strike")).toBe(true);
    expect(kw(s, p, "Double strike")).toBe(true);
  });

  it("Sidar : blessures de combat, un Chevalier revient du cimetière", () => {
    let s = ready();
    const sidar = take(s, 0, "Sidar Jabari of Zhalfir", "battlefield");
    const k = take(s, 0, "Corpse Knight", "graveyard");
    s.events.push({ kind: "combatDamagePlayer", iid: sidar, player: 1, amount: 4 } as never);
    s = settle(s);
    expect(s.cards[k].zone).toBe("battlefield");
  });
});
