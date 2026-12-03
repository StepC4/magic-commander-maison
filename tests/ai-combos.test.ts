// L'IA trouve les combos des decks de Stéphane (decks personnels de l'application).
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, keepHand } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foeDeck = { name: "Adversaire", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };

/**
 * Partie à deux, phase principale d'Alice (joueur 0), mains et champ de bataille vidés.
 * `extra` : cartes du deck d'Alice (une de chaque), en plus de 30 terrains `land`.
 */
export function table(commander: string, extra: string[], land = "Island", seed = 7): GameState {
  const deck = { name: "Combo", commanders: [commander], cards: [{ name: land, count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  let s = createGame(cards, [{ name: "Alice", deck, ai: true }, { name: "Bob", deck: foeDeck, ai: true }], "duel", seed);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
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

/** Met une carte d'Alice (bibliothèque, zone de commandement…) dans la main ou en jeu. */
export function put(s: GameState, name: string, to: "hand" | "battlefield" | "graveyard", player = 0): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  inst.tapped = false;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 300, budgetMs = 400): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  // DEBUG_LOG=1 : affiche le journal de la partie.
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

describe("IA : Jhoira, Ageless Innovator", () => {
  it("accumule des marqueurs d'ingéniosité puis pose son gros artefact gratuitement", () => {
    let s = table("Jhoira, Ageless Innovator", ["Wurmcoil Engine"]);
    const jhoira = put(s, "Jhoira, Ageless Innovator", "battlefield");
    const wurm = put(s, "Wurmcoil Engine", "hand");
    put(s, "Island", "battlefield");
    const t0 = s.turn;
    s = aiPlay(s, (t) => t.turn > t0 + 6 || t.cards[wurm].zone === "battlefield", 600, 150);
    expect(s.cards[jhoira].counters.ingenuity ?? 0).toBeGreaterThanOrEqual(6);
    expect(s.cards[wurm].zone).toBe("battlefield");
  }, 120_000);
});

describe("IA : Animar", () => {
  it("lance Animar avant une grosse créature (Animar est le moteur du deck)", () => {
    // Situation d'une partie contre Bristly Bill : l'IA lançait Ancestral Statue (qui renvoyait Survival of the Fittest) au lieu d'Animar.
    let s = table("Animar, Soul of Elements", ["Ancestral Statue", "Copperline Gorge", "Taiga", "Hinterland Harbor", "Fyndhorn Elves", "Survival of the Fittest"], "Forest");
    for (const n of ["Copperline Gorge", "Taiga", "Hinterland Harbor", "Fyndhorn Elves", "Survival of the Fittest"]) put(s, n, "battlefield");
    put(s, "Ancestral Statue", "hand");
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    s = aiPlay(s, (t) => t.step !== "main1", 60, 1500);
    expect(s.cards[animar].zone).toBe("battlefield");
    expect(s.log.find((l) => l.text.includes(" lance "))?.text).toContain("Animar");
  }, 60_000);

  it("mulligan : garde une main qui donne les trois couleurs d'Animar, refait une main sans bleu", () => {
    const hand = (names: string[]) => {
      const s = table("Animar, Soul of Elements", ["Volcanic Island", "Taiga", "Llanowar Elves", "Wood Elves", "Coiling Oracle", "Mulldrifter"], "Forest");
      s.players[0].mulligans = 0;
      for (const n of names) put(s, n, "hand");
      return keepHand(cards, s, 0);
    };
    expect(hand(["Forest", "Volcanic Island", "Llanowar Elves", "Wood Elves", "Coiling Oracle", "Mulldrifter", "Forest"])).toBe(true);
    expect(hand(["Forest", "Taiga", "Forest", "Llanowar Elves", "Wood Elves", "Coiling Oracle", "Mulldrifter"])).toBe(false);
  });

  it("Animar au tour 2 : Forêt et Birds of Paradise au tour 1, puis Volcanic Island et Animar", () => {
    let s = table("Animar, Soul of Elements", ["Volcanic Island", "Birds of Paradise", "Wood Elves", "Mulldrifter"], "Forest");
    s.players[0].landsPlayed = 0;
    for (const n of ["Forest", "Volcanic Island", "Birds of Paradise", "Wood Elves", "Mulldrifter"]) put(s, n, "hand");
    const animar = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Animar, Soul of Elements")!.iid;
    const t0 = s.turn;
    s = aiPlay(s, (t) => t.turn > t0 + 2 || t.cards[animar].zone === "battlefield", 400, 400);
    expect(s.cards[animar].zone).toBe("battlefield");
    expect(s.turn).toBe(t0 + 2);
  }, 60_000);

  it("joue le terrain qui donne la couleur manquante du commandant (Ketria Triome plutôt que Taiga)", () => {
    const s = table("Animar, Soul of Elements", ["Ketria Triome", "Taiga", "Copperline Gorge", "Fyndhorn Elves"], "Forest");
    s.players[0].landsPlayed = 0;
    put(s, "Copperline Gorge", "battlefield");
    put(s, "Fyndhorn Elves", "battlefield");
    const triome = put(s, "Ketria Triome", "hand");
    put(s, "Taiga", "hand");
    const [a] = aiDecide(cards, s, 0, { budgetMs: 400 });
    expect(a).toMatchObject({ type: "playLand", iid: triome });
  }, 60_000);
});

describe("IA : chercher la pièce de combo qui manque", () => {
  it("Imperial Recruiter va chercher Pestermite quand Kiki-Jiki est en jeu", () => {
    let s = table("Animar, Soul of Elements", ["Kiki-Jiki, Mirror Breaker", "Imperial Recruiter", "Pestermite", "Glen Elendra Archmage", "Gilded Drake"], "Mountain");
    put(s, "Kiki-Jiki, Mirror Breaker", "battlefield");
    const recruiter = put(s, "Imperial Recruiter", "hand");
    const pestermite = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Pestermite")!.iid;
    for (let i = 0; i < 3; i++) put(s, "Mountain", "battlefield");
    s = aiPlay(s, (t) => t.cards[recruiter].zone === "battlefield" && !t.pending && !t.stack.length, 100, 300);
    expect(s.cards[pestermite].zone).toBe("hand");
  }, 60_000);

  it("Survival of the Fittest : défausse une autre créature et va chercher la pièce manquante", () => {
    let s = table("Animar, Soul of Elements", ["Survival of the Fittest", "Kiki-Jiki, Mirror Breaker", "Deceiver Exarch", "Glen Elendra Archmage", "Wood Elves"], "Forest");
    put(s, "Survival of the Fittest", "battlefield");
    const kiki = put(s, "Kiki-Jiki, Mirror Breaker", "hand");
    const elves = put(s, "Wood Elves", "hand");
    const exarch = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Deceiver Exarch")!.iid;
    put(s, "Forest", "battlefield");
    s = aiPlay(s, (t) => t.step !== "main1", 100, 300);
    expect(s.cards[kiki].zone).toBe("hand");
    expect(s.cards[elves].zone).toBe("graveyard");
    expect(s.cards[exarch].zone).toBe("hand");
  }, 60_000);
});

describe("IA : combos des decks personnels", () => {
  it("Painter's Servant + Grindstone : meule toute la bibliothèque adverse", () => {
    let s = table("Sai, Master Thopterist", ["Painter's Servant", "Grindstone"]);
    const painter = put(s, "Painter's Servant", "battlefield");
    s.cards[painter].chosenColor = "U";
    put(s, "Grindstone", "battlefield");
    for (let i = 0; i < 6; i++) put(s, "Island", "battlefield");
    s = aiPlay(s, (t) => t.turn > s.turn + 1);
    expect(s.players[1].library.length).toBe(0);
  }, 60_000);

  it("Kiki-Jiki + Pestermite : armée infinie de copies", () => {
    let s = table("Animar, Soul of Elements", ["Kiki-Jiki, Mirror Breaker", "Pestermite", "Island"], "Mountain");
    put(s, "Kiki-Jiki, Mirror Breaker", "battlefield");
    put(s, "Pestermite", "hand");
    for (let i = 0; i < 3; i++) put(s, "Mountain", "battlefield");
    put(s, "Island", "battlefield");
    s = aiPlay(s, (t) => t.turn > s.turn);
    expect(s.winner).toBe(0);
  }, 60_000);

  it("Aluren + Shrieking Drake + Purphoros : relance le Drake en boucle jusqu'à tuer l'adversaire", () => {
    let s = table("Animar, Soul of Elements", ["Aluren", "Shrieking Drake", "Purphoros, God of the Forge"]);
    put(s, "Aluren", "battlefield");
    put(s, "Purphoros, God of the Forge", "battlefield");
    put(s, "Shrieking Drake", "hand");
    put(s, "Island", "battlefield");
    s = aiPlay(s, (t) => t.turn > s.turn);
    expect(s.winner).toBe(0);
  }, 60_000);
});
