// Paiement automatique du joueur humain : Signets, Arcum's Astrolabe, Astral Cornucopia et Lotus Bloom comptent
// comme sources pour lancer un sort, sans passer par les commandes manuelles.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import "../src/engine/cards/index.ts";
import { autoManaForCost, autoManaForSpell } from "../src/engine/autoMana.ts";
import { hasPlayableSpell } from "../src/engine/autoPass.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const EXTRA = ["Izzet Signet", "Ledger Shredder", "Arcum's Astrolabe", "Astral Cornucopia", "Lotus Bloom", "Sol Ring", "Thran Dynamo", "Mind Stone"];

/** Partie à deux humains, phase principale d'Alice (Sai), mains et champ de bataille vidés. */
function table(): GameState {
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 30 }, { name: "Mountain", count: 10 }, ...EXTRA.map((name) => ({ name, count: 1 }))] };
  const foe = { name: "Foe", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 7);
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

function castAuto(s: GameState, iid: string): GameState {
  const pre = autoManaForSpell(cards, s, 0, iid);
  expect(pre, "paiement automatique").not.toBeNull();
  return run(s, [...pre!, { type: "cast", player: 0, iid, x: 0, targets: [] }]);
}

describe("Paiement automatique : artefacts à mana", () => {
  it("un Signet paie un sort à 2 avec un seul terrain", () => {
    const s0 = table();
    put(s0, "Island", "battlefield");
    put(s0, "Izzet Signet", "battlefield");
    const shredder = put(s0, "Ledger Shredder", "hand");
    expect(hasPlayableSpell(cards, s0, 0, false)).toBe(true);
    const s = castAuto(s0, shredder);
    expect(s.cards[shredder].zone).toBe("stack");
  });

  it("Arcum's Astrolabe donne la couleur qui manque", () => {
    const s0 = table();
    put(s0, "Mountain", "battlefield");
    put(s0, "Mountain", "battlefield");
    put(s0, "Arcum's Astrolabe", "battlefield");
    const shredder = put(s0, "Ledger Shredder", "hand");
    // Deux Montagnes : l'une paie le {1} de l'Astrolabe (→ {U}), l'autre le générique.
    expect(castAuto(s0, shredder).cards[shredder].zone).toBe("stack");
  });

  it("Astral Cornucopia compte un mana par marqueur de charge", () => {
    const s0 = table();
    const horn = put(s0, "Astral Cornucopia", "battlefield");
    s0.cards[horn].counters.charge = 2;
    const shredder = put(s0, "Ledger Shredder", "hand");
    expect(castAuto(s0, shredder).cards[shredder].zone).toBe("stack");
  });

  it("Lotus Bloom donne trois manas, mais les terrains passent avant", () => {
    const s0 = table();
    const bloom = put(s0, "Lotus Bloom", "battlefield");
    const shredder = put(s0, "Ledger Shredder", "hand");
    expect(castAuto(s0, shredder).cards[shredder].zone).toBe("stack");
    put(s0, "Island", "battlefield");
    put(s0, "Island", "battlefield");
    const s = castAuto(s0, shredder);
    expect(s.cards[bloom].zone).toBe("battlefield");
  });

  it("un Signet paie aussi le coût d'une capacité", () => {
    const s0 = table();
    put(s0, "Island", "battlefield");
    put(s0, "Izzet Signet", "battlefield");
    const stone = put(s0, "Mind Stone", "battlefield");
    s0.cards[stone].tapped = true; // engagé : seul le Signet peut aider
    // {2} : l'Île paie le {1} du Signet, qui donne {U}{R}.
    const pay = autoManaForCost(cards, s0, 0, "{2}", 0, { abilitySource: s0.cards[stone] });
    expect(pay?.some((a) => a.type === "activate")).toBe(true);
    expect(autoManaForCost(cards, s0, 0, "{3}", 0, { abilitySource: s0.cards[stone] })).toBeNull();
  });
});
