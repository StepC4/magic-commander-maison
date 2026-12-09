import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import names from "../data/names-localized.json";
import { lookupCard, oracleName, registerLocalizedNames, type CardDb } from "../src/shared/cards.ts";
import { canonicalizeDeck, validateDeck, type Deck } from "../src/shared/deckValidation.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";

const cards = db as unknown as CardDb;
registerLocalizedNames(names as Record<string, string>);

describe("noms de cartes localisés", () => {
  it("retrouve les cartes par leur nom français", () => {
    expect(lookupCard(cards, "Interlude inquiétant")?.name).toBe("Eerie Interlude");
    expect(lookupCard(cards, "Intervention cosmique")?.name).toBe("Cosmic Intervention");
    expect(lookupCard(cards, "Une offre qui ne se refuse pas")?.name).toBe("An Offer You Can't Refuse");
    expect(lookupCard(cards, "Prise de Jingzhou")?.name).toBe("Capture of Jingzhou");
    expect(lookupCard(cards, "Anneau solaire")?.name).toBe("Sol Ring");
    expect(oracleName("interlude inquietant")).toBe("Eerie Interlude");
  });
  it("garde les noms anglais tels quels", () => {
    expect(lookupCard(cards, "Sol Ring")?.name).toBe("Sol Ring");
    expect(oracleName("Pas une carte")).toBe("Pas une carte");
  });
  it("traduit à l'import et au chargement d'un deck", () => {
    const parsed = parseDeckList("1 Anneau solaire\n1 Interlude inquiétant\n1 Sol Ring\n\nCommander\n1 Brago, King Eternal\n");
    const deck = deckFromParsed(cards, parsed, "test", "multi");
    expect(deck.cards.map((c) => c.name)).toEqual(["Sol Ring", "Eerie Interlude"]);
    expect(deck.cards[0].count).toBe(2);
    const old: Deck = { ...deck, cards: [{ name: "Intervention cosmique", count: 1 }] };
    expect(canonicalizeDeck(cards, old).cards[0].name).toBe("Cosmic Intervention");
    expect(validateDeck(cards, old).some((p) => /inconnue/.test(p.message))).toBe(false);
  });
});
