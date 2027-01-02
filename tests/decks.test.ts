import { describe, expect, it } from "vitest";
import db from "../data/cards.json";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckSize, validateDeck, type Deck } from "../src/shared/deckValidation.ts";
import { starterDecks } from "../src/shared/starterDecks.ts";

const cards = db as unknown as CardDb;

describe("lecture des listes", () => {
  it("lit le format .mwDeck avec éditions et réserve", () => {
    const p = parseDeckList("// NAME : Test\n1 [ZEN] Arid Mesa\n1 [] Fury\nSB:  1 [CMD] Animar, Soul of Elements\n");
    expect(p.name).toBe("Test");
    expect(p.main).toEqual([{ count: 1, name: "Arid Mesa" }, { count: 1, name: "Fury" }]);
    expect(p.commanders).toEqual([{ count: 1, name: "Animar, Soul of Elements" }]);
  });
  it("lit le format Moxfield avec section Commander et suffixe d'édition", () => {
    const p = parseDeckList("1 Sol Ring (CMM) 400\n24 Snow-Covered Island\n\nCommander\n1 Sai, Master Thopterist\n");
    expect(p.main).toEqual([{ count: 1, name: "Sol Ring" }, { count: 24, name: "Snow-Covered Island" }]);
    expect(p.commanders[0].name).toBe("Sai, Master Thopterist");
  });
});

describe("decks de départ", () => {
  const decks = starterDecks(cards);
  it("contient les 75 decks", () => {
    expect(decks.map((d) => d.name).sort()).toEqual([
      "Admiral Brass, Unsinkable",
      "Aesi, Tyrant of Gyre Strait",
      "Alela's Pesky Faeries",
      "Anikthea, Hand of Erebos",
      "Anim Pakal, Thousandth Moon",
      "Animar, Soul of Elements",
      "Arahbo, Roar of the World",
      "Arcades, the Strategist",
      "Ashling Elementals",
      "Atraxa, Praetors' Voice",
      "Brago, King Eternal",
      "Bristly Bill, Spine Sower",
      "Chatterfang, Squirrel General",
      "Daretti, Scrap Savant",
      "Dromoka, the Eternal",
      "Edgar Markov",
      "Electro, Assaulting Battery",
      "Excava, the Risen Past",
      "Ghave, Guru of Spores",
      "Ghired, Conclave Exile",
      "Giada, Font of Hope",
      "Gishath, Sun's Avatar",
      "Hakbal of the Surging Soul",
      "Isshin, Two Heavens as One",
      "Jan Jansen, Chaos Crafter",
      "Jhoira, Ageless Innovator",
      "Jhoira, Weatherlight Captain",
      "Kaalia of the Vast",
      "Kenrith, the Returned King",
      "Killian, Decisive Mentor",
      "Korvold, Fae-Cursed King",
      "Krenko, Mob Boss",
      "Kykar, Wind's Fury",
      "Kynaios and Tiro of Meletis",
      "Lathiel, the Bounteous Dawn",
      "Lathril, Blade of the Elves",
      "Light-Paws, Emperor's Voice",
      "Lord Windgrace",
      "Marchesa, the Black Rose",
      "Meren of Clan Nel Toth",
      "Miirym, Sentinel Wyrm",
      "Millicent, Restless Revenant",
      "Muldrotha, the Gravetide",
      "Nekusar, the Mindrazer",
      "Niv-Mizzet, Parun",
      "Organic Free-Range Aristocrats",
      "Pantlaza, Sun-Favored",
      "Pashalik Mons Goblins",
      "Prosper, Tome-Bound",
      "Sai, Master Thopterist",
      "Sidar Jabari of Zhalfir",
      "Superfriends",
      "Sythis, Harvest's Hand",
      "Talrand, Sky Summoner",
      "Teysa Karlov",
      "The First Sliver",
      "The Notary Hobbits",
      "The Ur-Dragon",
      "Theory Vraska",
      "Thromok the Insatiable",
      "Treefolk Doran",
      "Tyranid Swarm",
      "Ulalek, Fused Atrocity",
      "Urza, Lord High Artificer",
      "Voja, Jaws of the Conclave",
      "Vorel of the Hull Clade",
      "Wilhelt, the Rotcleaver",
      "Witherbloom, the Balancer",
      "Wonderland (Mono-Red Chaos)",
      "Yidris, Maelstrom Wielder",
      "Yuriko, the Tiger's Shadow",
      "Zaxara, the Exemplary",
      "Zellix, Sanity Flayer",
      "Zimone, Infinite Analyst",
      "animar-anthony",
    ]);
  });
  for (const deck of decks) {
    it(`${deck.name} : 100 cartes, toutes connues, sans erreur`, () => {
      expect(deckSize(deck)).toBe(100);
      const errors = validateDeck(cards, deck).filter((p) => p.level === "error");
      expect(errors).toEqual([]);
    });
  }
});

describe("vérification Commander", () => {
  const base: Deck = { id: "t", name: "t", format: "multi", commanders: ["Sai, Master Thopterist"], cards: [{ name: "Snow-Covered Island", count: 99 }], updatedAt: "" };
  it("accepte un deck correct", () => {
    expect(validateDeck(cards, base)).toEqual([]);
  });
  it("refuse une carte hors identité couleur", () => {
    const d = { ...base, cards: [{ name: "Snow-Covered Island", count: 98 }, { name: "Lightning Bolt", count: 1 }] };
    expect(validateDeck(cards, d).map((p) => p.message)).toContain("Lightning Bolt n'est pas dans l'identité couleur du commandant.");
  });
  it("refuse les doublons hors terrains de base", () => {
    const d = { ...base, cards: [{ name: "Snow-Covered Island", count: 97 }, { name: "Sol Ring", count: 2 }] };
    expect(validateDeck(cards, d).some((p) => p.message.includes("2 exemplaires"))).toBe(true);
  });
  it("signale une carte bannie selon le format", () => {
    const d = { ...base, cards: [{ name: "Snow-Covered Island", count: 98 }, { name: "Sol Ring", count: 1 }] };
    expect(validateDeck(cards, { ...d, format: "duel" }).some((p) => p.level === "warning")).toBe(true);
    expect(validateDeck(cards, d)).toEqual([]);
  });
  it("refuse un commandant non légendaire", () => {
    const d = { ...base, commanders: ["Ornithopter"] };
    expect(validateDeck(cards, d).some((p) => p.message.includes("ne peut pas être commandant"))).toBe(true);
  });
});
