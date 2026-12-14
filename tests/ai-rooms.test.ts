// IA : déverrouille la seconde porte d'une Salle (action spéciale).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foe = (name: string) => ({ name, commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] });

/** Partie à quatre, phase principale d'Alice (Pakal), mains et champ de bataille vidés. */
function table(extra: string[], seed = 7): GameState {
  const deck = { name: "Sai", commanders: ["Anim Pakal, Thousandth Moon"], cards: [{ name: "Plains", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foe("Bob"), ai: true }, { name: "Carl", deck: foe("Carl"), ai: true }, { name: "Dana", deck: foe("Dana"), ai: true }], "multi", seed);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 200;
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
    s.cards[iid].zone = "library";
    s.players[s.cards[iid].owner].library.push(iid);
  }
  s.battlefield = [];
  s.players[0].landsPlayed = 1;
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}


function decide(s: GameState): GameState {
  return run(s, aiDecide(cards, s, 0, { budgetMs: 100 }));
}

describe("IA : Salles", () => {
  it("déverrouille Porcelain Gallery quand elle a le mana et des créatures", () => {
    const s0 = table(["Dollmaker's Shop // Porcelain Gallery", "Luminarch Aspirant", "Mother of Runes"]);
    const room = put(s0, "Dollmaker's Shop // Porcelain Gallery", "battlefield");
    put(s0, "Luminarch Aspirant", "battlefield");
    put(s0, "Mother of Runes", "battlefield");
    for (let i = 0; i < 6; i++) put(s0, "Plains", "battlefield");
    const s = decide(s0);
    expect(s.cards[room].doors).toEqual([true, true]);
  });
});
