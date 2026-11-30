// Caractéristiques d'un exemplaire en jeu : force, endurance, types, mots-clés.
import { lookupCard, type Card, type CardDb } from "../shared/cards.ts";
import type { CardInstance, GameState } from "./types.ts";

export function cardData(db: CardDb, inst: CardInstance): Card {
  const card = lookupCard(db, inst.name);
  if (!card) throw new Error(`Carte inconnue : ${inst.name}`);
  return card;
}

export function frontType(card: Card): string {
  return card.typeLine.split(" // ")[0];
}

export function isType(card: Card, type: string): boolean {
  return frontType(card).includes(type);
}

export const isCreature = (c: Card) => isType(c, "Creature");
export const isLand = (c: Card) => isType(c, "Land");
export const isPlaneswalker = (c: Card) => isType(c, "Planeswalker");
export const isInstant = (c: Card) => isType(c, "Instant");
export const isSorcery = (c: Card) => isType(c, "Sorcery");
export const isPermanentCard = (c: Card) => !isInstant(c) && !isSorcery(c);
export const isLegendary = (c: Card) => isType(c, "Legendary");

function num(s: string | undefined): number {
  if (!s) return 0;
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? 0 : n;
}

export function power(db: CardDb, inst: CardInstance): number {
  const card = cardData(db, inst);
  const base = num(card.faces ? card.faces[0].power : card.power);
  return base + (inst.counters["+1/+1"] ?? 0) - (inst.counters["-1/-1"] ?? 0) + inst.boost[0];
}

export function toughness(db: CardDb, inst: CardInstance): number {
  const card = cardData(db, inst);
  const base = num(card.faces ? card.faces[0].toughness : card.toughness);
  return base + (inst.counters["+1/+1"] ?? 0) - (inst.counters["-1/-1"] ?? 0) + inst.boost[1];
}

export function hasKeyword(db: CardDb, inst: CardInstance, keyword: string): boolean {
  const card = cardData(db, inst);
  return card.keywords.some((k) => k.toLowerCase() === keyword.toLowerCase());
}

export function hasFlash(db: CardDb, inst: CardInstance): boolean {
  return hasKeyword(db, inst, "Flash");
}

export function canBlock(db: CardDb, blocker: CardInstance, attacker: CardInstance): boolean {
  if (blocker.tapped) return false;
  if (!isCreature(cardData(db, blocker))) return false;
  if (hasKeyword(db, attacker, "Flying") && !hasKeyword(db, blocker, "Flying") && !hasKeyword(db, blocker, "Reach")) return false;
  return true;
}

export function battlefieldOf(state: GameState, player: number): CardInstance[] {
  return state.battlefield.map((id) => state.cards[id]).filter((c) => c.controller === player);
}
