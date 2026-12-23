import { describe, expect, it } from "vitest";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { flushTriggers, processEvents } from "../src/engine/events.ts";
import { manaQualifies } from "../src/engine/game.ts";
import type { Action, GameState, Target } from "../src/engine/types.ts";
import { act, answer, cards, harness, missingCards, named, settle, untilChoice } from "./setup/deck-harness.ts";

const { ready, take } = harness("tyranid-swarm.txt", "The Swarmlord", ["Forest", "Island", "Mountain"]);
const mana = (s: GameState, colors: Partial<Record<"W" | "U" | "B" | "R" | "G" | "C", number>>) => {
  for (const [c, n] of Object.entries(colors)) s.players[0].manaPool[c as "G"] += n;
};
const cast = (s: GameState, iid: string, extra: Record<string, unknown> = {}) => act(s, { type: "cast", player: 0, iid, targets: [], ...extra } as Action);
const player = (p: number): Target => ({ kind: "player", player: p });
const MINE = ["Acolyte Hybrid", "Atalan Jackal", "Biophagus", "Deathleaper, Terror Weapon", "Gargoyle Flock", "Genestealer Locus", "Genestealer Patriarch", "Ghyrson Starn, Kelermorph", "Lictor", "Magus Lucea Kane", "Malanthrope", "Nexos"];

describe("Tyranid Swarm (partie 2)", () => {
  it("tout le texte de ces 12 cartes est géré", () => {
    expect(missingCards(MINE)).toEqual([]);
  });

  it("Deathleaper : double initiative pour les créatures arrivées ce tour-ci seulement", () => {
    const s = ready();
    take(s, 0, "Deathleaper, Terror Weapon", "battlefield");
    const a = take(s, 0, "Atalan Jackal", "battlefield");
    const b = take(s, 0, "Lictor", "battlefield");
    s.cards[b].enteredTurn = s.turn - 1;
    expect(hasKeyword(cards, s, s.cards[a], "Double strike")).toBe(true);
    expect(hasKeyword(cards, s, s.cards[b], "Double strike")).toBe(false);
  });

  it("Genestealer Locus : -1/-0 si on t'attaque, +0/+1 si on attaque un adversaire", () => {
    let s = ready();
    take(s, 0, "Genestealer Locus", "battlefield");
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    const mine = take(s, 0, "Atalan Jackal", "battlefield");
    s.events.push({ kind: "attacks", iid: foe, player: 1, defender: 0 });
    s = settle(s);
    expect(power(cards, s, s.cards[foe])).toBe(0);
    s.events.push({ kind: "attacks", iid: mine, player: 0, defender: 1 });
    s = settle(s);
    expect(toughness(cards, s, s.cards[mine])).toBe(3);
    expect(power(cards, s, s.cards[mine])).toBe(2);
  });

  it("Gargoyle Flock : un Gargouille en fin de tour si une créature est arrivée, même repartie", () => {
    let s = ready();
    take(s, 0, "Gargoyle Flock", "battlefield");
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Tyranid Gargoyle").length).toBe(0);
    s.players[0].creaturesEntered = { turn: s.turn, n: 1 };
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    const g = named(s, 0, "Tyranid Gargoyle");
    expect(g.length).toBe(1);
    expect(hasKeyword(cards, s, g[0], "Flying")).toBe(true);
  });

  it("le compteur de créatures arrivées compte les sorts de créature", () => {
    let s = ready();
    const j = take(s, 0, "Atalan Jackal", "hand");
    mana(s, { R: 1, G: 1, C: 1 });
    s = settle(cast(s, j));
    expect(s.players[0].creaturesEntered).toEqual({ turn: s.turn, n: 1 });
  });

  it("Lictor : Guerrier 3/3 piétinement seulement si une créature adverse est arrivée ce tour-ci", () => {
    let s = ready();
    const l = take(s, 0, "Lictor", "hand");
    mana(s, { G: 1, C: 3 });
    s = settle(cast(s, l));
    expect(named(s, 0, "Tyranid Warrior").length).toBe(0);
    let t = ready();
    t.players[1].creaturesEntered = { turn: t.turn, n: 1 };
    const l2 = take(t, 0, "Lictor", "hand");
    mana(t, { G: 1, C: 3 });
    t = settle(cast(t, l2));
    const w = named(t, 0, "Tyranid Warrior");
    expect(w.length).toBe(1);
    expect(power(cards, t, w[0])).toBe(3);
    expect(hasKeyword(cards, t, w[0], "Trample")).toBe(true);
  });

  it("Ghyrson : exactement 1 blessure d'une autre source → 2 blessures de Ghyrson ; pas pour 2", () => {
    let s = ready();
    take(s, 0, "Ghyrson Starn, Kelermorph", "battlefield");
    const other = take(s, 0, "Atalan Jackal", "battlefield");
    const foe = take(s, 1, "Wurmcoil Engine", "battlefield");
    s.events.push({ kind: "damage", iid: other, controller: 0, amount: 2, target: foe });
    s = settle(s);
    expect(s.cards[foe].damage).toBe(0);
    s.events.push({ kind: "damage", iid: other, controller: 0, amount: 1, target: foe });
    s = settle(s);
    expect(s.cards[foe].damage).toBe(2);
    const life = s.players[2].life;
    s.events.push({ kind: "damage", iid: other, controller: 0, amount: 1, player: 2 });
    s = settle(s);
    expect(s.players[2].life).toBe(life - 2);
  });

  it("Genestealer Patriarch : marqueur d'infection en attaquant, copie Tyranide à la mort", () => {
    let s = ready();
    const p = take(s, 0, "Genestealer Patriarch", "battlefield");
    const foe = take(s, 1, "Llanowar Elves", "battlefield");
    s.combat = { attacks: [{ attacker: p, defender: 1 }], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] };
    s.events.push({ kind: "attacks", iid: p, player: 0, defender: 1 });
    s = settle(s);
    expect(s.cards[foe].counters.infection).toBe(1);
    s.combat = undefined as never;
    s = settle(act(s, { type: "manualMove", player: 0, iid: foe, to: "graveyard" } as Action));
    const copy = named(s, 0, "Llanowar Elves");
    expect(copy.length).toBe(1);
    expect(copy[0].isToken).toBe(true);
    expect(JSON.stringify(copy[0].token?.typeLine)).toContain("Tyranid");
  });

  it("Acolyte Hybrid : détruit un artefact en attaquant, son contrôleur pioche", () => {
    let s = ready();
    const h = take(s, 0, "Acolyte Hybrid", "battlefield");
    const sol = take(s, 1, "Sol Ring", "battlefield");
    const hand = s.players[1].hand.length;
    s.events.push({ kind: "attacks", iid: h, player: 0, defender: 1 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("choosePermanents");
    s = settle(answer(s, { iids: [sol] }));
    expect(s.cards[sol].zone).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(hand + 1);
  });

  it("Atalan Jackal : cherche un terrain de base engagé après des blessures de combat", () => {
    let s = ready();
    const j = take(s, 0, "Atalan Jackal", "battlefield");
    const forest = take(s, 0, "Forest", "library");
    s.events.push({ kind: "combatDamagePlayer", iid: j, player: 1, amount: 2 });
    processEvents(cards, s);
    flushTriggers(cards, s);
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    s = settle(answer(s, { iids: [forest] }));
    expect(s.cards[forest].zone).toBe("battlefield");
    expect(s.cards[forest].tapped).toBe(true);
  });

  it("Malanthrope : exile le cimetière visé, un marqueur par créature", () => {
    let s = ready();
    const m = take(s, 0, "Malanthrope", "hand");
    take(s, 1, "Llanowar Elves", "graveyard");
    take(s, 1, "Wurmcoil Engine", "graveyard");
    const sol = take(s, 1, "Sol Ring", "graveyard");
    mana(s, { G: 1, U: 1, C: 1 });
    s = untilChoice(cast(s, m));
    if (s.pending?.kind === "triggerTargets") s = act(s, { type: "choose", player: 0, targets: [player(1)] });
    s = settle(s);
    expect(s.players[1].graveyard.length).toBe(0);
    expect(s.cards[sol].zone).toBe("exile");
    expect(s.cards[named(s, 0, "Malanthrope")[0].iid].counters["+1/+1"]).toBe(2);
  });

  it("Biophagus : le mana dépensé pour une créature donne un marqueur +1/+1 de plus", () => {
    let s = ready();
    const b = take(s, 0, "Biophagus", "battlefield");
    const t = take(s, 0, "Lictor", "hand");
    s = act(s, { type: "tapForMana", player: 0, iid: b, color: "G" });
    mana(s, { C: 3 });
    s = settle(cast(s, t));
    const g = named(s, 0, "Lictor")[0];
    expect(g.counters["+1/+1"] ?? 0).toBe(1);
    // Sans le mana de Biophagus : pas de marqueur.
    let u = ready();
    const t2 = take(u, 0, "Lictor", "hand");
    mana(u, { G: 1, C: 3 });
    u = settle(cast(u, t2));
    expect(named(u, 0, "Lictor")[0].counters["+1/+1"] ?? 0).toBe(0);
  });

  it("Nexos : les terrains de base font {C}{C} pour les coûts avec {X} seulement", () => {
    let s = ready();
    take(s, 0, "Nexos", "battlefield");
    const f = take(s, 0, "Forest", "battlefield");
    const termagant = take(s, 0, "Aberrant", "hand");
    const opts = (id: string) => (id ? cards && s.cards[id] : null);
    void opts;
    s = act(s, { type: "tapForMana", player: 0, iid: f, color: "C" });
    expect(s.players[0].restricted.some((r) => r.only === "xCost" && r.n === 2)).toBe(true);
    expect(manaQualifies(cards, "xCost", s.cards[termagant], undefined)).toBe(true);
    expect(manaQualifies(cards, "xCost", s.cards[take(s, 0, "Explore", "hand")], undefined)).toBe(false);
    expect(manaQualifies(cards, "xCost", undefined, s.cards[f], true)).toBe(true);
    expect(manaQualifies(cards, "xCost", undefined, s.cards[f], false)).toBe(false);
    // Aberrant {X}{1}{G} avec X = 1 : {C}{C} + {G}.
    mana(s, { G: 1 });
    s = settle(cast(s, termagant, { x: 1 }));
    expect(named(s, 0, "Aberrant").length).toBe(1);
  });

  it("Magus Lucea Kane : {C}{C} et copie du prochain sort avec {X} ; marqueur au début du combat", () => {
    let s = ready();
    const m = take(s, 0, "Magus Lucea Kane", "battlefield");
    const jackal = take(s, 0, "Atalan Jackal", "battlefield");
    s = act(s, { type: "tapForMana", player: 0, iid: m, color: "C" });
    expect(s.players[0].manaPool.C).toBe(2);
    expect(s.xCopyWatch?.length).toBe(1);
    const term = take(s, 0, "Termagant Swarm", "hand");
    mana(s, { G: 1 });
    s = untilChoice(cast(s, term, { x: 1 }));
    // Le déclenchement de copie arrive sur la pile ; on résout tout.
    s = settle(s);
    expect(named(s, 0, "Termagant Swarm").length).toBe(2);
    expect(s.xCopyWatch?.length ?? 0).toBe(0);
    s.events.push({ kind: "beginCombat", player: 0 });
    s = settle(s);
    const total = [...named(s, 0, "Termagant Swarm"), s.cards[jackal]].reduce((n, c) => n + (c.counters["+1/+1"] ?? 0), 0);
    expect(total).toBeGreaterThanOrEqual(3);
  });
});
