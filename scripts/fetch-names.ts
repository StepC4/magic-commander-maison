// Télécharge depuis Scryfall les noms localisés (français, allemand, espagnol, italien, portugais)
// de toutes les cartes de data/cards.json et écrit data/names-localized.json :
// { "<nom localisé sans accents en minuscules>": "<nom Oracle anglais>" }
//
// Lancement : npm run fetch-names (à relancer après fetch-cards)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { nameKey, type CardDb } from "../src/shared/cards.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "data", "names-localized.json");
const LANGS = ["fr", "de", "es", "it", "pt"];
const HEADERS = { "User-Agent": "MagicCommanderMaison/0.1", Accept: "application/json" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sf = any;

const db = JSON.parse(readFileSync(join(ROOT, "data", "cards.json"), "utf8")) as CardDb;
const byOracle = new Map(Object.values(db).map((c) => [c.id, c.name]));
const ids = [...byOracle.keys()];
const out: Record<string, string> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};

async function search(q: string): Promise<Sf[]> {
  const rows: Sf[] = [];
  let url: string | undefined = `https://api.scryfall.com/cards/search?${new URLSearchParams({ q, include_multilingual: "true", unique: "cards" })}`;
  while (url) {
    let res = await fetch(url, { headers: HEADERS });
    for (let wait = 3000; res.status === 429 && wait < 60000; wait *= 2) {
      await new Promise((r) => setTimeout(r, wait));
      res = await fetch(url, { headers: HEADERS });
    }
    if (res.status === 404) return rows;
    if (!res.ok) throw new Error(`Scryfall a répondu ${res.status} pour ${q.slice(0, 60)}`);
    const json = (await res.json()) as { data: Sf[]; has_more: boolean; next_page?: string };
    rows.push(...json.data);
    url = json.has_more ? json.next_page : undefined;
    await new Promise((r) => setTimeout(r, 300));
  }
  return rows;
}

for (const lang of LANGS) {
  for (let i = 0; i < ids.length; i += 12) {
    const chunk = ids.slice(i, i + 12);
    const q = `lang:${lang} (${chunk.map((id) => `oracleid:${id}`).join(" or ")})`;
    for (const sf of await search(q)) {
      const english = byOracle.get(sf.oracle_id);
      if (!english) continue;
      const names: string[] = [sf.printed_name, ...(sf.card_faces ?? []).map((f: Sf) => f.printed_name)].filter(Boolean);
      const full = sf.card_faces && sf.printed_name === undefined ? names.join(" // ") : undefined;
      for (const n of [...names, ...(full ? [full] : [])]) {
        const key = nameKey(n.replace(/[‘’]/g, "'"));
        if (key !== nameKey(english)) out[key] = english;
      }
    }
  }
  writeFileSync(OUT, JSON.stringify(out) + "\n");
  console.log(`${lang} : ${Object.keys(out).length} noms`);
}
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(OUT, JSON.stringify(sorted, null, 1) + "\n");
