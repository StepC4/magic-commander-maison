import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { planBonus, planOf, planPhase, PLANS } from "../src/engine/aiPlan.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// Plan de jeu par deck (court, moyen, long terme). Situations posées directement, petit budget.

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const BUDGET = 100;
const foe = { name: "B", commanders: ["Kenrith, the Returned King"], cards: [{ name: "Plains", count: 60 }] };

function setup(commander: string, mine: string[]): GameState {
  const deck = { name: "A", commanders: [commander], cards: [{ name: "Forest", count: 50 }, ...mine.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "A", deck, ai: true }, { name: "B", deck: foe, ai: true }, { name: "C", deck: foe, ai: true }, { name: "D", deck: foe, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  for (const p of s.players) {
    for (const iid of p.hand) s.cards[iid].zone = "library";
    p.library.push(...p.hand);
    p.hand = [];
  }
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield" = "battlefield", owner = 0): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && (c.zone === "library" || c.zone === "command"))!;
  if (inst.zone === "library") q.library.splice(q.library.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

describe("plan de jeu par deck", () => {
  it("chaque deck de départ a un plan", () => {
    for (const d of starterDecks(cards)) expect(d.commanders.some((c) => PLANS[c])).toBe(true);
  });

  it("deck sans plan écrit : plan déduit de ses cartes", () => {
    expect(PLANS["Edric, Spymaster of Trest"]).toBeUndefined();
    const creatures = setup("Edric, Spymaster of Trest", ["Llanowar Elves", "Fyndhorn Elves", "Elvish Mystic", "Birds of Paradise", "Fanatic of Rhonas", "Beast Whisperer", "Somberwald Sage", "Rhystic Study"]);
    const plan = planOf(creatures, 0, cards);
    expect(plan.style).toBe("aggro");
    expect(plan.engine).toEqual(expect.arrayContaining(["Edric, Spymaster of Trest", "Beast Whisperer", "Rhystic Study"]));
    expect(plan.engine).not.toContain("Llanowar Elves");
    const mill = setup("Edric, Spymaster of Trest", ["Ruin Crab", "Hedron Crab", "Mesmeric Orb", "Mindcrank", "Altar of Dementia", "Psychic Corrosion"]);
    mill.seed = 8; // autre partie (le plan est mémorisé par partie)
    expect(planOf(mill, 0, cards).style).toBe("mill");
  });

  it("phases : court terme avec peu de mana, long terme à partir de 7 sources", () => {
    const s = setup("Bristly Bill, Spine Sower", []);
    for (let k = 0; k < 2; k++) put(s, "Forest");
    expect(planPhase(cards, s, 0)).toBe("early");
    for (let k = 0; k < 3; k++) put(s, "Forest");
    expect(planPhase(cards, s, 0)).toBe("mid");
    for (let k = 0; k < 2; k++) put(s, "Forest");
    expect(planPhase(cards, s, 0)).toBe("late");
    expect(planOf(s, 0).style).toBe("aggro");
  });

  it("court terme : une source de mana vaut plus ; moyen terme : une carte-moteur vaut plus", () => {
    const s = setup("Vorel of the Hull Clade", ["Llanowar Elves", "Doubling Season"]);
    put(s, "Forest");
    const before = planBonus(cards, s, 0, 0);
    put(s, "Llanowar Elves");
    expect(planBonus(cards, s, 0, 0)).toBeGreaterThan(before);
    for (let k = 0; k < 3; k++) put(s, "Forest");
    expect(planPhase(cards, s, 0)).toBe("mid");
    const mid = planBonus(cards, s, 0, 0);
    put(s, "Doubling Season");
    expect(planBonus(cards, s, 0, 0)).toBeGreaterThan(mid);
  });

  it("long terme, deck agressif : la force en jeu compte ; deck de valeur : les cartes en main", () => {
    const s = setup("Bristly Bill, Spine Sower", ["Kalonian Hydra"]);
    for (let k = 0; k < 7; k++) put(s, "Forest");
    const base = planBonus(cards, s, 0, 0);
    put(s, "Kalonian Hydra");
    expect(planBonus(cards, s, 0, 0)).toBeGreaterThan(base + 1);
    const v = setup("Daretti, Scrap Savant", []);
    for (let k = 0; k < 7; k++) put(v, "Forest");
    const empty = planBonus(cards, v, 0, 0);
    put(v, "Forest", "hand");
    expect(planBonus(cards, v, 0, 0)).toBeGreaterThan(empty);
  });

  it("début de partie, deck Bristly Bill : pose l'elfe de mana plutôt qu'une autre créature", () => {
    const s = setup("Bristly Bill, Spine Sower", ["Elvish Mystic", "Insidious Fungus"]);
    const bill = Object.values(s.cards).find((c) => c.owner === 0 && c.isCommander)!;
    s.players[0].command = s.players[0].command.filter((i) => i !== bill.iid);
    Object.assign(bill, { zone: "battlefield", controller: 0, sick: false });
    s.battlefield.push(bill.iid);
    put(s, "Forest");
    put(s, "Elvish Mystic", "hand");
    put(s, "Insidious Fungus", "hand"); // 1/2 pour {G} : un meilleur corps, mais pas de mana
    s.players[0].landsPlayed = 1;
    const a = aiDecide(cards, s, 0, { budgetMs: BUDGET });
    const cast = a.find((x) => x.type === "cast") as Extract<Action, { type: "cast" }> | undefined;
    expect(cast && s.cards[cast.iid].name).toBe("Elvish Mystic");
  });
});
