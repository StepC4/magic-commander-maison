// Harnais de test commun aux decks : partie à 3 joueurs prête au tour 1 (main 1), cartes prises « par magie » dans une zone,
// choix par défaut et résolution de la pile.
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import db from "../../data/cards.json";
import { lookupCard, type CardDb } from "../../src/shared/cards.ts";
import { parseDeckList } from "../../src/shared/deckParser.ts";
import { activatedAbilities, applyAction, checkStateBased, createGame, manaOptions } from "../../src/engine/game.ts";
import { scriptFor } from "../../src/engine/cardScripts.ts";
import "../../src/engine/cards/index.ts";
import { abilityOf, flushTriggers, processEvents } from "../../src/engine/events.ts";
import { possibleTargets } from "../../src/engine/targets.ts";
import type { Action, GameState, Target } from "../../src/engine/types.ts";

export const cards = db as unknown as CardDb;
export const act = (s: GameState, a: Action) => applyAction(cards, s, a);

const BASICS = ["Plains", "Island", "Swamp", "Mountain", "Forest", "Snow-Covered Swamp", "Snow-Covered Forest"];

export function harness(file: string, commander: string, lands: string[] = ["Plains", "Island", "Swamp", "Mountain", "Forest"]) {
  const DECK = parseDeckList(readFileSync(new URL(`../../data/decks/${file}`, import.meta.url), "utf8"));
  const NAMES = [...new Set(DECK.main.map((c) => c.name))].filter((n) => !BASICS.includes(n));
  return { DECK, ...cardsHarness(NAMES, commander, lands) };
}

/** Même harnais, avec une liste de cartes choisie (cartes de plusieurs decks). */
export function cardsHarness(NAMES: string[], commander: string, lands: string[] = ["Plains", "Island", "Swamp", "Mountain", "Forest"]) {
  const me = { name: "Me", commanders: [commander], cards: [...lands.map((name) => ({ name, count: 12 })), ...NAMES.map((name) => ({ name, count: 1 }))] };
  const foe = { name: "Foe", commanders: ["The Ur-Dragon"], cards: [{ name: "Mountain", count: 40 }, ...["Goldspan Dragon", "Llanowar Elves", "Sol Ring", "Mind Stone", "Wurmcoil Engine"].map((name) => ({ name, count: 1 }))] };

  function ready(players = 3): GameState {
    const decks = [{ name: "Alice", deck: me }, { name: "Bob", deck: foe }, { name: "Carl", deck: foe }].slice(0, players);
    let s = createGame(cards, decks, players > 2 ? "multi" : "duel", 11);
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

  function take(s: GameState, player: number, name: string, to: "hand" | "battlefield" | "graveyard" | "library" | "exile"): string {
    const inst = Object.values(s.cards).find((c) => c.owner === player && c.name === name && ["library", "hand", "command", "graveyard", "exile"].includes(c.zone))!;
    if (!inst) throw new Error(`Carte introuvable : ${name}`);
    const p = s.players[player];
    for (const z of [p.library, p.hand, p.command, p.graveyard, p.exile]) if (z.includes(inst.iid)) z.splice(z.indexOf(inst.iid), 1);
    inst.zone = to;
    inst.controller = player;
    if (to === "hand") p.hand.push(inst.iid);
    else if (to === "graveyard") p.graveyard.push(inst.iid);
    else if (to === "exile") p.exile.push(inst.iid);
    else if (to === "library") p.library.unshift(inst.iid);
    else {
      inst.sick = false;
      s.battlefield.push(inst.iid);
      inst.enteredTurn = s.turn;
    }
    return inst.iid;
  }

  return { ready, take };
}

export function skipPending(s: GameState): GameState {
  const p = s.pending!;
  if (p.kind === "triggerTargets") {
    const specs = abilityOf(cards, s, p.item)?.targets ?? [];
    const targets = specs.map((spec) => possibleTargets(s, cards, spec, p.player, p.item.source).at(-1)).filter(Boolean) as Target[];
    return act(s, { type: "choose", player: p.player, targets });
  }
  if (p.kind === "spellTargets") return act(s, { type: "choose", player: p.player, targets: [] });
  if (p.kind === "declareAttackers") return act(s, { type: "declareAttackers", player: p.player, attacks: [] });
  if (p.kind === "declareBlockers") return act(s, { type: "declareBlockers", player: p.player, blocks: [] });
  if (p.kind === "discard") return act(s, { type: "discard", player: p.player, iids: s.players[p.player].hand.slice(0, p.count) });
  if (p.kind === "yesNo") return act(s, { type: "choose", player: p.player, yes: true });
  if (p.kind === "choosePermanents") return act(s, { type: "choose", player: p.player, iids: p.options.slice(0, p.min) });
  return act(s, { type: "choose", player: p.player, mode: 0 });
}

/** Traite les événements, répond aux choix par défaut (oui, premier choix) puis résout la pile. */
export function settle(s: GameState): GameState {
  checkStateBased(cards, s);
  processEvents(cards, s);
  flushTriggers(cards, s);
  let guard = 80;
  while ((s.pending || s.stack.length) && guard-- > 0) {
    if (s.pending) s = skipPending(s);
    else s = act(s, { type: "pass", player: s.priority });
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
  }
  return s;
}

/** Résout la pile jusqu'au prochain choix (sans y répondre). */
export function untilChoice(s: GameState): GameState {
  let guard = 80;
  while (s.stack.length && !s.pending && guard-- > 0) {
    s = act(s, { type: "pass", player: s.priority });
    checkStateBased(cards, s);
    processEvents(cards, s);
    flushTriggers(cards, s);
  }
  return s;
}

/** Répond au choix en cours avec ces permanents (ou ce mode / oui-non). */
export function answer(s: GameState, a: { iids?: string[]; mode?: number; yes?: boolean }): GameState {
  return act(s, { type: "choose", player: s.pending!.player, ...a } as Action);
}

export const ab = (s: GameState, iid: string, start: string) => activatedAbilities(cards, s, s.cards[iid]).findIndex((a) => a.label.startsWith(start));
export const onBf = (s: GameState, p: number) => s.battlefield.map((i) => s.cards[i]).filter((c) => c.controller === p);
export const named = (s: GameState, p: number, name: string) => onBf(s, p).filter((c) => c.name === name);
export const mana = (s: GameState, iid: string) => manaOptions(cards, s, s.cards[iid]).reduce((n, a) => n + a.amount, 0);

/** Toutes les cartes du deck ont leur texte entièrement géré (ou n'ont pas de texte). */
export function missingCards(names: string[]): string[] {
  return names.filter((name) => {
    const card = lookupCard(cards, name);
    return !card || (card.oracleText.trim() && !scriptFor(cards, card).complete);
  });
}

export function expectDeckCovered(DECK: ReturnType<typeof parseDeckList>, commander: string) {
  const total = [...DECK.main, ...DECK.commanders].reduce((n, c) => n + c.count, 0);
  expect(total).toBe(100);
  expect(DECK.commanders.map((c) => c.name)).toEqual([commander]);
  expect(missingCards([...DECK.main, ...DECK.commanders].map((c) => c.name))).toEqual([]);
}
