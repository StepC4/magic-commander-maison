// IA : le deck Morophon (Slivers) — choix du type et combo de drain avec Sliver Queen.
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { Action, GameState } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);
const run = (s: GameState, actions: Action[]) => actions.reduce(act, s);

const foeDeck = { name: "Adversaire", commanders: ["Bristly Bill, Spine Sower"], cards: [{ name: "Forest", count: 60 }] };

/** Partie à `players` joueurs, phase principale d'Alice, mains et champ de bataille vidés. */
function table(extra: string[], players = 2, seed = 7): GameState {
  const deck = { name: "Slivers", commanders: ["Morophon, the Boundless"], cards: [{ name: "Island", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  const list = [{ name: "Alice", deck, ai: true }, ...Array.from({ length: players - 1 }, (_, i) => ({ name: `Bob${i}`, deck: foeDeck, ai: true }))];
  let s = createGame(cards, list, players > 2 ? "multi" : "duel", seed);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 120;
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

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 300, budgetMs = 400): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

const SLIVERS = ["Basal Sliver", "Sliver Queen", "Lavabelly Sliver", "Gemhide Sliver", "Winged Sliver", "Might Sliver", "Sinew Sliver", "Heart Sliver"];

describe("IA : Morophon et les Slivers", () => {
  it("choisit Sliver (et non Shapeshifter, le type de Morophon lui-même)", () => {
    let s = table([...SLIVERS, "Realmwalker", "Changeling Outcast"]);
    for (let i = 0; i < 7; i++) put(s, "Island", "battlefield");
    const m = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Morophon, the Boundless")!;
    s = aiPlay(s, (t) => t.cards[m.iid].zone === "battlefield" && !t.pending, 50, 500);
    expect(s.cards[m.iid].chosenType).toBe("Sliver");
  }, 60_000);

  const combo = (extra: string[], enabler: string, players: number) => {
    let s = table([...SLIVERS, "Mana Echoes"], players);
    s.cards[put(s, "Morophon, the Boundless", "battlefield")].chosenType = "Sliver";
    for (let i = 0; i < 8; i++) put(s, "Island", "battlefield");
    put(s, "Sliver Queen", "battlefield");
    put(s, enabler, "battlefield");
    for (const n of extra) put(s, n, "hand");
    const t0 = s.turn;
    return aiPlay(s, (t) => t.turn > t0 || t.winner !== null, 1500, 500);
  };

  it("Sliver Queen + Basal Sliver + Lavabelly Sliver : tue l'adversaire dans le tour", () => {
    const s = combo(["Lavabelly Sliver"], "Basal Sliver", 2);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("Sliver Queen + Mana Echoes + Lavabelly Sliver : tue l'adversaire dans le tour", () => {
    const s = combo(["Lavabelly Sliver"], "Mana Echoes", 2);
    expect(s.winner).toBe(0);
  }, 120_000);

  it("à quatre joueurs : le combo tue les trois adversaires", () => {
    const s = combo(["Lavabelly Sliver"], "Basal Sliver", 4);
    expect(s.winner).toBe(0);
  }, 240_000);
});

describe("IA : Morophon, tutorat et parties", () => {
  it("Sliver Overlord va chercher la pièce de combo qui manque (Lavabelly Sliver)", () => {
    let s = table([...SLIVERS, "Sliver Overlord"]);
    s.cards[put(s, "Morophon, the Boundless", "battlefield")].chosenType = "Sliver";
    for (let i = 0; i < 8; i++) put(s, "Island", "battlefield");
    put(s, "Sliver Queen", "battlefield");
    put(s, "Basal Sliver", "battlefield");
    put(s, "Sliver Overlord", "battlefield");
    // Créatures arrivées ce tour-ci : pas d'attaque mortelle possible (sinon l'IA gagne tout de suite au combat).
    for (const c of Object.values(s.cards)) if (c.zone === "battlefield" && c.controller === 0) c.sick = true;
    const lava = Object.values(s.cards).find((c) => c.owner === 0 && c.name === "Lavabelly Sliver")!.iid;
    const t0 = s.turn;
    s = aiPlay(s, (t) => t.turn > t0 || t.winner !== null || t.cards[lava].zone === "hand", 200, 500);
    expect(["hand", "battlefield"]).toContain(s.cards[lava].zone);
  }, 120_000);
});
