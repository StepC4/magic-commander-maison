// IA : les capacités qui choisissent leurs cibles en se mettant sur la pile (« jusqu'à une cible ») ne bloquent pas l'ordinateur.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import "../src/engine/cards/index.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Plains", count: 25 }, { name: "Forest", count: 25 }, ...["Chomping Changeling", "Abigale, Eloquent First-Year"].map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 50 }, ...["Sol Ring", "Hulking Raptor"].map((name) => ({ name, count: 1 }))] };

function setup(): GameState {
  let s = createGame(cards, [{ name: "A", deck, ai: true }, { name: "B", deck: foe, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  for (const p of s.players) { for (const iid of p.hand) s.cards[iid].zone = "library"; p.library.push(...p.hand); p.hand = []; }
  return s;
}
function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && (c.zone === "library" || c.zone === "hand"))!;
  for (const z of [q.library, q.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid); else s.battlefield.push(inst.iid);
  return inst.iid;
}

describe("IA : capacités à cibles choisies sur la pile", () => {
  it("Chomping Changeling : l'IA lance la carte, choisit l'artefact adverse, rien ne reste bloqué", () => {
    let s = setup();
    for (let k = 0; k < 4; k++) put(s, 0, k % 2 ? "Forest" : "Plains", "battlefield");
    const sol = put(s, 1, "Sol Ring", "battlefield");
    const changeling = put(s, 0, "Chomping Changeling", "hand");
    for (let k = 0; k < 60 && !(s.cards[changeling].zone === "battlefield" && !s.stack.length && !s.pending); k++) {
      const who = s.pending ? s.pending.player : s.priority;
      const a = aiDecide(cards, s, who, { budgetMs: 200 });
      if (!a.length) break;
      for (const x of a) s = act(s, x);
    }
    expect(s.cards[changeling].zone).toBe("battlefield");
    expect(s.pending).toBeNull();
    expect(s.stack.length).toBe(0);
    expect(s.cards[sol].zone).toBe("graveyard");
  });
});
