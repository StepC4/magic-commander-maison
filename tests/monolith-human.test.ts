import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { activatedAbilities, applyAction, createGame } from "../src/engine/game.ts";
import { autoAction } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const sai = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 40 }, { name: "Basalt Monolith", count: 1 }, { name: "Rings of Brighthearth", count: 1 }] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Lightning Bolt", count: 1 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck: sai }, { name: "Bob", deck: foe }], "duel", 7);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}
function take(s: GameState, player: number, name: string): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = "battlefield"; inst.controller = player; inst.sick = false; inst.tapped = false;
  s.battlefield.push(inst.iid);
  return inst.iid;
}
/** Comme l'interface : l'humain (Alice) a les arrêts automatiques, Bob passe toujours. */
function auto(s: GameState, autoStops = true): GameState {
  let guard = 100;
  while (guard-- > 0) {
    const a = autoAction(cards, s, autoStops);
    if (a) { s = act(s, a); continue; }
    if (!s.pending && s.priority === 1) { s = act(s, { type: "pass", player: 1 }); continue; }
    break;
  }
  return s;
}

describe("Basalt Monolith + Rings of Brighthearth joué à la main", () => {
  for (const autoStops of [true, false]) it(`boucle manuelle (arrêts auto : ${autoStops})`, () => {
    let s = ready();
    const mono = take(s, 0, "Basalt Monolith");
    take(s, 0, "Rings of Brighthearth");
    for (let i = 0; i < 2; i++) take(s, 0, "Island");
    const untap = activatedAbilities(cards, s, s.cards[mono]).findIndex((a) => /dégager/.test(a.label));
    s = act(s, { type: "tapForMana", player: 0, iid: mono, color: "C" });
    const start = s.players[0].manaPool.C;
    for (let loop = 0; loop < 3; loop++) {
      s = act(s, { type: "activate", player: 0, iid: mono, ability: untap });
      s = auto(s, autoStops);
      if (!autoStops) while (!s.pending && s.priority === 0 && s.stack.length && s.stack[s.stack.length - 1].ability?.includes("Rings")) { s = act(s, { type: "pass", player: 0 }); s = auto(s, autoStops); }
      expect(s.pending?.kind, `tour ${loop}`).toBe("yesNo");
      s = act(s, { type: "choose", player: 0, yes: true } as Action);
      s = auto(s, autoStops);
      if (!autoStops) { s = act(s, { type: "pass", player: 0 }); s = auto(s, autoStops); }
      // La copie a dégagé le Monolith ; l'original est encore sur la pile : Alice doit avoir la main.
      expect(s.stack.length, `tour ${loop} pile`).toBe(1);
      expect(s.priority).toBe(0);
      expect(s.cards[mono].tapped).toBe(false);
      s = act(s, { type: "tapForMana", player: 0, iid: mono, color: "C" });
      s = auto(s, autoStops);
      if (!autoStops) { s = act(s, { type: "pass", player: 0 }); s = auto(s, autoStops); }
      expect(s.stack.length).toBe(0);
      expect(s.cards[mono].tapped).toBe(false);
      s = act(s, { type: "tapForMana", player: 0, iid: mono, color: "C" });
    }
    expect(s.players[0].manaPool.C).toBeGreaterThan(start);
  });
});
