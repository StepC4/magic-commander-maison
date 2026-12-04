import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import { lookupCard, type CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { activatedAbilities, altModes, applyAction, canCastNow, cantBeCountered, createGame } from "../src/engine/game.ts";
import { cardData, power, toughness } from "../src/engine/characteristics.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";
import "../src/engine/cards/index.ts";
import { dealDamage } from "../src/engine/ops.ts";
import { aiDecide, redStorageTaps } from "../src/engine/ai.ts";
import type { Action, GameState, Step } from "../src/engine/types.ts";

const cards = db as unknown as CardDb;
const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const DECK = parseDeckList(readFileSync(new URL("../data/decks/electro-assaulting-battery.txt", import.meta.url), "utf8"));
const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => n !== "Mountain");
const me = { name: "Me", commanders: ["Electro, Assaulting Battery"], cards: [{ name: "Mountain", count: 19 }, ...NAMES.map((name) => ({ name, count: 1 }))] };
const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, { name: "Goldspan Dragon", count: 1 }, { name: "Lightning Bolt", count: 1 }, { name: "Llanowar Elves", count: 1 }, { name: "Sol Ring", count: 1 }] };

function ready(players = 2): GameState {
  const setups = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
  let s = createGame(cards, setups, "multi", 11);
  while (s.pending?.kind === "mulligan") s = act(s, { type: "keep", player: s.pending.player });
  let guard = 80;
  while ((s.activePlayer !== 0 || s.step !== "main1") && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "discard") s = act(s, { type: "discard", player: s.pending.player, iids: s.players[s.pending.player].hand.slice(0, s.pending.count) });
    else s = act(s, { type: "pass", player: s.priority });
  }
  for (const p of s.players) {
    for (const iid of [...p.hand]) {
      p.hand.splice(p.hand.indexOf(iid), 1);
      p.library.push(iid);
      s.cards[iid].zone = "library";
    }
  }
  return s;
}

function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library"): string {
  const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command"].includes(c.zone))!;
  const p = s.players[player];
  for (const z of [p.library, p.hand, p.command]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
  inst.zone = to;
  inst.controller = player;
  if (to === "hand") p.hand.push(inst.iid);
  else if (to === "graveyard") p.graveyard.push(inst.iid);
  else if (to === "library") p.library.unshift(inst.iid);
  else {
    inst.sick = false;
    s.battlefield.push(inst.iid);
  }
  return inst.iid;
}

function resolveAll(s: GameState): GameState {
  let guard = 60;
  while (s.stack.length && !s.pending && guard-- > 0) s = act(s, { type: "pass", player: s.priority });
  return s;
}

function advanceTo(s: GameState, player: number, step: Step): GameState {
  let guard = 200;
  while (!(s.activePlayer === player && s.step === step && !s.stack.length) && guard-- > 0) {
    if (s.pending?.kind === "declareAttackers") s = act(s, { type: "declareAttackers", player: s.pending.player, attacks: [] });
    else if (s.pending?.kind === "declareBlockers") s = act(s, { type: "declareBlockers", player: s.pending.player, blocks: [] });
    else if (s.pending) return s;
    else s = act(s, { type: "pass", player: s.priority });
  }
  return s;
}


describe("IA du deck Electro", () => {
  it("engage ses Montagnes inutilisées à l'étape de fin pour garder le mana rouge", () => {
    let s = ready();
    take(s, 0, "Electro, Assaulting Battery", "battlefield");
    const mountains = [0, 1, 2].map(() => take(s, 0, "Mountain", "battlefield"));
    const knoll = take(s, 0, "Spinerock Knoll", "battlefield");
    s = advanceTo(s, 0, "end");
    expect(s.priority).toBe(0);
    const taps = redStorageTaps(cards, s, 0);
    expect(taps.map((a) => (a as { iid: string }).iid).sort()).toEqual([...mountains].sort());
    const actions = aiDecide(cards, s, 0, { budgetMs: 200 });
    for (const a of actions) s = act(s, a);
    expect(s.players[0].manaPool.R).toBe(3);
    expect(s.cards[knoll].tapped).toBe(false);
    // Le mana reste pendant le tour adverse.
    s = advanceTo(s, 1, "main1");
    expect(s.players[0].manaPool.R).toBe(3);
  });

  it("dépense le mana stocké sur un gros Banefire pour achever un adversaire", () => {
    let s = ready();
    take(s, 0, "Electro, Assaulting Battery", "battlefield");
    const banefire = take(s, 0, "Banefire", "hand");
    s.players[0].manaPool.R = 9;
    s.players[1].life = 8;
    const actions = aiDecide(cards, s, 0, { budgetMs: 400 });
    const cast = actions.find((a) => a.type === "cast") as { iid: string; x?: number; targets?: { kind: string; player?: number }[] } | undefined;
    expect(cast?.iid).toBe(banefire);
    expect(cast?.x).toBeGreaterThanOrEqual(8);
    expect(cast?.targets?.[0]).toEqual({ kind: "player", player: 1 });
  });

  it("quand Electro meurt, paie tout le mana stocké pour blesser un adversaire", () => {
    let s = ready();
    const electro = take(s, 0, "Electro, Assaulting Battery", "battlefield");
    s.players[0].manaPool.R = 6;
    dealDamage(s, cards, null, { kind: "card", iid: electro }, 5);
    s = act(s, { type: "pass", player: s.priority });
    let guard = 20;
    while (guard-- > 0 && s.players[1].life === 40 && (s.pending || s.stack.length)) {
      const who = s.pending ? s.pending.player : s.priority;
      for (const a of aiDecide(cards, s, who, { budgetMs: 200 })) s = act(s, a);
    }
    expect(s.players[1].life).toBe(34);
  });

  it("sans Electro ni Ashling, rien à stocker", () => {
    const s = ready();
    take(s, 0, "Mountain", "battlefield");
    expect(redStorageTaps(cards, s, 0)).toEqual([]);
  });
});
