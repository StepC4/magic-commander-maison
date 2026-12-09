// L'IA d'Animar joue ses combos gagnants en partie à 4 (deck « Animariacristina » de Stéphane).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const COMBO_CARDS = [
  "Kiki-Jiki, Mirror Breaker", "Pestermite", "Deceiver Exarch", "Ancestral Statue", "Walking Ballista", "Purphoros, God of the Forge",
  "Aluren", "Shrieking Drake", "Trinket Mage", "Worldly Tutor", "Painter's Servant",
  "Fyndhorn Elves", "Llanowar Elves", "Wood Elves", "Mulldrifter", "Fauna Shaman", "Survival of the Fittest", "Taiga", "Volcanic Island", "Steam Vents",
];
const foe = (commander: string, creature: string) => ({ name: commander, commanders: [commander], cards: [{ name: "Forest", count: 50 }, { name: creature, count: 1 }] });

/** Partie à 4 : Alice (Animar) contre trois adversaires qui ont chacun une créature en jeu ; phase principale d'Alice. */
function table4(): GameState {
  const animar = { name: "Animar", commanders: ["Animar, Soul of Elements"], cards: [{ name: "Forest", count: 30 }, { name: "Mountain", count: 10 }, { name: "Island", count: 10 }, ...COMBO_CARDS.map((name) => ({ name, count: 1 }))] };
  const decks = [animar, foe("Bristly Bill, Spine Sower", "Llanowar Elves"), foe("Bristly Bill, Spine Sower", "Wood Elves"), foe("Bristly Bill, Spine Sower", "Fyndhorn Elves")];
  let s = createGame(cards, decks.map((deck, i) => ({ name: ["Alice", "Bob", "Carla", "Denis"][i], deck, ai: true })), "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) for (const a of aiDecide(cards, s, s.pending.player, { budgetMs: 20 })) s = act(s, a);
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
  // Chaque adversaire a un bloqueur.
  for (const [pl, name] of [[1, "Llanowar Elves"], [2, "Wood Elves"], [3, "Fyndhorn Elves"]] as const) put(s, name, "battlefield", pl);
  return s;
}

function put(s: GameState, name: string, to: "hand" | "battlefield", player = 0): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

/** L'IA joue (tous les sièges) jusqu'à la fin du tour d'Alice ou de la partie. */
function playTurn(s: GameState, budgetMs = 400): GameState {
  const t0 = s.turn;
  for (let k = 0; k < 2000 && s.winner === null && s.turn === t0; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    for (const a of actions) s = act(s, a);
  }
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

describe("IA Animar : combos gagnants à 4 joueurs", () => {
  it("Kiki-Jiki + Pestermite : crée assez de copies pour tuer les trois adversaires au lieu d'attaquer avec Kiki-Jiki", () => {
    let s = table4();
    for (const n of ["Kiki-Jiki, Mirror Breaker", "Pestermite", "Taiga", "Volcanic Island"]) put(s, n, "battlefield");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Kiki-Jiki + Deceiver Exarch : même combo", () => {
    let s = table4();
    for (const n of ["Kiki-Jiki, Mirror Breaker", "Deceiver Exarch", "Taiga"]) put(s, n, "battlefield");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Animar + Ancestral Statue + Walking Ballista : boucle de marqueurs puis Ballista avec un X énorme", () => {
    let s = table4();
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    put(s, "Animar, Soul of Elements", "battlefield");
    s.cards[animar].counters["+1/+1"] = 3;
    for (const n of ["Taiga", "Volcanic Island"]) put(s, n, "battlefield");
    put(s, "Ancestral Statue", "hand");
    put(s, "Walking Ballista", "hand");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Animar + Ancestral Statue + Purphoros : la boucle tue directement", () => {
    let s = table4();
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    put(s, "Animar, Soul of Elements", "battlefield");
    s.cards[animar].counters["+1/+1"] = 4;
    put(s, "Purphoros, God of the Forge", "battlefield");
    put(s, "Ancestral Statue", "hand");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Aluren + Shrieking Drake + Animar : la boucle du Drake remplit Animar, puis Walking Ballista", () => {
    let s = table4();
    put(s, "Animar, Soul of Elements", "battlefield");
    for (const n of ["Aluren", "Taiga", "Volcanic Island"]) put(s, n, "battlefield");
    put(s, "Shrieking Drake", "hand");
    put(s, "Walking Ballista", "hand");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Kiki-Jiki en main, Pestermite en jeu : lance Kiki-Jiki (célérité) et gagne dans le tour", () => {
    let s = table4();
    for (const n of ["Pestermite", "Taiga", "Volcanic Island", "Steam Vents"]) put(s, n, "battlefield");
    put(s, "Mountain", "battlefield");
    put(s, "Mountain", "battlefield");
    put(s, "Kiki-Jiki, Mirror Breaker", "hand");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Trinket Mage va chercher Walking Ballista quand Animar et la Statue sont prêts", () => {
    let s = table4();
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    put(s, "Animar, Soul of Elements", "battlefield");
    s.cards[animar].counters["+1/+1"] = 3;
    for (const n of ["Taiga", "Volcanic Island"]) put(s, n, "battlefield");
    put(s, "Ancestral Statue", "hand");
    put(s, "Trinket Mage", "hand");
    s = playTurn(s);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Painter's Servant sur blanc : Animar devient imblocable et tue un joueur aux blessures de commandant", () => {
    let s = table4();
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    put(s, "Animar, Soul of Elements", "battlefield");
    s.cards[animar].counters["+1/+1"] = 20;
    put(s, "Taiga", "battlefield");
    const painter = put(s, "Painter's Servant", "hand");
    s = playTurn(s);
    expect(s.cards[painter].chosenColor).toBe("W");
    expect(s.players.filter((p) => p.lost).length).toBe(1);
  }, 120_000);

  // 0.2.44 : l'IA lançait Mulldrifter avant Fauna Shaman, puis n'avait plus que Walking Ballista à défausser.
  for (const tutor of ["Fauna Shaman", "Survival of the Fittest"])
    it(`${tutor} cherche la Statue en défaussant une créature qui n'est pas une pièce du combo`, () => {
      let s = table4();
      const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
      put(s, "Animar, Soul of Elements", "battlefield");
      s.cards[animar].counters["+1/+1"] = 3;
      for (const n of ["Taiga", "Volcanic Island", tutor]) put(s, n, "battlefield");
      put(s, "Forest", "battlefield");
      put(s, "Walking Ballista", "hand");
      put(s, "Mulldrifter", "hand");
      s = playTurn(s);
      expect(s.winner).toBe(0);
    }, 120_000);
});
