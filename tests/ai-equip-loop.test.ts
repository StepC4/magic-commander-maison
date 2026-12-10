// IA : un équipement à {0} (Lightning Greaves) ne doit pas faire de va-et-vient sans fin entre deux créatures.
// Situation posée directement (1 contre 1, phase principale de l'IA), sans jouer de partie.
// Budget 100 ms : la boucle venait de la recherche « un coup plus loin », qui ne tourne pas avec 30 ms.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

function table(): GameState {
  const deck = { name: "Sai", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Island", count: 40 }, { name: "Lightning Greaves", count: 1 }, { name: "Ornithopter", count: 1 }, { name: "Trinket Mage", count: 1 }, { name: "Skullclamp", count: 1 }, { name: "Mirrodin Besieged", count: 1 }, { name: "Citanul Flute", count: 1 }, { name: "Mind Stone", count: 1 }] };
  const foe = { name: "B", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };
  let s = createGame(cards, [{ name: "A", deck, ai: true }, { name: "B", deck: foe, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 200; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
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

function put(s: GameState, name: string, sick = false, to: "battlefield" | "hand" = "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield")!;
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: 0, tapped: false, sick });
  if (to === "hand") p.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

/** L'IA joue sa phase principale 1 ; renvoie l'état et le nombre d'activations « Équiper ». */
function playMain(s: GameState): { s: GameState; equips: number } {
  const start = s.log.length;
  for (let k = 0; k < 60 && s.activePlayer === 0 && s.step === "main1" && s.winner === null; k++) {
    const a = aiDecide(cards, s, whoMustAct(s)!, { budgetMs: 100 });
    if (!a.length) break;
    for (const x of a) s = act(s, x);
  }
  const lines = s.log.slice(start).map((l) => l.text);
  if (process.env.DBG) console.log(lines.join("\n"));
  return { s, equips: lines.filter((t) => t.includes("active Lightning Greaves") && t.includes("Équiper")).length };
}

describe("IA : pas de boucle d'équipement gratuite", () => {
  it("situation de la capture : Greaves sur Sai, un Thopter, des cartes en main : pas de va-et-vient", () => {
    const s0 = table();
    const sai = put(s0, "Sai, Master Thopterist");
    const greaves = put(s0, "Lightning Greaves");
    s0.cards[greaves].attachedTo = sai;
    put(s0, "Ornithopter", true);
    for (const n of ["Skullclamp", "Trinket Mage", "Mirrodin Besieged", "Citanul Flute"]) put(s0, n, false, "hand");
    for (let i = 0; i < 3; i++) put(s0, "Island");
    const { s, equips } = playMain(s0);
    // Avant : Équiper {0} → Ornithopter, → Sai, → Ornithopter… sans fin. Ici, au plus un déplacement, et la phase avance.
    expect(equips).toBeLessThanOrEqual(1);
    expect(s.step).not.toBe("main1");
  });

  it("Greaves déjà sur Sai, une créature qui vient d'arriver : la phase principale se termine", () => {
    const s0 = table();
    const sai = put(s0, "Sai, Master Thopterist");
    put(s0, "Ornithopter");
    put(s0, "Trinket Mage", true);
    const greaves = put(s0, "Lightning Greaves");
    s0.cards[greaves].attachedTo = sai;
    for (let i = 0; i < 4; i++) put(s0, "Island");
    const { s, equips } = playMain(s0);
    expect(equips).toBeLessThanOrEqual(1);
    expect(s.step).not.toBe("main1");
  });
});
