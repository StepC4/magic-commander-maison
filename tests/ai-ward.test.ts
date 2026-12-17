// IA face au ward : le coût du ward compte avant de choisir une cible ; une cible dont on ne peut pas payer
// le ward n'est pas choisie (le sort ou la capacité serait contrecarré pour rien). Situations posées directement.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { wardTax } from "../src/engine/ai/quick.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const MINE = ["Swords to Plowshares", "Flametongue Kavu"];
const THEIRS = ["Kappa Cannoneer", "Bloated Contaminator", "Sedgemoor Witch", "Llanowar Elves"];
const deck = { name: "A", commanders: ["The Ur-Dragon"], cards: [{ name: "Plains", count: 25 }, { name: "Mountain", count: 25 }, ...MINE.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 50 }, ...THEIRS.map((name) => ({ name, count: 1 }))] };

function setup(): GameState {
  let s = createGame(cards, [{ name: "A", deck, ai: true }, { name: "B", deck: foe, ai: true }, { name: "C", deck: foe, ai: true }, { name: "D", deck: foe, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  for (const p of s.players) {
    for (const iid of p.hand) s.cards[iid].zone = "library";
    p.library.push(...p.hand);
    p.hand = [];
  }
  return s;
}

function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield" = "battlefield"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && (c.zone === "library" || c.zone === "hand"))!;
  for (const z of [q.library, q.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (to === "hand") q.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

function lands(s: GameState, n: number): void {
  for (let k = 0; k < n; k++) put(s, 0, k % 2 ? "Mountain" : "Plains");
}

/** L'IA joue sa phase principale ; renvoie le journal. */
function play(s: GameState, budgetMs = 300, pendingBudget = budgetMs): string[] {
  const start = s.log.length;
  for (let k = 0; k < 40 && s.activePlayer === 0 && s.step === "main1"; k++) {
    const who = s.pending ? s.pending.player : s.priority;
    const a = aiDecide(cards, s, who, { budgetMs: s.pending && who === 0 ? pendingBudget : budgetMs });
    if (!a.length) break;
    for (const x of a) s = act(s, x);
  }
  return s.log.slice(start).map((l) => l.text);
}

describe("IA : ward", () => {
  it("coût du ward : impossible à payer sans le mana, payable avec", () => {
    const s = setup();
    const kappa = put(s, 1, "Kappa Cannoneer");
    lands(s, 3);
    expect(wardTax(cards, s, 0, s.cards[kappa])).toBeNull();
    lands(s, 2);
    expect(wardTax(cards, s, 0, s.cards[kappa])).toBeGreaterThan(0);
    // Mana gardé pour le sort lui-même (pas encore lancé) : 5 terrains ne paient pas 2 + ward {4}.
    expect(wardTax(cards, s, 0, s.cards[kappa], 2)).toBeNull();
    // Ses propres créatures n'ont jamais de ward contre soi.
    expect(wardTax(cards, s, 1, s.cards[kappa])).toBe(0);
  });

  it("ward en PV : impossible si on n'a pas assez de PV", () => {
    const s = setup();
    const witch = put(s, 1, "Sedgemoor Witch");
    expect(wardTax(cards, s, 0, s.cards[witch])).toBeGreaterThan(0);
    s.players[0].life = 3;
    expect(wardTax(cards, s, 0, s.cards[witch])).toBeNull();
  });

  it("Swords to Plowshares avec 4 terrains : pas sur Kappa Cannoneer (ward {4}), sur l'autre créature", () => {
    const s = setup();
    lands(s, 4);
    put(s, 0, "Swords to Plowshares", "hand");
    put(s, 1, "Kappa Cannoneer");
    put(s, 2, "Bloated Contaminator");
    const log = play(s);
    expect(log.join("\n")).toContain("Swords to Plowshares → Bloated Contaminator");
    expect(log.some((l) => /contrecarré/.test(l))).toBe(false);
  });

  it("Swords to Plowshares avec 5 terrains : sur Kappa Cannoneer en payant le ward", () => {
    const s = setup();
    lands(s, 5);
    put(s, 0, "Swords to Plowshares", "hand");
    put(s, 1, "Kappa Cannoneer");
    put(s, 2, "Bloated Contaminator");
    const log = play(s).join("\n");
    expect(log).toContain("Swords to Plowshares → Kappa Cannoneer");
    expect(log).toContain("paie {4}");
    expect(log).not.toContain("contrecarré");
  });

  it("déclenchement choisi sans temps de réflexion (choix rapide) : évite le ward qu'on ne peut pas payer", () => {
    const s = setup();
    lands(s, 4);
    put(s, 0, "Flametongue Kavu", "hand");
    put(s, 1, "Kappa Cannoneer");
    put(s, 2, "Bloated Contaminator");
    const log = play(s, 300, 0).join("\n");
    expect(log).toContain("Flametongue Kavu : 4 blessures à une créature → Bloated Contaminator");
    expect(log).not.toContain("contrecarré");
  });
});
