import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/electro-assaulting-battery.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => n !== "Mountain");
const me = { name: "Me", commanders: ["Electro, Assaulting Battery"], cards: [{ name: "Mountain", count: 19 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Blazing Archon", count: 1 }, { name: "Llanowar Elves", count: 1 }] };

function ready(): GameState {
  const setups = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }];
  let s = createGame(cards, setups, "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.controller = player;
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

function toAttackers(s: GameState): GameState {
  let guard = 20;
  while (s.pending?.kind !== "declareAttackers" && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

describe("IA et Maximum Carnage", () => {
  it("sur son propre tour, Electro attaque le seul adversaire attaquable (l'autre a Blazing Archon)", () => {
    let s = ready();
    const electro = put(s, 0, "Electro, Assaulting Battery");
    put(s, 1, "Blazing Archon");
    s.carnage = [0];
    s = toAttackers(s);
    expect(s.pending?.kind).toBe("declareAttackers");
    const actions = aiDecide(cards, s, 0, { budgetMs: 800 });
    expect(actions.length).toBeGreaterThan(0);
    const after = act(s, actions[0]);
    expect(after.combat?.attacks).toEqual([{ attacker: electro, defender: 2 }]);
  });

  it("une créature provoquée attaque celui qui l'a provoquée si l'autre adversaire est protégé", () => {
    let s = ready();
    const electro = put(s, 0, "Electro, Assaulting Battery");
    put(s, 1, "Blazing Archon");
    s.carnage = [2];
    s = toAttackers(s);
    const actions = aiDecide(cards, s, 0, { budgetMs: 800 });
    expect(actions.length).toBeGreaterThan(0);
    const after = act(s, actions[0]);
    expect(after.combat?.attacks).toEqual([{ attacker: electro, defender: 2 }]);
  });
});

describe("IA et Maximum Carnage (moment du lancement)", () => {
  it("garde Maximum Carnage pour après le combat quand elle a des créatures", () => {
    const s = ready();
    put(s, 0, "Electro, Assaulting Battery");
    const saga = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Maximum Carnage")!;
    const p = s.players[0];
    for (const iid of [...p.hand]) {
      s.cards[iid].zone = "library";
      p.library.push(iid);
    }
    p.hand = [];
    p.library.splice(p.library.indexOf(saga.iid), 1);
    saga.zone = "hand";
    p.hand.push(saga.iid);
    p.manaPool.R = 6;
    expect(s.step).toBe("main1");
    for (let k = 0; k < 6; k++) {
      const actions = aiDecide(cards, s, 0, { budgetMs: 400 });
      expect(actions.some((a) => a.type === "cast" && a.iid === saga.iid)).toBe(false);
      if (!actions.length || actions[0].type === "pass") break;
      Object.assign(s, act(s, actions[0]));
    }
  });
});
