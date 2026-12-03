import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, ultimateThreat } from "../src/engine/ai.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const NAMES = ["Llanowar Elves", "Wurmcoil Engine", "Koth of the Hammer"];
const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, ...NAMES.map((name) => ({ name, count: 1 }))],
};

/** Partie (à deux par défaut), au début de la phase principale du joueur `who`. */
function ready(who = 0, players = 2): GameState {
  const names = ["Alice", "Bob", "Carole", "David"].slice(0, players);
  let s = createGame(cards, names.map((name) => ({ name, deck, ai: true })), players === 2 ? "duel" : "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== who || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  // Main et champ de bataille vides pour des situations nettes.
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
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "graveyard", "exile"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.graveyard, p.exile]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** Fait jouer l'IA pour tous les joueurs jusqu'à ce que `until` soit vrai. */
function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 200): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs: 300 });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  return s;
}

/** Bob contrôle Koth of the Hammer (ultime à -5), avec la loyauté voulue. */
function koth(s: GameState, loyalty: number): string {
  const iid = take(s, 1, "Koth of the Hammer", "battlefield");
  s.cards[iid].counters.loyalty = loyalty;
  return iid;
}

describe("IA : attaquer les planeswalkers", () => {
  it("un planeswalker près de son ultime est jugé dangereux", () => {
    const s = ready(0);
    const k = koth(s, 1);
    expect(ultimateThreat(cards, s, s.cards[k])).toBe(0);
    s.cards[k].counters.loyalty = 4;
    expect(ultimateThreat(cards, s, s.cards[k])).toBeGreaterThan(3);
    s.cards[k].counters.loyalty = 5;
    expect(ultimateThreat(cards, s, s.cards[k])).toBe(8);
  });

  it("attaque un planeswalker sur le point de lancer son ultime", () => {
    let s = ready(0);
    const k = koth(s, 4);
    take(s, 0, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    s = aiPlay(s, (t) => t.step === "main2" || t.turn > 50);
    expect(s.cards[k].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(life);
  });

  it("envoie juste assez de créatures sur un planeswalker facile à tuer, le reste sur le joueur", () => {
    let s = ready(0);
    const k = koth(s, 1);
    take(s, 0, "Llanowar Elves", "battlefield");
    take(s, 0, "Wurmcoil Engine", "battlefield");
    const life = s.players[1].life;
    s = aiPlay(s, (t) => t.step === "main2" || t.turn > 50);
    expect(s.cards[k].zone).toBe("graveyard");
    expect(s.players[1].life).toBe(life - 6);
  });

  it("préfère tuer le joueur quand c'est possible", () => {
    let s = ready(0);
    const k = koth(s, 4);
    s.players[1].life = 6;
    take(s, 0, "Wurmcoil Engine", "battlefield");
    s = aiPlay(s, (t) => t.step === "main2" || t.winner !== null || t.turn > 50);
    expect(s.players[1].lost).toBe(true);
    expect(s.cards[k].counters.loyalty).toBe(4);
  });
});
