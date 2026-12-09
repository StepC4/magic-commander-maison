import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { autoAction } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

/** Copier sa propre capacité sur la pile (Lithoform Engine) : on garde la main pour y répondre. */
const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = { name: "Test", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lithoform Engine", count: 1 }, { name: "Mind Stone", count: 1 }, { name: "Rings of Brighthearth", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}
function put(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield"; inst.controller = player; inst.sick = false; inst.tapped = false; s.battlefield.push(inst.iid);
  return inst.iid;
}
function auto(s: GameState): GameState {
  let guard = 100;
  for (let a = autoAction(cards, s, true); a && guard-- > 0; a = autoAction(cards, s, true)) s = act(s, a);
  return s;
}

describe("répondre à sa propre capacité pour la copier", () => {
  it("garde la main quand Lithoform Engine peut copier, puis copie la capacité", () => {
    let s = ready();
    const engine = put(s, 0, "Lithoform Engine");
    const stone = put(s, 0, "Mind Stone");
    const lands = [0, 1, 2].map(() => put(s, 0, "Mountain"));
    s = act(s, { type: "tapForMana", player: 0, iid: lands[0], color: "R" });
    s = auto(act(s, { type: "activate", player: 0, iid: stone, ability: 0 }));
    expect(s.stack.length).toBe(1);
    expect(s.priority).toBe(0);
    for (const l of lands.slice(1)) s = act(s, { type: "tapForMana", player: 0, iid: l, color: "R" });
    s = auto(act(s, { type: "activate", player: 0, iid: engine, ability: 0 }));
    // Lithoform résout (les adversaires passent) : on choisit la capacité de Mind Stone à copier.
    expect(s.pending?.kind).toBe("chooseMode");
    s = act(s, { type: "choose", player: 0, mode: 0 });
    expect(s.stack.length).toBe(2);
    expect(s.stack.every((i) => i.source === stone)).toBe(true);
  });

  it("sans copieur disponible, la capacité passe aux adversaires", () => {
    let s = ready();
    const stone = put(s, 0, "Mind Stone");
    const land = put(s, 0, "Mountain");
    s = act(s, { type: "tapForMana", player: 0, iid: land, color: "R" });
    s = auto(act(s, { type: "activate", player: 0, iid: stone, ability: 0 }));
    expect(s.stack.length).toBe(0);
  });

  it("Rings of Brighthearth ne demande de copier que si {2} est payable", () => {
    for (const extra of [0, 2]) {
      let s = ready();
      put(s, 0, "Rings of Brighthearth");
      const stone = put(s, 0, "Mind Stone");
      const lands = Array.from({ length: 1 + extra }, () => put(s, 0, "Mountain"));
      s = act(s, { type: "tapForMana", player: 0, iid: lands[0], color: "R" });
      s = act(s, { type: "activate", player: 0, iid: stone, ability: 0 });
      let guard = 20;
      while (!s.pending && s.stack.length > 1 && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
      expect(s.pending?.kind === "yesNo").toBe(extra > 0);
    }
  });
});
