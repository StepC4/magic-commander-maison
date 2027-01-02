// Télécharge depuis Scryfall les noms de toutes les cartes de créature de Magic (hors cartes fantaisie et jetons)
// et écrit src/shared/creatureNames.ts, pour les choix « un nom de carte de créature » (Psychic Paper).
//
// Lancement : npm run fetch-creature-names (à relancer de temps en temps, quand de nouvelles extensions sortent)

import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "src", "shared", "creatureNames.ts");
const HEADERS = { "User-Agent": "MagicCommanderMaison/0.1", Accept: "application/json" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sf = any;

const names = new Set<string>();
let url: string | undefined = `https://api.scryfall.com/cards/search?${new URLSearchParams({ q: "t:creature -is:funny -t:token -layout:token -layout:double_faced_token -layout:art_series -layout:emblem", unique: "cards" })}`;
let pages = 0;
while (url) {
  let res = await fetch(url, { headers: HEADERS });
  for (let wait = 3000; res.status === 429 && wait < 60000; wait *= 2) {
    await new Promise((r) => setTimeout(r, wait));
    res = await fetch(url, { headers: HEADERS });
  }
  if (!res.ok) throw new Error(`Scryfall : ${res.status} ${await res.text()}`);
  const page: Sf = await res.json();
  for (const card of page.data as Sf[]) {
    // Carte double : le nom de chaque face qui est une créature.
    const faces: Sf[] = card.card_faces && card.layout !== "split" && card.layout !== "flip" ? card.card_faces : [card];
    for (const f of faces) if (/\bCreature\b/.test((f.type_line ?? card.type_line ?? "").split("—")[0])) names.add(f.name);
  }
  url = page.has_more ? page.next_page : undefined;
  pages++;
  await new Promise((r) => setTimeout(r, 120));
}
const list = [...names].sort((a, b) => a.localeCompare(b, "en"));
writeFileSync(
  OUT,
  `// Noms de toutes les cartes de créature de Magic (Scryfall, ${list.length} noms), pour les choix « un nom de carte de créature » (Psychic Paper).\n` +
    `// Fichier généré par scripts/fetch-creature-names.ts : ne pas modifier à la main.\n` +
    `export const CREATURE_NAMES: string[] = ${JSON.stringify(list)};\n`,
);
console.log(`${list.length} noms de créatures (${pages} pages) → ${OUT}`);
