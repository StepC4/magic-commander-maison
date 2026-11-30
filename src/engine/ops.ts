// Opérations de base sur l'état : déplacer des cartes, piocher, infliger des blessures…
// Elles modifient l'état passé en paramètre (le moteur travaille sur une copie).
import type { CardDb } from "../shared/cards.ts";
import { cardData, hasKeyword, isCreature, isPlaneswalker } from "./characteristics.ts";
import type { CardInstance, GameState, Player, Target, ZoneName } from "./types.ts";

export function log(state: GameState, text: string, manual = false) {
  state.log.push({ turn: state.turn, text, ...(manual ? { manual } : {}) });
}

/** Générateur pseudo-aléatoire déterministe (mulberry32) : même graine, même partie. */
export function random(state: GameState): number {
  let t = (state.rng += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function shuffle(state: GameState, list: string[]) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random(state) * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
}

export function playerName(state: GameState, id: number): string {
  return state.players[id].name;
}

function zoneList(state: GameState, inst: CardInstance): string[] | null {
  const p = state.players[inst.owner];
  switch (inst.zone) {
    case "battlefield":
      return state.battlefield;
    case "library":
      return p.library;
    case "hand":
      return p.hand;
    case "graveyard":
      return p.graveyard;
    case "exile":
      return p.exile;
    case "command":
      return p.command;
    case "stack":
      return null;
  }
}

/**
 * Déplace une carte. Un commandant qui irait au cimetière ou en exil
 * retourne dans la zone de commandement (choix par défaut du propriétaire).
 */
export function moveCard(state: GameState, iid: string, to: ZoneName, position: "top" | "bottom" = "top") {
  const inst = state.cards[iid];
  const from = zoneList(state, inst);
  if (from) {
    const i = from.indexOf(iid);
    if (i >= 0) from.splice(i, 1);
  }
  if (inst.zone === "stack") state.stack = state.stack.filter((s) => s.iid !== iid);

  if (inst.isCommander && (to === "graveyard" || to === "exile")) to = "command";

  // Une carte qui change de zone redevient un nouvel objet.
  inst.tapped = false;
  inst.damage = 0;
  inst.deathtouched = false;
  inst.counters = {};
  inst.boost = [0, 0];
  inst.sick = true;
  inst.controller = inst.owner;

  if (inst.isToken && to !== "battlefield") {
    delete state.cards[iid];
    return;
  }

  inst.zone = to;
  const p = state.players[inst.owner];
  const dest = to === "battlefield" ? state.battlefield : to === "stack" ? null : p[to];
  if (!dest) return;
  if (to === "library" && position === "bottom") dest.push(iid);
  else if (to === "library") dest.unshift(iid);
  else dest.push(iid);
}

export function drawCards(state: GameState, player: number, n = 1) {
  const p = state.players[player];
  for (let i = 0; i < n; i++) {
    const top = p.library[0];
    if (!top) {
      p.drewFromEmpty = true;
      return;
    }
    moveCard(state, top, "hand");
  }
}

export function gainLife(state: GameState, player: number, amount: number) {
  state.players[player].life += amount;
}

export function loseLife(state: GameState, player: number, amount: number) {
  state.players[player].life -= amount;
}

/** Inflige des blessures d'une source à une cible (joueur, créature ou planeswalker). */
export function dealDamage(state: GameState, db: CardDb, source: CardInstance | null, target: Target, amount: number, combat = false) {
  if (amount <= 0) return;
  const lifelink = source ? source.zone === "battlefield" && hasKeyword(db, source, "Lifelink") : false;
  const deathtouch = source ? hasKeyword(db, source, "Deathtouch") : false;

  if (target.kind === "player") {
    const victim = state.players[target.player];
    if (source && hasKeyword(db, source, "Infect")) victim.poison += amount;
    else victim.life -= amount;
    if (combat && source?.isCommander) {
      victim.commanderDamage[source.iid] = (victim.commanderDamage[source.iid] ?? 0) + amount;
    }
  } else {
    const inst = state.cards[target.iid];
    if (!inst || inst.zone !== "battlefield") return;
    const card = cardData(db, inst);
    if (isCreature(card)) {
      if (source && hasKeyword(db, source, "Infect")) inst.counters["-1/-1"] = (inst.counters["-1/-1"] ?? 0) + amount;
      else inst.damage += amount;
      if (deathtouch) inst.deathtouched = true;
    } else if (isPlaneswalker(card)) {
      inst.counters.loyalty = (inst.counters.loyalty ?? 0) - amount;
    }
  }
  if (lifelink && source) gainLife(state, source.controller, amount);
}

export function destroy(state: GameState, db: CardDb, iid: string): boolean {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return false;
  if (hasKeyword(db, inst, "Indestructible")) return false;
  moveCard(state, iid, "graveyard");
  return true;
}

export function livingPlayers(state: GameState): Player[] {
  return state.players.filter((p) => !p.lost);
}

/** Joueur suivant encore en vie, dans l'ordre du tour. */
export function nextPlayer(state: GameState, from: number): number {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const id = (from + i) % n;
    if (!state.players[id].lost) return id;
  }
  return from;
}

export function describeTarget(state: GameState, t: Target): string {
  return t.kind === "player" ? playerName(state, t.player) : (state.cards[t.iid]?.name ?? "?");
}
