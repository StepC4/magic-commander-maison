import { describe, expect, it } from "vitest";
import { archidektId, archidektToText } from "../src/shared/archidekt.ts";
import { readFileSync } from "node:fs";
import { parseDeckList } from "../src/shared/deckParser.ts";

const card = (name: string, quantity: number, categories: string[]) => ({ quantity, categories, card: { oracleCard: { name } } });

describe("import Archidekt", () => {
  it("reconnaît les liens", () => {
    expect(archidektId("https://archidekt.com/decks/29155604/zellix_claudio")).toBe("29155604");
    expect(archidektId("archidekt.com/decks/12")).toBe("12");
    expect(archidektId("1 Sol Ring")).toBeNull();
  });
  it("sépare commandants (partenaire / Arrière-plan), ignore Maybeboard et Sideboard", () => {
    const json = {
      name: "Zellix",
      categories: [{ name: "Commander", includedInDeck: true }, { name: "Maybeboard", includedInDeck: false }, { name: "Autre", includedInDeck: false }],
      cards: [
        card("Zellix, Sanity Flayer", 1, ["Commander"]),
        card("Scion of Halaster", 1, ["Commander"]),
        card("Island", 9, ["Land"]),
        card("Mana Drain", 1, ["Counter"]),
        card("Phenax, God of Deception", 1, ["Maybeboard"]),
        card("Truc", 1, ["Autre"]),
        card("Sol Ring", 1, ["Ramp", "Maybeboard"]),
        card("Cut mixte", 1, ["Autre", "Maybeboard"]),
      ],
    };
    const { name, text } = archidektToText(json);
    expect(name).toBe("Zellix");
    const p = parseDeckList(text);
    expect(p.commanders.map((c) => c.name)).toEqual(["Zellix, Sanity Flayer", "Scion of Halaster"]);
    expect(p.main.map((c) => c.name)).toEqual(["Island", "Mana Drain", "Sol Ring"]);
    expect(p.main[0].count).toBe(9);
  });
  it("lit un vrai deck (Zellix, 2 commandants)", () => {
    const { text } = archidektToText(JSON.parse(readFileSync("tests/fixtures/archidekt-zellix.json", "utf8")));
    const p = parseDeckList(text);
    expect(p.commanders.map((c) => c.name)).toEqual(["Zellix, Sanity Flayer", "Scion of Halaster"]);
    expect(p.main.reduce((n, e) => n + e.count, 0)).toBe(98);
    expect(p.errors).toEqual([]);
  });
});
