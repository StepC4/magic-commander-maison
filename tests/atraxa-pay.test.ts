import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, planAutoTap } from "../src/engine/game.ts";
import type { GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const LANDS = ["Raffine's Tower", "Spara's Headquarters", "Jetmir's Garden", "Overgrown Tomb"];
const deck = {
  name: "Atraxa",
  commanders: ["Atraxa, Praetors' Voice"],
  cards: [...LANDS.map((name) => ({ name, count: 1 })), { name: "Forest", count: 30 }, { name: "Island", count: 20 }],
};
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }] };

function take(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  if (to === "hand") p.hand.push(inst.iid);
  else { inst.sick = false; s.battlefield.push(inst.iid); }
  return inst.iid;
}

describe("paiement auto : affectation des couleurs", () => {
  it("Atraxa (GWUB) avec 3 triomes et Overgrown Tomb", () => {
    let s = createGame(cards, [{ name: "Joe", deck }, { name: "Bob", deck: foe }], "duel", 5);
    s = applyAction(cards, s, { type: "keep", player: s.pending!.player });
    s = applyAction(cards, s, { type: "keep", player: s.pending!.player });
    for (const l of LANDS) take(s, l, "battlefield");
    const atraxa = take(s, "Atraxa, Praetors' Voice", "hand");
    const plan = planAutoTap(cards, s, 0, atraxa);
    expect(plan).not.toBeNull();
    expect(plan!.map((e) => e.color).sort()).toEqual(["B", "G", "U", "W"]);
  });
});
