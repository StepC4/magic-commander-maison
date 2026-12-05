import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { autoAction } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

/** Règle 117.3c : après avoir lancé un sort, son lanceur garde la priorité et peut y répondre. */
const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const red = { name: "Rouge", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }, { name: "Reverberate", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: red }, { name: "Bob", deck: red }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}
function put(s: GameState, player: number, name: string, zone: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  if (zone === "hand") { inst.zone = "hand"; p.hand.push(inst.iid); }
  else { inst.zone = "battlefield"; inst.controller = player; inst.sick = false; inst.tapped = false; s.battlefield.push(inst.iid); }
  return inst.iid;
}
function auto(s: GameState): GameState {
  let guard = 100;
  for (let a = autoAction(cards, s, true); a && guard-- > 0; a = autoAction(cards, s, true)) s = act(s, a);
  return s;
}

describe("répondre à son propre sort (arrêts automatiques)", () => {
  it("garde la main pour copier son Lightning Bolt avec Reverberate", () => {
    let s = ready();
    const bolt = put(s, 0, "Lightning Bolt", "hand");
    const rev = put(s, 0, "Reverberate", "hand");
    const lands = [0, 1, 2].map(() => put(s, 0, "Mountain", "battlefield"));
    s = act(s, { type: "tapForMana", player: 0, iid: lands[0], color: "R" });
    s = auto(act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "player", player: 1 }] }));
    expect(s.stack.length).toBe(1);
    expect(s.priority).toBe(0);
    for (const l of lands.slice(1)) s = act(s, { type: "tapForMana", player: 0, iid: l, color: "R" });
    s = auto(act(s, { type: "cast", player: 0, iid: rev, targets: [{ kind: "card", iid: bolt }] }));
    expect(s.stack.length).toBe(2);
    expect(s.priority).toBe(0);
    // Plus rien à jouer : on laisse résoudre ; Bob passe, Reverberate résout et copie le Bolt.
    let guard = 40;
    while ((s.stack.length || s.pending) && guard-- > 0) {
      if (s.pending) { s = auto(act(s, { type: "choose", player: s.pending.player, mode: 0 })); continue; }
      s = auto(act(s, { type: "pass", player: s.priority }));
    }
    expect(s.players[1].life).toBe(20 - 6);
  });

  it("passe tout de suite aux adversaires sans réponse possible", () => {
    let s = ready();
    const bolt = put(s, 0, "Lightning Bolt", "hand");
    s = act(s, { type: "tapForMana", player: 0, iid: put(s, 0, "Mountain", "battlefield"), color: "R" });
    s = act(s, { type: "cast", player: 0, iid: bolt, targets: [{ kind: "player", player: 1 }] });
    expect(s.priority).toBe(0);
    expect(autoAction(cards, s, true)).toEqual({ type: "pass", player: 0 });
  });
});
