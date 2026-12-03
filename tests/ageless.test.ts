import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame, decider, planAutoTap } from "../src/engine/game.ts";
import type { Action, Attack, Block, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const NAMES = [
  "Winter Orb",
  "Platinum Emperion",
  "Mindslaver",
  "Wurmcoil Engine",
  "Thousand-Year Elixir",
  "Staff of Nin",
  "Saheeli, the Gifted",
  "Memnite",
  "Myr Battlesphere",
];
const ageless = {
  name: "Arcades",
  commanders: ["Jhoira, Ageless Innovator"],
  cards: [{ name: "Mountain", count: 20 }, { name: "Island", count: 20 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};
const foe = {
  name: "Foe",
  commanders: ["The Ur-Dragon"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Goldspan Dragon", count: 1 }, { name: "Crystalline Giant", count: 1 }, { name: "Bonecrusher Giant // Stomp", count: 1 }],
};

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: ageless }, { name: "Bob", deck: foe }], "duel", 11);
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

describe("Jhoira, Ageless Innovator", () => {
  it("Jhoira met un artefact de sa main avec ses marqueurs d'ingéniosité", () => {
    let s = ready();
    const j = take(s, 0, "Jhoira, Ageless Innovator", "battlefield");
    const mem = take(s, 0, "Memnite", "hand");
    s = act(s, { type: "activate", player: 0, iid: j, ability: 0 });
    let guard = 10;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending?.kind === "choosePermanents") s = act(s, { type: "choose", player: 0, iids: [mem] });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(s.cards[j].counters.ingenuity).toBe(2);
    expect(s.cards[mem].zone).toBe("battlefield");
  });

  it("Platinum Emperion : le total de points de vie ne change pas", () => {
    let s = ready();
    take(s, 0, "Platinum Emperion", "battlefield");
    const life = s.players[0].life;
    const bolt = take(s, 1, "Lightning Bolt", "hand");
    s.priority = 1;
    s.players[1].manaPool.R = 1;
    s = resolveAll(act(s, { type: "cast", player: 1, iid: bolt, targets: [{ kind: "player", player: 0 }] }));
    expect(s.players[0].life).toBe(life);
  });

  it("Winter Orb : un seul terrain se dégage (choisi par le joueur)", () => {
    let s = ready();
    take(s, 1, "Mountain", "battlefield");
    take(s, 1, "Mountain", "battlefield");
    take(s, 0, "Winter Orb", "battlefield");
    for (const i of s.battlefield) if (s.cards[i].name === "Mountain") s.cards[i].tapped = true;
    let guard = 40;
    while (s.activePlayer !== 1 && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, 1) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    const mountains = s.battlefield.filter((i) => s.cards[i].name === "Mountain" && s.cards[i].controller === 1);
    expect(s.pending?.kind).toBe("choosePermanents");
    expect(() => act(s, { type: "choose", player: 1, iids: mountains.slice(0, 2) })).toThrow();
    s = act(s, { type: "choose", player: 1, iids: [mountains[1]] });
    expect(mountains.filter((i) => !s.cards[i].tapped)).toEqual([mountains[1]]);
  });

  it("Mindslaver : on décide pour le joueur visé pendant son prochain tour", () => {
    let s = ready();
    const ms = take(s, 0, "Mindslaver", "battlefield");
    s.players[0].manaPool.C = 4;
    s = act(s, { type: "activate", player: 0, iid: ms, ability: 0, targets: [{ kind: "player", player: 1 }] });
    s = resolveAll(s);
    expect(s.mindslaver).toEqual({ by: 0, target: 1 });
    let guard = 40;
    while (s.activePlayer !== 1 && guard-- > 0) {
      if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
      else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, 1) });
      else s = act(s, { type: "pass", player: s.priority });
    }
    expect(decider(s, 1)).toBe(0);
  });

  it("Wurmcoil Engine laisse deux Wurms en mourant", () => {
    let s = ready();
    const w = take(s, 0, "Wurmcoil Engine", "battlefield");
    s = act(s, { type: "manualMove", player: 0, iid: w, to: "graveyard" });
    s = resolveAll(s);
    expect(s.battlefield.filter((i) => s.cards[i].name.startsWith("Phyrexian Wurm")).length).toBe(2);
  });

  it("Thousand-Year Elixir : une créature qui vient d'arriver peut s'engager pour sa capacité", () => {
    let s = ready();
    take(s, 0, "Thousand-Year Elixir", "battlefield");
    const j = take(s, 0, "Jhoira, Ageless Innovator", "battlefield");
    s.cards[j].sick = true;
    expect(activatedAbilities(cards, s, s.cards[j]).length).toBeGreaterThan(0);
    s = act(s, { type: "activate", player: 0, iid: j, ability: 0 });
    expect(s.stack.length + (s.pending ? 1 : 0)).toBeGreaterThan(0);
  });

  it("Saheeli : affinité pour les artefacts sur le prochain sort", () => {
    const s = ready();
    take(s, 0, "Winter Orb", "battlefield");
    take(s, 0, "Mindslaver", "battlefield");
    take(s, 0, "Staff of Nin", "battlefield");
    const sphere = take(s, 0, "Myr Battlesphere", "hand");
    s.players[0].affinityTurn = s.turn;
    for (let i = 0; i < 4; i++) take(s, 0, "Island", "battlefield");
    expect(planAutoTap(cards, s, 0, sphere)).not.toBeNull(); // 7 - 3 artefacts = 4
  });
});
