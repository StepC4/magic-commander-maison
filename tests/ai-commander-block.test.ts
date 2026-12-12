import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { createToken, tokenDef } from "../src/engine/ops.ts";
import { quickBlocks } from "../src/engine/ai/quick.ts";
import { chooseBlocks, crackBack } from "../src/engine/ai/combat.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

// Partie réelle (tour 35) : Voja 15/15 piétinement (11 blessures de commandant déjà reçues) et un Archidruide 12/12
// attaquent un joueur à 32 PV qui a Myr Battlesphere 4/7 et des Myr 1/1. Sans blocage, 11 + 15 ≥ 21 : mort.
// En bloquant Voja avec la 4/7, seuls 8 passent (19 < 21).
function board(): { s: GameState; voja: string; arch: string; sphere: string } {
  const deckA = { name: "A", commanders: ["Voja, Jaws of the Conclave"], cards: [{ name: "Forest", count: 40 }, { name: "Elvish Archdruid", count: 1 }] };
  const deckB = { name: "B", commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Mountain", count: 40 }, { name: "Myr Battlesphere", count: 1 }] };
  let s = createGame(cards, [{ name: "Vegector", deck: deckA, ai: true }, { name: "Stef", deck: deckB, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const i of p.hand) {
      s.cards[i].zone = "library";
      p.library.push(i);
    }
    p.hand = [];
  }
  const take = (player: number, name: string) => {
    const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && c.zone !== "battlefield")!;
    const p = s.players[player];
    for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    Object.assign(inst, { zone: "battlefield", controller: player, tapped: false, sick: false });
    s.battlefield.push(inst.iid);
    return inst.iid;
  };
  const voja = take(0, "Voja, Jaws of the Conclave");
  s.cards[voja].counters["+1/+1"] = 10;
  const arch = take(0, "Elvish Archdruid");
  s.cards[arch].counters["+1/+1"] = 10;
  const sphere = take(1, "Myr Battlesphere");
  for (const t of createToken(s, 1, tokenDef("Myr", "Token Artifact Creature — Myr", 1, 1, []), 4)) s.cards[t].sick = false;
  s.players[1].life = 32;
  s.players[1].commanderDamage[voja] = 11;
  return { s, voja, arch, sphere };
}

/** Vegector déclare l'attaque (le déclenchement de Voja met un marqueur de plus : 15/15 et marqueurs selon ses Elfes). */
function attacked() {
  const b = board();
  let s = b.s;
  let guard = 40;
  while (s.pending?.kind !== "declareBlockers" && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: 0, attacks: [{ attacker: b.voja, defender: 1 }, { attacker: b.arch, defender: 1 }] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  expect(s.pending?.kind).toBe("declareBlockers");
  return { ...b, s };
}

describe("IA : blocage contre des blessures de commandant mortelles", () => {
  it("le plan rapide bloque le commandant piétineur avec la plus grosse endurance", () => {
    const { s, voja, sphere } = attacked();
    expect(quickBlocks(cards, s, 1)).toContainEqual({ blocker: sphere, attacker: voja });
  });

  it("même sans temps de réflexion, l'IA bloque et survit", () => {
    const { s, voja, sphere } = attacked();
    expect(chooseBlocks(cards, s, 1, 0)).toContainEqual({ blocker: sphere, attacker: voja });
  });

  it("pas de blocage forcé quand l'attaque n'est pas mortelle", () => {
    const { s } = attacked();
    s.players[1].commanderDamage = {};
    expect(quickBlocks(cards, s, 1)).toEqual([]);
  });

  it("la contre-attaque compte un commandant qui atteindrait 21 blessures", () => {
    const { s, voja } = board();
    for (const i of s.battlefield) if (s.cards[i].controller === 1) s.cards[i].tapped = true;
    expect(crackBack(cards, s, 1)).toBeGreaterThanOrEqual(s.players[1].life);
    s.players[1].commanderDamage[voja] = 0;
    expect(crackBack(cards, s, 1)).toBeLessThan(s.players[1].life);
  });
});
