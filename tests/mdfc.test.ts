import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, landFaces, playableLands } from "../src/engine/game.ts";
import { cardData } from "../src/engine/characteristics.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const PATHWAY = "Branchloft Pathway // Boulderloft Pathway";
const SPECIMEN = "Hydroelectric Specimen // Hydroelectric Laboratory";
const SINK = "Sink into Stupor // Soporific Springs";

const deck = {
  name: "MDFC",
  commanders: ["Arcades, the Strategist"],
  cards: [{ name: "Forest", count: 40 }, { name: PATHWAY, count: 1 }, { name: SPECIMEN, count: 1 }, { name: SINK, count: 1 }, { name: "Wall of Omens", count: 1 }],
};
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }] };

function ready(): GameState {
  let s = createGame(cards, [{ name: "Alice", deck }, { name: "Bob", deck: foe }], "duel", 11);
  s = act(s, { type: "keep", player: s.pending!.player });
  s = act(s, { type: "keep", player: s.pending!.player });
  let guard = 60;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}

function take(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && ["library", "hand"].includes(c.zone))!;
  const p = s.players[0];
  for (const z of [p.library, p.hand]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

describe("cartes modales double face jouées comme terrain", () => {
  it("Pathway : les deux faces sont proposées", () => {
    const s = ready();
    const path = take(s, PATHWAY, "hand");
    expect(playableLands(cards, s, 0)).toContain(path);
    expect(landFaces(cards, s.cards[path])).toEqual([false, true]);
  });

  it("Pathway joué par la face avant : Branchloft, mana vert", () => {
    let s = ready();
    const path = take(s, PATHWAY, "hand");
    s = act(s, { type: "playLand", player: 0, iid: path, back: false });
    expect(s.cards[path].backFace).toBeFalsy();
    s = act(s, { type: "tapForMana", player: 0, iid: path, color: "G" });
    expect(s.players[0].manaPool.G).toBe(1);
    expect(() => act(s, { type: "tapForMana", player: 0, iid: path, color: "W" })).toThrow();
  });

  it("Pathway joué par la face arrière : Boulderloft, mana blanc et image de la face arrière", () => {
    let s = ready();
    const path = take(s, PATHWAY, "hand");
    s = act(s, { type: "playLand", player: 0, iid: path, back: true });
    expect(s.cards[path].backFace).toBe(true);
    expect(cardData(cards, s.cards[path]).image).toContain("/back/");
    expect(JSON.stringify(s.log)).toContain("Boulderloft Pathway");
    s = act(s, { type: "tapForMana", player: 0, iid: path, color: "W" });
    expect(s.players[0].manaPool.W).toBe(1);
  });

  it("Hydroelectric Specimen et Sink into Stupor : seule la face arrière est un terrain", () => {
    let s = ready();
    const hyd = take(s, SPECIMEN, "hand");
    const sink = take(s, SINK, "hand");
    expect(landFaces(cards, s.cards[hyd])).toEqual([true]);
    expect(landFaces(cards, s.cards[sink])).toEqual([true]);
    expect(() => act(s, { type: "playLand", player: 0, iid: sink, back: false })).toThrow();
    s = act(s, { type: "playLand", player: 0, iid: sink, back: true });
    expect(s.cards[sink].backFace).toBe(true);
  });

  it("une carte simple n'a qu'une face terrain", () => {
    const s = ready();
    const forest = s.players[0].hand.find((i) => s.cards[i].name === "Forest")!;
    expect(landFaces(cards, s.cards[forest])).toEqual([false]);
  });

  it("l'ordinateur choisit la face du Pathway qui lui donne la couleur qui manque", () => {
    const s = ready();
    for (const iid of [...s.players[0].hand]) {
      s.players[0].hand.splice(s.players[0].hand.indexOf(iid), 1);
      s.players[0].library.push(iid);
      s.cards[iid].zone = "library";
    }
    take(s, "Forest", "battlefield");
    const path = take(s, PATHWAY, "hand");
    take(s, "Wall of Omens", "hand");
    const actions = aiDecide(cards, s, 0);
    const land = actions.find((a) => a.type === "playLand");
    expect(land).toMatchObject({ iid: path, back: true });
  });
});
