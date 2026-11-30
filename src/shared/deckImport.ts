import { lookupCard, type CardDb } from "./cards.ts";
import type { ParsedDeck } from "./deckParser.ts";
import { newDeckId, type Deck, type Format } from "./deckValidation.ts";

/** Transforme une liste lue en deck, en utilisant les noms officiels des cartes connues. */
export function deckFromParsed(db: CardDb, parsed: ParsedDeck, name: string, format: Format): Deck {
  const official = (n: string) => lookupCard(db, n)?.name ?? n;
  const commanders = parsed.commanders.map((e) => official(e.name));
  const merged = new Map<string, number>();
  for (const e of parsed.main) {
    const n = official(e.name);
    merged.set(n, (merged.get(n) ?? 0) + e.count);
  }
  return {
    id: newDeckId(),
    name: parsed.name ?? name,
    format,
    commanders,
    cards: [...merged].map(([n, count]) => ({ name: n, count })),
    updatedAt: new Date().toISOString(),
  };
}
