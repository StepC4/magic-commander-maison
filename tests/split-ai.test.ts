import { expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";
const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const NAMES = ["Wall of Omens", "Dusk // Dawn"];
const d = { name: "A", commanders: ["Arcades, the Strategist"], cards: [{ name: "Plains", count: 30 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 30 }, { name: "Goldspan Dragon", count: 1 }] };
function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: d }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let g = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && g-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}
function take(s: GameState, p: number, name: string, to: string) {
  const inst = Object.values(s.cards).find((c) => c.owner === p && c.name === name && ["library", "hand"].includes(c.zone))!;
  const pl = s.players[p];
  for (const z of [pl.library, pl.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to as never; inst.controller = p; inst.sick = false;
  if (to === "hand") pl.hand.push(inst.iid); else if (to === "graveyard") pl.graveyard.push(inst.iid); else s.battlefield.push(inst.iid);
  return inst.iid;
}
it("l'IA lance la bonne moitié de Dusk // Dawn", () => {
  for (const sc of ["foeDragon", "graveyard", "nothing"]) {
    const s = ready();
    take(s, 0, "Dusk // Dawn", sc === "graveyard" ? "graveyard" : "hand");
    if (sc === "graveyard") take(s, 0, "Wall of Omens", "graveyard");
    if (sc === "foeDragon") take(s, 1, "Goldspan Dragon", "battlefield");
    s.players[0].manaPool.W = 5;
    let st = s; const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
      const acts = aiDecide(cards, st, 0, { budgetMs: 3000 });
      seen.push(...acts.filter((a) => a.type === "cast" || a.type === "pass").map((a) => JSON.stringify(a)));
      if (acts.some((a) => a.type === "pass") || !acts.length) break;
      for (const a of acts) st = act(st, a);
    }
    const casts = seen.filter((x) => x.includes('"cast"'));
    if (sc === "foeDragon") { expect(casts.length).toBe(1); expect(casts[0]).not.toContain("dawn"); }
    if (sc === "graveyard") expect(casts[0]).toContain('"mode":"dawn"');
    if (sc === "nothing") expect(casts.length).toBe(0);
  }
});
