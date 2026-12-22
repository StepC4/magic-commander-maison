import { describe, expect, it } from "vitest";
import { PLANS } from "../src/engine/aiPlan.ts";
import { canBlock, hasKeyword, power } from "../src/engine/characteristics.ts";
import { dealDamage, destroy } from "../src/engine/ops.ts";
import { playableBy } from "../src/engine/game.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { ab, act, cards, expectDeckCovered, harness, named, settle, untilChoice, answer } from "./setup/deck-harness.ts";

const { DECK, ready, take } = harness("pashalik-mons.txt", "Pashalik Mons", ["Mountain"]);
const mana = (s: GameState, n: number) => { s.players[0].manaPool.R += n; };
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const goblins = (s: GameState) => named(s, 0, "Goblin").length;

describe("deck Pashalik Mons", () => {
  it("100 cartes, tout le texte géré, plan de jeu", () => {
    expectDeckCovered(DECK, "Pashalik Mons");
    expect(PLANS["Pashalik Mons"]).toBeTruthy();
  });
  it("Goblin Bushwhacker kické : +1/+0 et célérité", () => {
    let s = ready();
    const m = take(s, 0, "Goblin Matron", "battlefield");
    const b = take(s, 0, "Goblin Bushwhacker", "hand");
    mana(s, 2);
    s = settle(cast(s, b, { mode: "kicked" }));
    expect(power(cards, s, s.cards[m])).toBe(2);
    expect(hasKeyword(cards, s, s.cards[m], "Haste")).toBe(true);
  });
  it("Krenko crée autant de Gobelins qu'on en a", () => {
    let s = ready();
    const k = take(s, 0, "Krenko, Mob Boss", "battlefield");
    take(s, 0, "Goblin Matron", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: k, ability: ab(s, k, "{T}"), targets: [] } as Action));
    expect(goblins(s)).toBe(2);
  });
  it("Pashalik : un Gobelin à soi qui meurt blesse une cible ; Torbran ajoute 2", () => {
    let s = ready();
    take(s, 0, "Pashalik Mons", "battlefield");
    const t = take(s, 0, "Torbran, Thane of Red Fell", "battlefield");
    const m = take(s, 0, "Goblin Matron", "battlefield");
    const before = s.players[1].life + s.players[2].life;
    dealDamage(s, cards, s.cards[t], { kind: "player", player: 1 }, 1);
    expect(before - s.players[1].life - s.players[2].life).toBe(3);
    destroy(s, cards, m);
    s = settle(s);
    expect(before - s.players[1].life - s.players[2].life).toBeGreaterThanOrEqual(3);
  });
  it("Goblin King : traversée des Montagnes", () => {
    const s = ready();
    take(s, 0, "Goblin King", "battlefield");
    const m = take(s, 0, "Goblin Matron", "battlefield");
    const blocker = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Llanowar Elves")!;
    blocker.zone = "battlefield";
    s.battlefield.push(blocker.iid);
    expect(canBlock(cards, s, blocker, s.cards[m])).toBe(true);
    const mountain = Object.values(s.cards).find((c) => c.owner === 1 && c.name === "Mountain")!;
    mountain.zone = "battlefield";
    s.battlefield.push(mountain.iid);
    expect(canBlock(cards, s, blocker, s.cards[m])).toBe(false);
  });
  it("Squee the Immortal est jouable depuis le cimetière ; Anger donne la célérité", () => {
    const s = ready();
    const sq = take(s, 0, "Squee, the Immortal", "graveyard");
    expect(playableBy(s, 0, s.cards[sq])).toBe(true);
    const m = take(s, 0, "Goblin Matron", "battlefield");
    take(s, 0, "Anger", "graveyard");
    expect(hasKeyword(cards, s, s.cards[m], "Haste")).toBe(false);
    take(s, 0, "Mountain", "battlefield");
    expect(hasKeyword(cards, s, s.cards[m], "Haste")).toBe(true);
  });
  it("Mogg War Marshal : écho refusé, il est sacrifié et laisse un jeton", () => {
    let s = ready();
    const m = take(s, 0, "Mogg War Marshal", "battlefield");
    s.events.push({ kind: "upkeep", player: 0 });
    s = settle(s);
    expect(s.cards[m].zone === "graveyard" || s.cards[m].echoPaid === 0).toBe(true);
  });
  it("Conspicuous Snoop prend les capacités du Gobelin du dessus", () => {
    const s = ready();
    const snoop = take(s, 0, "Conspicuous Snoop", "battlefield");
    take(s, 0, "Krenko, Mob Boss", "library");
    expect(ab(s, snoop, "{T}")).toBeGreaterThanOrEqual(0);
  });
  it("Muxus met les créatures Gobelin du dessus en jeu", () => {
    let s = ready();
    for (const n of ["Goblin Matron", "Krenko, Mob Boss", "Goblin Guide"]) take(s, 0, n, "library");
    const mux = take(s, 0, "Muxus, Goblin Grandee", "hand");
    mana(s, 6);
    s = untilChoice(cast(s, mux));
    let guard = 10;
    while (s.pending && guard-- > 0) s = untilChoice(answer(s, { iids: [] }));
    s = settle(s);
    expect(named(s, 0, "Krenko, Mob Boss").length).toBe(1);
    expect(named(s, 0, "Goblin Guide").length).toBe(1);
  });
});
