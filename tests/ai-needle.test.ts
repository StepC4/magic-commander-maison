import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, cannotActivate, createGame } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

// Pithing Needle / Phyrexian Revoker joués par l'IA : quel nom elle choisit, et le blocage appliqué à l'IA.
// Situations posées directement, sans jouer de partie.

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const MINE = ["Pithing Needle", "Phyrexian Revoker", "Mind Stone", "Walking Ballista"];
const THEIRS = ["Pithing Needle", "Walking Ballista", "Basalt Monolith", "Aetherflux Reservoir", "Sol Ring", "Ugin, the Spirit Dragon"];
const deck = { name: "A", commanders: ["Daretti, Scrap Savant"], cards: [{ name: "Island", count: 50 }, ...MINE.map((name) => ({ name, count: 1 }))] };
const foe = { name: "B", commanders: ["The Ur-Dragon"], cards: [{ name: "Forest", count: 50 }, ...THEIRS.map((name) => ({ name, count: 1 }))] };

function setup(): GameState {
  let s = createGame(cards, [{ name: "A", deck, ai: true }, { name: "B", deck: foe, ai: true }, { name: "C", deck: foe, ai: true }, { name: "D", deck: foe, ai: true }], "multi", 7);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) s = act(s, { type: "pass", player: s.priority });
  const p = s.players[0];
  for (const iid of p.hand) s.cards[iid].zone = "library";
  p.library.push(...p.hand);
  p.hand = [];
  return s;
}

function put(s: GameState, owner: number, name: string, to: "hand" | "battlefield" = "battlefield"): string {
  const q = s.players[owner];
  const inst = Object.values(s.cards).find((c) => c.owner === owner && c.name === name && (c.zone === "library" || c.zone === "hand"))!;
  for (const z of [q.library, q.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: owner, tapped: false, sick: false });
  if (name === "Walking Ballista") inst.counters["+1/+1"] = 3;
  if (name === "Ugin, the Spirit Dragon") inst.counters.loyalty = 7;
  if (to === "hand") q.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

/** L'IA lance la carte (posée en main avec assez de terrains) ; renvoie le nom choisi. */
function castAndName(s: GameState, card: string): string | undefined {
  for (let k = 0; k < 3; k++) put(s, 0, "Island");
  const iid = put(s, 0, card, "hand");
  for (let k = 0; k < 40 && s.activePlayer === 0 && s.step === "main1" && s.cards[iid].chosenName === undefined; k++) {
    const who = s.pending ? s.pending.player : s.priority;
    const a = aiDecide(cards, s, who, { budgetMs: 200 });
    if (!a.length) break;
    for (const x of a) s = act(s, x);
  }
  if (process.env.DBG) console.log(s.log.map((l) => l.text).join("\n"));
  return s.cards[iid].chosenName;
}

describe("IA : nom choisi par Pithing Needle / Phyrexian Revoker", () => {
  it("Pithing Needle nomme la carte adverse la plus menaçante (Walking Ballista)", () => {
    const s = setup();
    put(s, 0, "Mind Stone");
    put(s, 1, "Aetherflux Reservoir");
    put(s, 2, "Basalt Monolith");
    put(s, 3, "Walking Ballista");
    expect(castAndName(s, "Pithing Needle")).toBe("Walking Ballista");
  });

  it("Pithing Needle nomme un planeswalker adverse plutôt qu'un artefact mineur", () => {
    const s = setup();
    put(s, 1, "Aetherflux Reservoir");
    put(s, 2, "Ugin, the Spirit Dragon");
    expect(castAndName(s, "Pithing Needle")).toBe("Ugin, the Spirit Dragon");
  });

  it("ne nomme jamais une de ses propres cartes", () => {
    const s = setup();
    put(s, 0, "Walking Ballista");
    put(s, 1, "Sol Ring"); // capacité de mana : Pithing Needle ne la bloque pas
    const name = castAndName(s, "Pithing Needle");
    expect(name).toBeDefined();
    expect(name).not.toBe("Walking Ballista");
    expect(name).not.toBe("Daretti, Scrap Savant");
  });

  it("Phyrexian Revoker peut nommer une source de mana adverse (Sol Ring)", () => {
    const s = setup();
    put(s, 0, "Mind Stone");
    put(s, 1, "Sol Ring");
    expect(castAndName(s, "Phyrexian Revoker")).toBe("Sol Ring");
  });
});

describe("Blocage appliqué aux cartes de l'IA", () => {
  it("l'IA n'active pas Walking Ballista nommée par un adversaire", () => {
    let s = setup();
    for (let k = 0; k < 4; k++) put(s, 0, "Island");
    const ballista = put(s, 0, "Walking Ballista");
    const needle = put(s, 1, "Pithing Needle");
    s.cards[needle].chosenName = "Walking Ballista";
    expect(cannotActivate(cards, s, 0, s.cards[ballista], 0)).not.toBeNull();
    for (let k = 0; k < 30 && s.activePlayer === 0 && s.step === "main1"; k++) {
      const who = s.pending ? s.pending.player : s.priority;
      const a = aiDecide(cards, s, who, { budgetMs: 200 });
      if (!a.length) break;
      for (const x of a) {
        expect(x.type === "activate" && (x as { iid?: string }).iid === ballista).toBe(false);
        s = act(s, x);
      }
    }
  });
});
