// Indique, deck par deck, quelles cartes ont leur texte entièrement géré par le moteur.
// Usage : node scripts/coverage.ts [--list]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CardDb } from "../src/shared/cards.ts";
import { lookupCard } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const list = process.argv.includes("--list");
const dir = "data/decks";
for (const file of readdirSync(dir).filter((f) => f.endsWith(".txt") || f.endsWith(".mwDeck"))) {
  const parsed = parseDeckList(readFileSync(join(dir, file), "utf8"));
  const names = [...new Set([...parsed.commanders, ...parsed.main].map((c) => c.name))];
  const missing: string[] = [];
  for (const name of names) {
    const card = lookupCard(db, name);
    if (!card) continue;
    const text = card.faces ? card.faces[0].oracleText : card.oracleText;
    if (!text.trim()) continue;
    if (!scriptFor(db, card).complete) missing.push(card.name);
  }
  console.log(`${file} : ${names.length - missing.length}/${names.length} cartes gérées`);
  if (list) for (const m of missing) console.log(`  - ${m}`);
}
