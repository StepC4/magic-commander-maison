// Mesure le lecteur automatique (src/engine/reader.ts) sur toutes les cartes Magic.
// Usage : node scripts/reader-check.ts <oracle-cards.jsonl> [--list N] [--deck fichier]
// Le fichier vient de Scryfall (https://scryfall.com/docs/api/bulk-data, « Oracle Cards », format JSONL décompressé).
// Affiche combien de cartes légales en Commander (hors terrains de base) sont entièrement gérées :
// par un script écrit à la main, par le compilateur seul, ou grâce au lecteur.
import { readFileSync } from "node:fs";
import type { Card, CardDb, Color } from "../src/shared/cards.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { compileCard } from "../src/engine/compile.ts";
import { hasHandScript, scriptFor } from "../src/engine/cardScripts.ts";

type Sf = Record<string, any>;
const path = process.argv[2];
if (!path) throw new Error("Usage : node scripts/reader-check.ts <oracle-cards.jsonl> [--list N]");
const listIdx = process.argv.indexOf("--list");
const listN = listIdx > 0 ? Number(process.argv[listIdx + 1] ?? 50) : 0;

function toCard(sf: Sf): Card {
  return {
    id: sf.oracle_id ?? sf.id,
    name: sf.name,
    manaCost: sf.mana_cost ?? "",
    cmc: sf.cmc ?? 0,
    typeLine: sf.type_line ?? "",
    oracleText: sf.oracle_text ?? (sf.card_faces as Sf[] | undefined)?.map((f) => f.oracle_text).join("\n//\n") ?? "",
    colors: (sf.colors ?? []) as Color[],
    colorIdentity: (sf.color_identity ?? []) as Color[],
    power: sf.power,
    toughness: sf.toughness,
    loyalty: sf.loyalty,
    keywords: sf.keywords ?? [],
    faces: (sf.card_faces as Sf[] | undefined)?.map((f) => ({ name: f.name, manaCost: f.mana_cost ?? "", typeLine: f.type_line ?? "", oracleText: f.oracle_text ?? "", power: f.power, toughness: f.toughness, loyalty: f.loyalty })),
    layout: sf.layout,
    legal: { commander: sf.legalities?.commander === "legal", duel: sf.legalities?.duel === "legal" },
  };
}

const db: CardDb = {};
const cards: Card[] = [];
for (const line of readFileSync(path, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const sf = JSON.parse(line) as Sf;
  if (sf.legalities?.commander !== "legal" || /\bBasic\b/.test(sf.type_line ?? "")) continue;
  const c = toCard(sf);
  db[c.name.toLowerCase()] = c;
  cards.push(c);
}
let hand = 0;
let compiled = 0;
let read = 0;
const readNames: string[] = [];
for (const c of cards) {
  if (!c.oracleText.trim() && !c.faces) {
    compiled++;
    continue;
  }
  if (hasHandScript(c.name)) {
    if (scriptFor(db, c).complete) hand++;
    continue;
  }
  if (compileCard(c, false).complete) compiled++;
  else if (scriptFor(db, c).complete) {
    read++;
    readNames.push(c.name);
  }
}
const total = cards.length;
const pct = (n: number) => `${((100 * n) / total).toFixed(1)} %`;
console.log(`${total} cartes légales en Commander (hors terrains de base)`);
console.log(`- écrites à la main : ${hand} (${pct(hand)})`);
console.log(`- compilateur seul (vanilles, mots-clés, seigneurs…) : ${compiled} (${pct(compiled)})`);
console.log(`- lecteur automatique : ${read} (${pct(read)})`);
console.log(`- total géré : ${hand + compiled + read} (${pct(hand + compiled + read)})`);
if (listN) for (const n of readNames.slice(0, listN)) console.log(`  + ${n} : ${db[n.toLowerCase()].oracleText.replaceAll("\n", " / ")}`);
