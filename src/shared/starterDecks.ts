// Les decks de départ fournis avec le logiciel (dossier data/decks).
import type { CardDb } from "./cards.ts";
import { parseDeckList } from "./deckParser.ts";
import { deckFromParsed } from "./deckImport.ts";
import type { Deck } from "./deckValidation.ts";

const files = import.meta.glob("../../data/decks/*", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export function starterDecks(db: CardDb): Deck[] {
  return Object.entries(files).map(([path, text]) => {
    const parsed = parseDeckList(text);
    const commander = parsed.commanders[0]?.name ?? path.split("/").pop()!;
    // Nom personnalisé : une ligne « // NOM DU DECK : … » (deux decks avec le même commandant).
    const custom = /^\/\/ NOM DU DECK : (.+)$/m.exec(text)?.[1]?.trim();
    return { ...deckFromParsed(db, parsed, commander, "duel"), name: custom ?? commander, id: `starter-${path.split("/").pop()!.replace(/\.\w+$/, "")}` };
  });
}
