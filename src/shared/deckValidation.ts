import { BASIC_LANDS, lookupCard, type Card, type CardDb, type Color } from "./cards.ts";
import type { DeckEntry } from "./deckParser.ts";

export type Format = "duel" | "multi";

export const FORMAT_LABELS: Record<Format, string> = {
  duel: "Duel Commander (2 joueurs, 20 PV)",
  multi: "Commander multijoueur (3-4 joueurs, 40 PV)",
};

export const STARTING_LIFE: Record<Format, number> = { duel: 20, multi: 40 };

export interface Deck {
  id: string;
  name: string;
  format: Format;
  commanders: string[];
  cards: DeckEntry[];
  updatedAt: string;
}

export interface DeckProblem {
  level: "error" | "warning";
  message: string;
  card?: string;
}

export function deckSize(deck: Deck): number {
  return deck.commanders.length + deck.cards.reduce((n, e) => n + e.count, 0);
}

export function canBeCommander(card: Card): boolean {
  const front = card.typeLine.split(" // ")[0];
  if (front.includes("Legendary") && front.includes("Creature")) return true;
  // Un Arrière-plan (Background) est un second commandant possible, avec « Choose a Background ».
  if (front.includes("Legendary") && front.includes("Background")) return true;
  return /can be your commander/i.test(card.oracleText);
}

function allowsPair(a: Card, b: Card): boolean {
  const kw = (c: Card) => c.keywords.map((k) => k.toLowerCase());
  const has = (c: Card, k: string) => kw(c).includes(k);
  if (has(a, "partner") && has(b, "partner")) {
    // "Partner with X" : uniquement avec X
    const pw = (c: Card) => /Partner with ([^(\n]+)/.exec(c.oracleText)?.[1]?.trim();
    const pa = pw(a);
    const pb = pw(b);
    if (pa || pb) return pa === b.name && pb === a.name;
    return true;
  }
  if (has(a, "friends forever") && has(b, "friends forever")) return true;
  const background = (c: Card) => c.typeLine.includes("Background");
  const choose = (c: Card) => /Choose a Background/i.test(c.oracleText);
  if ((choose(a) && background(b)) || (choose(b) && background(a))) return true;
  return false;
}

function anyNumberAllowed(card: Card): boolean {
  return /A deck can have any number of cards named/i.test(card.oracleText);
}

export function commanderIdentity(db: CardDb, commanders: string[]): Set<Color> {
  const id = new Set<Color>();
  for (const name of commanders) for (const c of lookupCard(db, name)?.colorIdentity ?? []) id.add(c);
  return id;
}

export function validateDeck(db: CardDb, deck: Deck): DeckProblem[] {
  const problems: DeckProblem[] = [];
  const err = (message: string, card?: string) => problems.push({ level: "error", message, card });
  const warn = (message: string, card?: string) => problems.push({ level: "warning", message, card });

  // Commandant(s)
  const cmdCards: Card[] = [];
  if (deck.commanders.length === 0) err("Choisis un commandant.");
  if (deck.commanders.length > 2) err("Un deck a au plus 2 commandants.");
  for (const name of deck.commanders) {
    const card = lookupCard(db, name);
    if (!card) {
      err(`Carte inconnue : ${name}`, name);
      continue;
    }
    cmdCards.push(card);
    if (!canBeCommander(card)) err(`${card.name} ne peut pas être commandant (il faut une créature légendaire).`, card.name);
  }
  if (cmdCards.length === 2 && !allowsPair(cmdCards[0], cmdCards[1])) {
    err(`${cmdCards[0].name} et ${cmdCards[1].name} ne peuvent pas être commandants ensemble (il faut Partenaire ou Historique).`);
  }

  // Taille
  const size = deckSize(deck);
  if (size !== 100) err(`Le deck contient ${size} cartes au lieu de 100 (commandant compris).`);

  // Singleton, identité couleur, légalité
  const identity = commanderIdentity(db, deck.commanders);
  const seen = new Map<string, number>();
  for (const name of deck.commanders) seen.set(name, 1);
  const legalKey = deck.format === "duel" ? "duel" : "commander";
  const formatName = deck.format === "duel" ? "Duel Commander" : "Commander";

  for (const name of [...deck.commanders, ...deck.cards.map((e) => e.name)]) {
    const card = lookupCard(db, name);
    if (!card) continue;
    if (!card.legal[legalKey]) warn(`${card.name} est bannie en ${formatName}.`, card.name);
  }

  for (const entry of deck.cards) {
    const card = lookupCard(db, entry.name);
    if (!card) {
      err(`Carte inconnue ou pas encore gérée : ${entry.name}`, entry.name);
      continue;
    }
    const total = (seen.get(card.name) ?? 0) + entry.count;
    seen.set(card.name, total);
    if (total > 1 && !BASIC_LANDS.has(card.name) && !anyNumberAllowed(card)) {
      err(`${card.name} est en ${total} exemplaires (une seule copie autorisée).`, card.name);
    }
    if (cmdCards.length) {
      const outside = card.colorIdentity.filter((c) => !identity.has(c));
      if (outside.length) err(`${card.name} n'est pas dans l'identité couleur du commandant.`, card.name);
    }
  }
  return problems;
}

/** Remplace les noms localisés d'un deck par les noms Oracle (decks déjà enregistrés avant la prise en charge du français). */
export function canonicalizeDeck(db: CardDb, deck: Deck): Deck {
  const official = (n: string) => lookupCard(db, n)?.name ?? n;
  const merged = new Map<string, number>();
  for (const e of deck.cards) {
    const n = official(e.name);
    merged.set(n, (merged.get(n) ?? 0) + e.count);
  }
  const commanders = deck.commanders.map(official);
  const same = commanders.every((c, i) => c === deck.commanders[i]) && merged.size === deck.cards.length && deck.cards.every((e) => official(e.name) === e.name);
  return same ? deck : { ...deck, commanders, cards: [...merged].map(([name, count]) => ({ name, count })) };
}

export function newDeckId(): string {
  return `deck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
