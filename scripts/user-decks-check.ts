// Compare les decks enregistrés par l'application (decks.json) aux decks fournis et vérifie que leurs cartes sont programmées.
// Usage : node scripts/user-decks-check.ts [chemin de decks.json]
// Par défaut : le fichier de l'application installée sous Windows (%APPDATA%\magic-commander-maison\decks.json).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CardDb } from "../src/shared/cards.ts";
import { lookupCard } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { scriptFor } from "../src/engine/cardScripts.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const decks = JSON.parse(readFileSync(process.argv[2] ?? join(process.env.APPDATA ?? "", "magic-commander-maison", "decks.json"), "utf8")) as { id: string; name: string; commanders: string[]; cards: { name: string; count: number }[] }[];
const starters = new Map<string, Set<string>>();
for (const f of readdirSync("data/decks")) {
  const p = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
  starters.set(`starter-${f.replace(/\.\w+$/, "")}`, new Set([...p.commanders, ...p.main].map((c) => c.name)));
}
for (const d of decks) {
  const names = [...d.commanders, ...d.cards.map((c) => c.name)];
  console.log(`\n== ${d.name} (${d.id}) : ${d.commanders.join(" + ")} — ${names.length} noms, ${d.cards.reduce((n, c) => n + c.count, 0) + d.commanders.length} cartes`);
  const candidates = starters.has(d.id) ? [d.id] : [...starters.keys()].filter((k) => starters.get(k)!.has(d.commanders[0]));
  for (const id of candidates) {
    const base = starters.get(id)!;
    console.log(` par rapport à ${id} :`);
    const added = names.filter((n) => !base.has(n));
    const removed = [...base].filter((n) => !names.includes(n));
    console.log(`  ajoutées (${added.length}) : ${added.join(" | ")}`);
    console.log(`  retirées (${removed.length}) : ${removed.join(" | ")}`);
  }
  for (const n of names) {
    const card = lookupCard(db, n);
    if (!card) { console.log(`  INCONNUE : ${n}`); continue; }
    const text = card.faces ? card.faces[0].oracleText : card.oracleText;
    if (!text.trim()) continue;
    if (!scriptFor(db, card).complete) console.log(`  NON PROGRAMMÉE : ${card.name}`);
  }
}
