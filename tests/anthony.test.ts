import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, canAttack, createGame, manaOptions, planAutoTap } from "../src/engine/game.ts";
import { cardData, isCreature, keywords, power, toughness } from "../src/engine/characteristics.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Sea-Dasher Octopus",
  "Glowstone Recluse",
  "Ghalta, Primal Hunger",
  "Vizier of the Menagerie",
  "Rhonas the Indomitable",
  "Enduring Vitality",
  "Craterhoof Behemoth",
  "Deadeye Navigator",
  "Long River's Pull",
  "Royal Treatment",
  "Decimator of the Provinces",
  "Ilysian Caryatid",
  "Impact Tremors",
];
const anthony = {
  name: "Arcades",
  commanders: ["Animar, Soul of Elements"],
  cards: [{ name: "Forest", count: 20 }, { name: "Island", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: anthony }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 20;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

/** Joue un combat complet depuis la phase principale 1 du joueur 0. */
function fight(s: GameState, attacks: Attack[], blocks: Block[] = []): GameState {
  let guard = 40;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  s = act(s, { type: "declareAttackers", player: 0, attacks });
  while (s.step !== "main2" && guard-- > 0) {
    if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks });
    else if (s.pending?.kind === "choosePermanents") return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

const tokens = (s: GameState, name: string) => s.battlefield.filter((i) => s.cards[i].name === name);

describe("animar-anthony", () => {
  it("Mutation : Glowstone Recluse fusionne dessus et reçoit deux marqueurs", () => {
    let s = ready();
    const frog = take(s, 0, "Ilysian Caryatid", "battlefield");
    const rec = take(s, 0, "Glowstone Recluse", "hand");
    s.players[0].manaPool.G = 4;
    s = act(s, { type: "cast", player: 0, iid: rec, mode: "mutate", targets: [{ kind: "card", iid: frog }] });
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: 0, mode: 0 });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[rec].zone).toBe("exile");
    expect(s.cards[frog].mutatedTop).toBe("Glowstone Recluse");
    expect(power(cards, s, s.cards[frog])).toBe(4); // 2/3 + deux marqueurs
    expect(keywords(cards, s, s.cards[frog])).toContain("Reach");
    // La créature fusionnée meurt : les deux cartes vont au cimetière.
    s = act(s, { type: "manualMove", player: 0, iid: frog, to: "graveyard" });
    expect(s.cards[rec].zone).toBe("graveyard");
  });

  it("Ghalta coûte {X} de moins (force totale de tes créatures)", () => {
    const s = ready();
    take(s, 0, "Rhonas the Indomitable", "battlefield");
    take(s, 0, "Craterhoof Behemoth", "battlefield");
    const ghalta = take(s, 0, "Ghalta, Primal Hunger", "hand");
    for (let i = 0; i < 2; i++) take(s, 0, "Forest", "battlefield");
    expect(planAutoTap(cards, s, 0, ghalta)).not.toBeNull(); // 12 - 10 = {G}{G}
  });

  it("Vizier : le mana de n'importe quel type paie les créatures", () => {
    const s = ready();
    take(s, 0, "Vizier of the Menagerie", "battlefield");
    const octo = take(s, 0, "Sea-Dasher Octopus", "hand");
    for (let i = 0; i < 3; i++) take(s, 0, "Forest", "battlefield");
    expect(planAutoTap(cards, s, 0, octo)).not.toBeNull(); // {1}{U}{U} payé en vert
  });

  it("Rhonas n'attaque pas sans une autre créature de force 4 ou plus", () => {
    const s = ready();
    const rhonas = take(s, 0, "Rhonas the Indomitable", "battlefield");
    expect(canAttack(cards, s, s.cards[rhonas])).toBe(false);
    take(s, 0, "Craterhoof Behemoth", "battlefield");
    expect(canAttack(cards, s, s.cards[rhonas])).toBe(true);
  });

  it("Enduring Vitality revient comme enchantement non-créature", () => {
    let s = ready();
    const ev = take(s, 0, "Enduring Vitality", "battlefield");
    s = act(s, { type: "manualMove", player: 0, iid: ev, to: "graveyard" });
    let guard = 10;
    while (s.stack.length && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
    expect(s.cards[ev].zone).toBe("battlefield");
    expect(isCreature(cardData(cards, s.cards[ev]))).toBe(false);
  });

  it("Ilysian Caryatid donne deux manas avec une créature de force 4", () => {
    const s = ready();
    const cary = take(s, 0, "Ilysian Caryatid", "battlefield");
    expect(manaOptions(cards, s, s.cards[cary]).some((m) => m.amount === 2)).toBe(false);
    take(s, 0, "Craterhoof Behemoth", "battlefield");
    expect(manaOptions(cards, s, s.cards[cary]).some((m) => m.amount === 2)).toBe(true);
  });

  it("Royal Treatment : un Rôle royal donne +1/+1", () => {
    let s = ready();
    const cary = take(s, 0, "Ilysian Caryatid", "battlefield");
    const rt = take(s, 0, "Royal Treatment", "hand");
    s.players[0].manaPool.G = 1;
    s = resolveAll(act(s, { type: "cast", player: 0, iid: rt, targets: [{ kind: "card", iid: cary }] }));
    expect(power(cards, s, s.cards[cary])).toBe(2);
    expect(toughness(cards, s, s.cards[cary])).toBe(2);
  });

  it("Deadeye Navigator s'apparie et donne le clignotement", () => {
    let s = ready();
    const cary = take(s, 0, "Ilysian Caryatid", "battlefield");
    const nav = take(s, 0, "Deadeye Navigator", "hand");
    s.players[0].manaPool.U = 6;
    s = act(s, { type: "cast", player: 0, iid: nav });
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [cary] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[nav].pairedWith).toBe(cary);
    expect(s.cards[cary].pairedWith).toBe(nav);
  });

  it("Long River's Pull avec cadeau contrecarre n'importe quel sort et fait piocher", () => {
    let s = ready();
    const pull = take(s, 0, "Long River's Pull", "hand");
    const tremors = take(s, 0, "Impact Tremors", "hand");
    s.players[0].manaPool.R = 2;
    s = act(s, { type: "cast", player: 0, iid: tremors });
    s.players[0].manaPool.U = 2;
    s = act(s, { type: "cast", player: 0, iid: pull, mode: "gift", targets: [{ kind: "card", iid: tremors }] });
    const hand1 = s.players[1].hand.length;
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "chooseMode") s = act(s, { type: "choose", player: 0, mode: 0 });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[tremors].zone).toBe("graveyard");
    expect(s.players[1].hand.length).toBe(hand1 + 1);
  });
});
