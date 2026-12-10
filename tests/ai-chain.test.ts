// Ordre des sorts autour d'Animar et de Sai (src/engine/aiChain.ts) : situations posées directement, partie à 4.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const foe = { name: "B", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };

function setup(commander: string, list: string[], basic: string): GameState {
  const deck = { name: "A", commanders: [commander], cards: [{ name: basic, count: 50 }, ...list.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foe, ai: true }, { name: "Carla", deck: foe, ai: true }, { name: "Denis", deck: foe, ai: true }], "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  for (let g = 80; (s.activePlayer !== 0 || s.step !== "main1") && g > 0; g--) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) for (const a of aiDecide(cards, s, s.pending.player, { budgetMs: 100 })) s = act(s, a);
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
  s.turn = 13;
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  Object.assign(inst, { zone: to, controller: 0, tapped: false, sick: false });
  if (to === "hand") p.hand.push(inst.iid);
  else s.battlefield.push(inst.iid);
  return inst.iid;
}

/** L'IA joue sa première phase principale (jusqu'à la déclaration des attaquants). */
function main1(s: GameState): GameState {
  for (let k = 0; k < 200 && s.activePlayer === 0 && s.step === "main1" && s.winner === null; k++) {
    for (const a of aiDecide(cards, s, whoMustAct(s)!, { budgetMs: 100 })) s = act(s, a);
  }
  return s;
}

const casts = (s: GameState) => s.log.filter((l) => l.text.startsWith("Alice lance ")).map((l) => l.text.slice("Alice lance ".length, -1));

describe("ordre des sorts autour du commandant moteur", () => {
  it("Animar : avec 5 mana, Animar puis les sorts à {G} (2 marqueurs) plutôt que Sakura-Tribe Elder seul", () => {
    let s = setup("Animar, Soul of Elements", ["Taiga", "Tropical Island", "Volcanic Island", "Llanowar Elves", "Fyndhorn Elves", "Sakura-Tribe Elder"], "Forest");
    for (const n of ["Taiga", "Tropical Island", "Volcanic Island", "Forest", "Forest"]) put(s, n, "battlefield");
    for (const n of ["Llanowar Elves", "Fyndhorn Elves", "Sakura-Tribe Elder"]) put(s, n, "hand");
    s = main1(s);
    expect(casts(s)[0]).toBe("Animar, Soul of Elements");
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!;
    expect(animar.counters["+1/+1"] ?? 0).toBe(2);
  }, 60_000);

  it("Sai : lancé avant les artefacts à 0 (un Thopter chacun)", () => {
    let s = setup("Sai, Master Thopterist", ["Ornithopter", "Memnite"], "Island");
    for (let k = 0; k < 4; k++) put(s, "Island", "battlefield");
    for (const n of ["Ornithopter", "Memnite"]) put(s, n, "hand");
    s = main1(s);
    expect(casts(s)[0]).toBe("Sai, Master Thopterist");
    expect(s.battlefield.filter((i) => s.cards[i].isToken && s.cards[i].controller === 0).length).toBe(2);
  }, 60_000);

  it("Sai pas encore lançable : Ornithopter et Memnite attendent son arrivée", () => {
    let s = setup("Sai, Master Thopterist", ["Ornithopter", "Memnite"], "Island");
    s.players[0].landsPlayed = 0;
    put(s, "Island", "battlefield");
    for (const n of ["Ornithopter", "Memnite", "Island"]) put(s, n, "hand");
    s = main1(s);
    expect(casts(s)).toEqual([]);
    expect(s.players[0].hand.map((i) => s.cards[i].name).sort()).toEqual(["Memnite", "Ornithopter"]);
  }, 60_000);

  it("Tour 1 : Memnite, Ornithopter et Hope of Ghirapur gardés pour Sai, qui arrivera au tour 3", () => {
    let s = setup("Sai, Master Thopterist", ["Ornithopter", "Memnite", "Hope of Ghirapur"], "Island");
    s.players[0].landsPlayed = 0;
    for (const n of ["Ornithopter", "Memnite", "Hope of Ghirapur", "Island"]) put(s, n, "hand");
    s = main1(s);
    expect(casts(s)).toEqual([]);
  }, 60_000);

  it("Yavimaya + fetchlands : l'IA casse ses fetchlands pour le rouge et le bleu, puis lance Animar (pas Phyrexian Revoker)", () => {
    let s = setup("Animar, Soul of Elements", ["Yavimaya, Cradle of Growth", "Windswept Heath", "Scalding Tarn", "Steam Vents", "Volcanic Island", "Stomping Ground", "Phyrexian Revoker", "Elvish Visionary", "Island", "Mountain"], "Forest");
    for (const n of ["Yavimaya, Cradle of Growth", "Windswept Heath", "Scalding Tarn"]) put(s, n, "battlefield");
    for (const n of ["Phyrexian Revoker", "Elvish Visionary"]) put(s, n, "hand");
    s = main1(s);
    expect(casts(s)[0]).toBe("Animar, Soul of Elements");
    const names = s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === 0).map((c) => c.name);
    expect(names).not.toContain("Windswept Heath");
    expect(names).not.toContain("Scalding Tarn");
  }, 60_000);

  it("Fetchland : va chercher la couleur qui manque au commandant (Mountain plutôt qu'une Forêt de plus)", () => {
    let s = setup("Animar, Soul of Elements", ["Wooded Foothills", "Tropical Island", "Mountain"], "Forest");
    for (const n of ["Wooded Foothills", "Tropical Island", "Forest"]) put(s, n, "battlefield");
    s = main1(s);
    const names = s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === 0).map((c) => c.name);
    expect(names).toContain("Mountain");
    expect(casts(s)[0]).toBe("Animar, Soul of Elements");
  }, 60_000);
});
