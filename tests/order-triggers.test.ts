import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { flushTriggers } from "../src/engine/events.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState, StackItem } from "../src/engine/types.ts";

// Option « Choisir l'ordre de mes déclenchements » (603.3b) : situations simulées directement.

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = {
  name: "Deck",
  commanders: ["Daretti, Scrap Savant"],
  cards: [{ name: "Mountain", count: 40 }, { name: "Phyrexian Arena", count: 2 }, { name: "Bitterblossom", count: 1 }],
};

function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.controller = player;
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

/** Partie en duel, Alice en phase principale de son premier tour, sans cartes en main. */
function start(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck }], "duel", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

/** Avance jusqu'à ce que la pile ait quelque chose ou qu'un choix soit demandé pendant le tour d'Alice suivant. */
function toAliceUpkeep(s: GameState): GameState {
  let guard = 200;
  while (guard-- > 0) {
    if (s.activePlayer === 0 && s.turn > 1 && (s.stack.length || s.pending)) return s;
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  throw new Error("Entretien d'Alice non atteint");
}

const fake = (id: string, controller: number, label: string): StackItem => ({ id, name: label, controller, targets: [], x: 0, label });

describe("ordre des déclenchements (603.3b)", () => {
  it("option désactivée : les déclenchements vont sur la pile sans question", () => {
    const s = start();
    put(s, 0, "Phyrexian Arena");
    put(s, 0, "Bitterblossom");
    const u = toAliceUpkeep(s);
    expect(u.pending).toBeNull();
    expect(u.stack.map((t) => t.name).sort()).toEqual(["Bitterblossom", "Phyrexian Arena"]);
  });

  it("option activée : le joueur choisit, le premier de sa liste résout en premier", () => {
    let s = start();
    put(s, 0, "Phyrexian Arena");
    put(s, 0, "Bitterblossom");
    s = act(s, { type: "orderTriggersOption", player: 0, on: true });
    expect(s.orderTriggers).toEqual([0]);
    s = toAliceUpkeep(s);
    expect(s.pending?.kind).toBe("orderTriggers");
    const p = s.pending as Extract<GameState["pending"], { kind: "orderTriggers" }>;
    expect(p.player).toBe(0);
    expect(p.items).toHaveLength(2);
    const arena = p.items.find((t) => t.name === "Phyrexian Arena")!.id;
    const bitter = p.items.find((t) => t.name === "Bitterblossom")!.id;

    // Un ordre incomplet est refusé.
    expect(() => act(s, { type: "choose", player: 0, order: [arena] })).toThrow();

    const a = act(s, { type: "choose", player: 0, order: [bitter, arena] });
    expect(a.pending).toBeNull();
    expect(a.stack.map((t) => t.name)).toEqual(["Phyrexian Arena", "Bitterblossom"]); // Bitterblossom au-dessus
    expect(a.stack.every((t) => t.ordered === undefined)).toBe(true);

    const b = act(s, { type: "choose", player: 0, order: [arena, bitter] });
    expect(b.stack.map((t) => t.name)).toEqual(["Bitterblossom", "Phyrexian Arena"]);
  });

  it("déclenchements identiques : pas de question", () => {
    let s = start();
    put(s, 0, "Phyrexian Arena");
    put(s, 0, "Phyrexian Arena");
    s = act(s, { type: "orderTriggersOption", player: 0, on: true });
    s = toAliceUpkeep(s);
    expect(s.pending).toBeNull();
    expect(s.stack).toHaveLength(2);
  });

  it("APNAP : le joueur actif range d'abord les siens, puis le joueur non actif", () => {
    const s = start();
    s.orderTriggers = [0, 1];
    s.triggers = [fake("b1", 1, "B1"), fake("a1", 0, "A1"), fake("b2", 1, "B2"), fake("a2", 0, "A2")];
    flushTriggers(cards, s);
    expect(s.pending).toMatchObject({ kind: "orderTriggers", player: 0 });
    let t = act(s, { type: "choose", player: 0, order: ["a2", "a1"] });
    // Les déclenchements d'Alice sont sur la pile avant que Bob range les siens.
    expect(t.stack.map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(t.pending).toMatchObject({ kind: "orderTriggers", player: 1 });
    t = act(t, { type: "choose", player: 1, order: ["b1", "b2"] });
    // Bob (non actif) au-dessus : ses déclenchements résolvent en premier, b1 d'abord.
    expect(t.stack.map((x) => x.id)).toEqual(["a1", "a2", "b2", "b1"]);
  });

  it("seul le joueur qui a coché l'option est interrogé", () => {
    const s = start();
    s.orderTriggers = [1];
    s.triggers = [fake("a1", 0, "A1"), fake("a2", 0, "A2"), fake("b1", 1, "B1"), fake("b2", 1, "B2")];
    flushTriggers(cards, s);
    expect(s.stack.map((x) => x.id)).toEqual(["a1", "a2"]);
    expect(s.pending).toMatchObject({ kind: "orderTriggers", player: 1 });
  });
});
