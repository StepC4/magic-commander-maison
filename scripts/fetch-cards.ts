// Télécharge depuis Scryfall les données de toutes les cartes des decks de data/decks
// (plus la liste supplémentaire data/extra-cards.txt si elle existe)
// et écrit data/cards.json.
//
// Lancement : npm run fetch-cards

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { nameKey, type Card, type CardDb, type Color } from "../src/shared/cards.ts";

const ROOT = join(import.meta.dirname, "..");
const DECKS_DIR = join(ROOT, "data", "decks");
const EXTRA = join(ROOT, "data", "extra-cards.txt");
const OUT = join(ROOT, "data", "cards.json");
const HEADERS = {
  "User-Agent": "MagicCommanderMaison/0.1",
  Accept: "application/json",
  "Content-Type": "application/json",
};

function collectNames(): string[] {
  const names = new Set<string>();
  const files = readdirSync(DECKS_DIR).map((f) => join(DECKS_DIR, f));
  if (existsSync(EXTRA)) files.push(EXTRA);
  for (const file of files) {
    const deck = parseDeckList(readFileSync(file, "utf8"));
    for (const e of [...deck.main, ...deck.commanders]) names.add(e.name);
    if (deck.errors.length) console.warn(`${file}: lignes ignorées`, deck.errors);
  }
  return [...names].sort();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sf = any;

function toCard(sf: Sf): Card {
  const faces = sf.card_faces as Sf[] | undefined;
  const front = faces?.[0] ?? sf;
  const img = sf.image_uris ?? front.image_uris;
  return {
    id: sf.oracle_id ?? front.oracle_id ?? sf.id,
    name: sf.name,
    manaCost: sf.mana_cost ?? front.mana_cost ?? "",
    cmc: sf.cmc ?? 0,
    typeLine: sf.type_line ?? faces?.map((f) => f.type_line).join(" // ") ?? "",
    oracleText: sf.oracle_text ?? faces?.map((f) => f.oracle_text).join("\n//\n") ?? "",
    colors: (sf.colors ?? front.colors ?? []) as Color[],
    colorIdentity: (sf.color_identity ?? []) as Color[],
    power: sf.power ?? front.power,
    toughness: sf.toughness ?? front.toughness,
    loyalty: sf.loyalty ?? front.loyalty,
    defense: sf.defense ?? front.defense,
    keywords: sf.keywords ?? [],
    image: img?.normal,
    imageSmall: img?.small,
    faces: faces?.map((f) => ({
      name: f.name,
      manaCost: f.mana_cost ?? "",
      typeLine: f.type_line ?? "",
      oracleText: f.oracle_text ?? "",
      power: f.power,
      toughness: f.toughness,
      loyalty: f.loyalty,
      defense: f.defense,
      image: f.image_uris?.normal,
    })),
    layout: sf.layout,
    legal: {
      commander: sf.legalities?.commander === "legal",
      duel: sf.legalities?.duel === "legal",
    },
  };
}

async function main() {
  const names = collectNames();
  console.log(`${names.length} cartes à télécharger…`);
  const db: CardDb = {};
  const missing: string[] = [];

  for (let i = 0; i < names.length; i += 75) {
    const chunk = names.slice(i, i + 75);
    const res = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ identifiers: chunk.map((name) => ({ name: name.split(" // ")[0] })) }),
    });
    if (!res.ok) throw new Error(`Scryfall a répondu ${res.status}`);
    const json = (await res.json()) as { data: Sf[]; not_found: { name: string }[] };
    for (const sf of json.data) {
      const card = toCard(sf);
      db[nameKey(card.name)] = card;
    }
    missing.push(...json.not_found.map((n) => n.name));
    // Scryfall demande au plus ~10 requêtes par seconde.
    await new Promise((r) => setTimeout(r, 120));
  }

  const sorted = Object.fromEntries(Object.entries(db).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(OUT, JSON.stringify(sorted, null, 1) + "\n");
  console.log(`${Object.keys(db).length} cartes écrites dans data/cards.json`);
  if (missing.length) {
    console.error("Introuvables :", missing);
    process.exitCode = 1;
  }
}

main();
