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

const MINE = ["Swords to Plowshares", "Flametongue Kavu", "Lightning Bolt"];
const THEIRS = ["Hulking Raptor", "Kappa Cannoneer", "Bloated Contaminator", "Sedgemoor Witch", "Llanowar Elves"];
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
  // Retour de partie : l'IA lançait son sort sur une créature au ward {2}, puis dépensait en réponse au ward le mana
  // gardé pour le payer (Lightning Bolt au visage), et son sort était contrecarré.
  function swordsOnRaptor(): GameState {
    let s = setup();
    const plains = put(s, 0, "Plains");
    put(s, 0, "Mountain");
    put(s, 0, "Mountain");
    const swords = put(s, 0, "Swords to Plowshares", "hand");
    put(s, 0, "Lightning Bolt", "hand");
    const raptor = put(s, 1, "Hulking Raptor");
    s = act(s, { type: "tapForMana", player: 0, iid: plains, color: "W" } as Action);
    s = act(s, { type: "cast", player: 0, iid: swords, targets: [{ kind: "card", iid: raptor }] } as Action);
    for (let g = 20; g > 0 && s.stack.length < 2 && !s.pending; g--) s = act(s, { type: "pass", player: s.priority });
    return s;
  }

  it("ward sur la pile : l'IA ne dépense pas en réponse le mana qui paie le ward", () => {
    const s = swordsOnRaptor();
    expect(s.stack.map((x) => x.label).join(" | ")).toContain("ward {2}");
    expect(s.priority).toBe(0);
    const a = aiDecide(cards, s, 0, { budgetMs: 300 });
    expect(a.some((x) => x.type === "cast")).toBe(false);
  });

  it("ward qui se résout : l'IA paie pour que son sort ne soit pas contrecarré", () => {
    let s = swordsOnRaptor();
    for (let g = 20; g > 0 && !s.pending; g--) s = act(s, { type: "pass", player: s.priority });
    expect(s.pending?.kind).toBe("yesNo");
    const a = aiDecide(cards, s, 0, { budgetMs: 300 });
    expect(a).toEqual([{ type: "choose", player: 0, yes: true }]);
    for (const x of a) s = act(s, x);
    expect(s.log.map((l) => l.text).join("\n")).not.toContain("contrecarré");
  });
});
