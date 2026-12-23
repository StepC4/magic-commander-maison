// IA et batailles : lancer un Siège, attaquer sa propre bataille pour la retourner.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { cardData } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);
const DOMINARIA = "Invasion of Dominaria // Serra Faithkeeper";

const deck = {
  name: "Deck",
  commanders: ["Giada, Font of Hope"],
  cards: [{ name: "Plains", count: 40 }, ...[DOMINARIA, "Wurmcoil Engine", "Memnite"].map((name) => ({ name, count: 1 }))],
};

function ready(players = 4): GameState {
  const names = ["Alice", "Bob", "Carole", "David"].slice(0, players);
  let s = createGame(cards, names.map((name) => ({ name, deck, ai: true })), players === 2 ? "duel" : "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of p.hand) {
      s.cards[iid].zone = "library";
      p.library.push(iid);
    }
    p.hand = [];
  }
  for (const iid of [...s.battlefield]) {
    const inst = s.cards[iid];
    inst.zone = "library";
    s.players[inst.owner].library.push(iid);
  }
  s.battlefield = [];
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 200): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs: 300 });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  return s;
}

describe("IA : batailles", () => {
  it("lance un Siège et choisit seule un adversaire comme protecteur", () => {
    let s = ready();
    const b = take(s, 0, DOMINARIA, "hand");
    for (let i = 0; i < 6; i++) take(s, 0, "Plains", "battlefield");
    const turn = s.turn;
    s = aiPlay(s, (t) => t.turn > turn);
    expect(s.cards[b].zone).toBe("battlefield");
    expect([1, 2, 3]).toContain(s.cards[b].protector);
    expect(s.cards[b].counters.defense).toBe(5);
  });

  it("attaque sa propre bataille sans défenseur pour la retourner", () => {
    let s = ready();
    const b = take(s, 0, DOMINARIA, "battlefield");
    s.cards[b].counters.defense = 5;
    s.cards[b].protector = 1;
    take(s, 0, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2" || t.turn > 50);
    s = aiPlay(s, (t) => !t.stack.length && !t.pending, 40);
    const c = s.cards[b];
    expect(cardData(cards, c).name).toBe("Serra Faithkeeper");
    expect(c.zone).toBe("battlefield");
    expect(c.controller).toBe(0);
  });
});
