import { describe, expect, it } from "vitest";
import { declareAttackers } from "../src/engine/game/combat.ts";
import { hasKeyword, power, toughness } from "../src/engine/characteristics.ts";
import { dealDamage, moveCard } from "../src/engine/ops.ts";
import type { GameState } from "../src/engine/types.ts";
import { ab, act, answer, cards, expectDeckCovered, harness, mana, named, onBf, settle, untilChoice } from "./setup/deck-harness.ts";

const COMMANDER = "Krenko, Mob Boss";
const { DECK, ready, take } = harness("krenko-mob-boss.txt", COMMANDER, ["Mountain"]);
const pt = (s: GameState, i: string) => [power(cards, s, s.cards[i]), toughness(cards, s, s.cards[i])];
const lands = (s: GameState, n = 8) => {
  for (let i = 0; i < n; i++) take(s, 0, "Mountain", "battlefield");
};
const pay = (s: GameState) => {
  for (const c of onBf(s, 0).filter((c) => c.name === "Mountain" && !c.tapped)) s = act(s, { type: "tapForMana", player: 0, iid: c.iid, color: "R" });
  return s;
};
const cast = (s: GameState, iid: string, targets: string[] = [], x = 0) => settle(act(s, { type: "cast", player: 0, iid, x, targets: targets.map((t) => ({ kind: "card", iid: t })) }));
const enter = (s: GameState, iid: string) => {
  moveCard(s, iid, "battlefield");
  s.cards[iid].sick = false;
  return settle(s);
};

describe("deck Krenko, Mob Boss", () => {
  it("toutes les cartes sont gérées", () => expectDeckCovered(DECK, COMMANDER));

  it("Ardoz : +2/+0 à l'arrivée d'une créature ; jeton Gobelin avec célérité", () => {
    let s = ready();
    lands(s);
    const ardoz = take(s, 0, "Ardoz, Cobbler of War", "battlefield");
    const hand = take(s, 0, "Torch Courier", "hand");
    s = enter(s, hand);
    expect(pt(s, hand)).toEqual([3, 1]);
    expect(pt(s, ardoz)).toEqual([1, 1]);
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: ardoz, ability: ab(s, ardoz, "{3}{R}"), targets: [] }));
    const tok = named(s, 0, "Goblin")[0];
    expect(tok).toBeTruthy();
    expect(hasKeyword(cards, s, tok, "Haste")).toBe(true);
  });

  it("Brightstone Ritual et Goblin War Strike comptent les Gobelins", () => {
    let s = ready();
    lands(s, 1);
    take(s, 0, "Goblin Chirurgeon", "battlefield");
    take(s, 0, "Torch Courier", "battlefield");
    take(s, 0, "Searslicer Goblin", "battlefield");
    const ritual = take(s, 0, "Brightstone Ritual", "hand");
    s = pay(s);
    s = cast(s, ritual);
    expect(s.players[0].manaPool.R).toBe(3);
    const strike = take(s, 0, "Goblin War Strike", "hand");
    s.players[0].manaPool.R = 1;
    const life = s.players[1].life;
    s = settle(act(s, { type: "cast", player: 0, iid: strike, x: 0, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(life - 3);
  });

  it("Massive Raid : blessures égales au nombre de créatures", () => {
    let s = ready();
    lands(s, 3);
    for (const n of ["Goblin Chirurgeon", "Torch Courier", "Searslicer Goblin"]) take(s, 0, n, "battlefield");
    const raid = take(s, 0, "Massive Raid", "hand");
    s = pay(s);
    const life = s.players[1].life;
    s = settle(act(s, { type: "cast", player: 0, iid: raid, x: 0, targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(life - 3);
  });

  it("Burn at the Stake : engage des créatures, 3 blessures chacune", () => {
    let s = ready();
    lands(s, 5);
    const a = take(s, 0, "Goblin Chirurgeon", "battlefield");
    const b = take(s, 0, "Torch Courier", "battlefield");
    const burn = take(s, 0, "Burn at the Stake", "hand");
    s = pay(s);
    const life = s.players[1].life;
    s = act(s, { type: "cast", player: 0, iid: burn, x: 0, targets: [{ kind: "player", player: 1 }] });
    s = answer(s, { iids: [a, b] });
    s = settle(s);
    expect(s.cards[a].tapped && s.cards[b].tapped).toBe(true);
    expect(s.players[1].life).toBe(life - 6);
  });

  it("City on Fire triple les blessures de ses sources", () => {
    let s = ready();
    take(s, 0, "City on Fire", "battlefield");
    const src = take(s, 0, "Torch Courier", "battlefield");
    const life = s.players[1].life;
    dealDamage(s, cards, s.cards[src], { kind: "player", player: 1 }, 2);
    expect(s.players[1].life).toBe(life - 6);
  });

  it("Goblin Negotiation : un Gobelin par blessure en excès", () => {
    let s = ready();
    lands(s, 8);
    const elf = take(s, 1, "Llanowar Elves", "battlefield");
    const neg = take(s, 0, "Goblin Negotiation", "hand");
    s = pay(s);
    s = settle(act(s, { type: "cast", player: 0, iid: neg, x: 6, targets: [{ kind: "card", iid: elf }] }));
    expect(s.cards[elf].zone).toBe("graveyard");
    expect(named(s, 0, "Goblin")).toHaveLength(5);
  });

  it("Goblin Chirurgeon régénère ; Torch Courier donne la célérité", () => {
    let s = ready();
    const chi = take(s, 0, "Goblin Chirurgeon", "battlefield");
    const cour = take(s, 0, "Torch Courier", "battlefield");
    const other = take(s, 0, "Goblin Recruiter", "battlefield");
    s = settle(act(s, { type: "activate", player: 0, iid: chi, ability: ab(s, chi, "Sacrifier un Gobelin"), targets: [{ kind: "card", iid: other }], costChoices: [cour] }));
    expect(s.cards[cour].zone).toBe("graveyard");
    expect(s.cards[other].regen).toBe(1);
    s.cards[other].sick = true;
    s = settle(act(s, { type: "activate", player: 0, iid: chi, ability: ab(s, chi, "Sacrifier un Gobelin"), targets: [{ kind: "card", iid: other }], costChoices: [chi] }));
    expect(s.cards[chi].zone).toBe("graveyard");
    expect(s.cards[other].regen).toBe(2);
  });

  it("Goblin Recruiter cherche des Gobelins et les met sur le dessus", () => {
    let s = ready();
    const rec = take(s, 0, "Goblin Recruiter", "hand");
    lands(s, 2);
    s = pay(s);
    s = act(s, { type: "cast", player: 0, iid: rec, x: 0, targets: [] });
    s = untilChoice(s);
    expect(s.pending?.kind).toBe("search");
    const options = (s.pending as unknown as { options: string[] }).options;
    expect(options.length).toBeGreaterThan(3);
    s = answer(s, { iids: options.slice(0, 3) });
    s = settle(s);
    expect(s.players[0].library.slice(0, 3).sort()).toEqual(options.slice(0, 3).sort());
  });

  it("Dropkick Bomber : seigneur, vol, sacrifice après les blessures de combat", () => {
    let s = ready();
    lands(s, 2);
    const bomber = take(s, 0, "Dropkick Bomber", "battlefield");
    const gob = take(s, 0, "Torch Courier", "battlefield");
    expect(pt(s, gob)).toEqual([2, 2]);
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: bomber, ability: ab(s, bomber, "{R}"), targets: [{ kind: "card", iid: gob }] }));
    expect(hasKeyword(cards, s, s.cards[gob], "Flying")).toBe(true);
    const life = s.players[1].life;
    dealDamage(s, cards, s.cards[gob], { kind: "player", player: 1 }, 2, true);
    s = settle(s);
    expect(s.players[1].life).toBe(life - 2);
    expect(s.cards[gob].zone).toBe("graveyard");
  });

  it("Hobgoblin Bandit Lord compte les Gobelins arrivés ce tour-ci", () => {
    let s = ready();
    lands(s, 2);
    const hob = take(s, 0, "Hobgoblin Bandit Lord", "battlefield");
    const g1 = take(s, 0, "Torch Courier", "hand");
    const g2 = take(s, 0, "Goblin Chirurgeon", "hand");
    s = enter(s, g1);
    s = enter(s, g2);
    expect(s.players[0].goblinsEntered?.n).toBe(2);
    s = pay(s);
    const life = s.players[1].life;
    s = settle(act(s, { type: "activate", player: 0, iid: hob, ability: ab(s, hob, "{R}, {T}"), targets: [{ kind: "player", player: 1 }] }));
    expect(s.players[1].life).toBe(life - 2);
  });

  it("Howlsquad Heavy : vitesse, célérité, jeton au combat, mana à vitesse 4", () => {
    let s = ready();
    const how = take(s, 0, "Howlsquad Heavy", "hand");
    s = enter(s, how);
    expect(s.players[0].speed).toBe(1);
    const gob = take(s, 0, "Torch Courier", "battlefield");
    expect(hasKeyword(cards, s, s.cards[gob], "Haste")).toBe(true);
    expect(mana(s, how)).toBe(0);
    s.players[0].speed = 4;
    expect(mana(s, how)).toBe(2);
    // La vitesse augmente quand un adversaire perd des points de vie pendant son tour.
    s.players[0].speed = 2;
    dealDamage(s, cards, s.cards[gob], { kind: "player", player: 1 }, 1);
    expect(s.players[0].speed).toBe(3);
    dealDamage(s, cards, s.cards[gob], { kind: "player", player: 2 }, 1);
    expect(s.players[0].speed).toBe(3);
    // Un jeton Gobelin au début du combat.
    s.events.push({ kind: "beginCombat", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Goblin")).toHaveLength(1);
  });

  it("Searslicer Goblin : Raid à l'étape de fin", () => {
    let s = ready();
    const sl = take(s, 0, "Searslicer Goblin", "battlefield");
    s.step = "declareAttackers";
    s.combat = { attacks: [], blocks: [], blockersDeclared: [] } as unknown as GameState["combat"];
    s.pending = { kind: "declareAttackers", player: 0 };
    s = settle(act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: sl, defender: 1 }] }));
    s.events.push({ kind: "endStep", player: 0 });
    s = settle(s);
    expect(named(s, 0, "Goblin")).toHaveLength(1);
    void declareAttackers;
  });

  it("Enduring Courage : +2/+0 et célérité aux autres, revient en enchantement", () => {
    let s = ready();
    const ec = take(s, 0, "Enduring Courage", "battlefield");
    const g = take(s, 0, "Torch Courier", "hand");
    s = enter(s, g);
    expect(pt(s, g)).toEqual([3, 1]);
    s.cards[ec].damage = 3;
    s = settle(s);
    expect(s.cards[ec].zone).toBe("battlefield");
    expect(s.cards[ec].enchantmentOnly).toBe(true);
  });

  it("Slate of Ancestry : défausse la main, pioche une carte par créature", () => {
    let s = ready();
    lands(s, 4);
    const slate = take(s, 0, "Slate of Ancestry", "battlefield");
    take(s, 0, "Torch Courier", "battlefield");
    take(s, 0, "Goblin Chirurgeon", "battlefield");
    take(s, 0, "Massive Raid", "hand");
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: slate, ability: ab(s, slate, "{4}"), targets: [] }));
    expect(s.players[0].hand).toHaveLength(2);
  });

  it("Sting : bonus, célérité, dégage au combat, première frappe contre un Gobelin", () => {
    let s = ready();
    lands(s, 2);
    const sting = take(s, 0, "Sting, the Glinting Dagger", "battlefield");
    const g = take(s, 0, "Goblin Chirurgeon", "battlefield");
    s = pay(s);
    s = settle(act(s, { type: "activate", player: 0, iid: sting, ability: ab(s, sting, "Équiper"), targets: [{ kind: "card", iid: g }] }));
    expect(pt(s, g)).toEqual([1, 3]);
    expect(hasKeyword(cards, s, s.cards[g], "Haste")).toBe(true);
    s.cards[g].tapped = true;
    s.events.push({ kind: "beginCombat", player: 0 });
    s = settle(s);
    expect(s.cards[g].tapped).toBe(false);
    const foeGob = take(s, 0, "Goblin Recruiter", "battlefield");
    s.combat = { attacks: [{ attacker: foeGob, defender: 0 }], blocks: [{ blocker: g, attacker: foeGob }], blockersDeclared: [0] } as unknown as GameState["combat"];
    expect(hasKeyword(cards, s, s.cards[g], "First strike")).toBe(true);
  });
});
