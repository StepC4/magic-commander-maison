// IA : Tezzeret the Seeker sert surtout de tuteur (−X), le +1 n'est qu'un pis-aller, et il s'active après le reste du tour.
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
const SAI = "Sai, Master Thopterist";
const TEZ = "Tezzeret the Seeker";

/** Partie à 4 joueurs, phase principale 1 d'Alice (deck Sai), mains et champ de bataille vidés. */
function table(extra: string[], seed = 7): GameState {
  const deck = { name: "Sai", commanders: [SAI], cards: [{ name: "Island", count: 30 }, ...extra.map((name) => ({ name, count: 1 }))] };
  const list = [{ name: "Alice", deck, ai: true }, ...Array.from({ length: 3 }, (_, i) => ({ name: `Bob${i}`, deck: foeDeck, ai: true }))];
  let s = createGame(cards, list, "multi", seed);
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

function put(s: GameState, name: string, to: "hand" | "battlefield", counters: Record<string, number> = {}): string {
  const inst = Object.values(s.cards).find((c) => c.owner === 0 && c.name === name && c.zone !== "battlefield" && c.zone !== to)!;
  expect(inst, name).toBeTruthy();
  const p = s.players[0];
  for (const z of [p.library, p.hand, p.graveyard, p.exile, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = 0;
  inst.tapped = false;
  inst.counters = { ...counters };
  if (to === "hand") p.hand.push(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function aiPlay(s: GameState, until: (s: GameState) => boolean, max = 60, budgetMs = 150): GameState {
  for (let k = 0; k < max && !until(s) && s.winner === null; k++) {
    const who = whoMustAct(s)!;
    const actions = aiDecide(cards, s, who, { budgetMs });
    expect(actions.length).toBeGreaterThan(0);
    s = run(s, actions);
  }
  if (process.env.DEBUG_LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
  return s;
}

/** Jusqu'à la fin du tour d'Alice. */
const endOfTurn = (t: GameState) => t.activePlayer !== 0;
const zone = (s: GameState, name: string) => Object.values(s.cards).find((c) => c.owner === 0 && c.name === name)!.zone;

/** Lignes du journal du tour en cours d'Alice. */
const turnLog = (start: GameState, end: GameState) => end.log.filter((l) => l.turn === start.turn).map((l) => l.text);
const PLUS = "Tezzeret the Seeker : +1";
const MINUS = "Tezzeret the Seeker : −X";

describe("IA : Tezzeret the Seeker", () => {
  it("joue ses sorts d'abord, puis −X (pas de +1) pour un artefact utile", () => {
    const s = table([TEZ, "Steel Overseer", "Sword of Fire and Ice", "Sol Ring", "Memnite"]);
    for (let i = 0; i < 3; i++) put(s, "Island", "battlefield");
    const tez = put(s, TEZ, "battlefield", { loyalty: 4 });
    put(s, "Steel Overseer", "hand");
    const end = aiPlay(s, endOfTurn);
    const log = turnLog(s, end);
    const used = log.findIndex((l) => l.includes(MINUS));
    expect(used).toBeGreaterThan(-1);
    expect(log.some((l) => l.includes(PLUS))).toBe(false);
    // Un sort lancé avant Tezzeret.
    expect(log.findIndex((l) => l.includes("lance"))).toBeLessThan(used);
    expect(end.cards[tez].zone).toBe("battlefield");
  }, 60_000);

  it("va chercher tout de suite la pièce qui complète un combo (Grindstone avec Painter's Servant)", () => {
    const s = table([TEZ, "Painter's Servant", "Grindstone", "Sol Ring", "Sword of Fire and Ice"]);
    for (let i = 0; i < 4; i++) put(s, "Island", "battlefield");
    put(s, TEZ, "battlefield", { loyalty: 3 });
    const painter = put(s, "Painter's Servant", "battlefield");
    s.cards[painter].chosenColor = "U";
    const end = aiPlay(s, endOfTurn);
    expect(zone(end, "Grindstone")).not.toBe("library");
    expect(turnLog(s, end).findIndex((l) => l.includes(MINUS))).toBe(1);
  }, 60_000);

  it("loyauté 1 et rien d'utile à portée : +1, après le reste", () => {
    const s = table([TEZ, "Sword of Fire and Ice", "Ensnaring Bridge", "Steel Overseer"]);
    for (let i = 0; i < 3; i++) put(s, "Island", "battlefield");
    const tez = put(s, TEZ, "battlefield", { loyalty: 1 });
    const end = aiPlay(s, endOfTurn);
    const log = turnLog(s, end);
    expect(log.findIndex((l) => l.includes("lance"))).toBeLessThan(log.findIndex((l) => l.includes(PLUS)));
    expect(end.cards[tez].counters.loyalty).toBe(2);
  }, 60_000);

  it("face à de grosses créatures : va chercher Ensnaring Bridge", () => {
    const s = table([TEZ, "Sword of Fire and Ice", "Ensnaring Bridge", "Sol Ring", "Memnite", "Meekstone"]);
    for (let i = 0; i < 3; i++) put(s, "Island", "battlefield");
    put(s, TEZ, "battlefield", { loyalty: 4 });
    for (let q = 1; q <= 3; q++) {
      const b = Object.values(s.cards).find((c) => c.owner === q && c.name === "Bristly Bill, Spine Sower")!;
      s.players[q].command = s.players[q].command.filter((i) => i !== b.iid);
      b.zone = "battlefield";
      b.sick = false;
      b.counters = { "+1/+1": 6 };
      s.battlefield.push(b.iid);
    }
    const end = aiPlay(s, endOfTurn);
    expect(zone(end, "Ensnaring Bridge")).toBe("battlefield");
  }, 60_000);
});
