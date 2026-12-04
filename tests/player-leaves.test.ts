import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, checkStateBased, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = { name: "D", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Llanowar Elves", count: 1 }, { name: "Goldspan Dragon", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [0, 1, 2, 3].map((i) => ({ name: `J${i}`, deck })), "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  return s;
}

function put(s: GameState, owner: number, name: string, controller = owner): string {
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && c.zone !== "battlefield")!;
  const p = s.players[owner];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield";
  inst.controller = controller;
  inst.sick = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}

describe("un joueur quitte la partie (règle 800.4a)", () => {
  it("les permanents qu'il avait volés reviennent à leur propriétaire, les siens quittent la partie", () => {
    let s = ready();
    const stolen = put(s, 2, "Goldspan Dragon", 1);
    const eot = put(s, 3, "Llanowar Elves", 1);
    s.cards[eot].eotControl = 3;
    const his = put(s, 1, "Goldspan Dragon");
    const lent = put(s, 1, "Llanowar Elves", 0);
    s.players[1].life = 0;
    checkStateBased(cards, s);
    expect(s.players[1].lost).toBe(true);
    expect(s.cards[stolen].controller).toBe(2);
    expect(s.cards[eot].controller).toBe(3);
    expect(s.cards[eot].eotControl).toBeUndefined();
    expect(s.battlefield).toContain(stolen);
    expect(s.battlefield).toContain(eot);
    expect(s.battlefield).not.toContain(his);
    expect(s.battlefield).not.toContain(lent);
  });

  it("le contrôle « tant que » lié à un de ses permanents prend fin", () => {
    let s = ready();
    const source = put(s, 1, "Goldspan Dragon", 0);
    const held = put(s, 2, "Llanowar Elves", 0);
    s.cards[held].stolenBy = source;
    s = act(s, { type: "concede", player: 1 });
    expect(s.cards[held].controller).toBe(2);
    expect(s.cards[held].stolenBy).toBeUndefined();
  });

  it("une créature volée qui attaquait quitte le combat", () => {
    let s = ready();
    const stolen = put(s, 2, "Goldspan Dragon", 1);
    s.combat = { attacks: [{ attacker: stolen, defender: 0 } as never], blocks: [], blockersDeclared: [], attackersDeclared: true, struckFirst: [] };
    s = act(s, { type: "concede", player: 1 });
    expect(s.combat?.attacks ?? []).toHaveLength(0);
    expect(s.cards[stolen].controller).toBe(2);
  });
});
