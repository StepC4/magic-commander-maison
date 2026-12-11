// Récupère sur Scryfall l'image de chaque jeton que le logiciel sait créer (jetons programmés dans src/engine/cards,
// donc ceux de toutes les cartes utilisables dans l'application) et écrit src/shared/tokenImages.ts.
//
// Lancement : npm run fetch-token-images
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { knownTokens, tokenDef, tokenKey } from "../src/engine/ops.ts";
import type { Card } from "../src/shared/cards.ts";
import { TOKEN_IMAGES, TOKEN_IMAGES_BY_NAME } from "../src/shared/tokenImages.ts";

const OUT = join(import.meta.dirname, "..", "src", "shared", "tokenImages.ts");
const HEADERS = { "User-Agent": "MagicCommanderMaison/0.1", Accept: "application/json" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sf = any;

const COLOR_LETTERS = ["W", "U", "B", "R", "G"];

function imageOf(sf: Sf): string | undefined {
  return sf.image_uris?.normal ?? sf.card_faces?.[0]?.image_uris?.normal;
}

/** Plus la note est basse, meilleur est le résultat. */
function score(def: Card, sf: Sf): number {
  const faces = sf.card_faces as Sf[] | undefined;
  const front = faces?.[0] ?? sf;
  let n = 0;
  if (sf.name.split(" // ")[0] !== def.name.replace(/\s*\(.*\)$/, "")) n += 100;
  const colors: string[] = (sf.colors ?? front.colors ?? []).slice().sort();
  const wanted = [...def.colors].sort();
  if (colors.join("") !== wanted.join("")) n += 50;
  if (def.power !== undefined && (front.power !== def.power || front.toughness !== def.toughness)) n += 25;
  const kw: string[] = (sf.keywords ?? []).map((k: string) => k.toLowerCase());
  for (const k of def.keywords) if (!kw.includes(k.toLowerCase())) n += 10;
  if (kw.length > def.keywords.length) n += 5;
  if (sf.oversized) n += 40;
  if (sf.set_type === "memorabilia" || sf.layout === "art_series") n += 60;
  if (sf.lang && sf.lang !== "en") n += 30;
  if (!imageOf(sf)) n += 1000;
  return n;
}

async function search(q: string): Promise<Sf[]> {
  for (let attempt = 0; attempt < 6; attempt++) {
    // Scryfall demande de ne pas dépasser ~10 requêtes par seconde.
    await new Promise((r) => setTimeout(r, 150 + attempt * 1500));
    const res = await fetch(`https://api.scryfall.com/cards/search?${new URLSearchParams({ q, unique: "prints", order: "released", dir: "desc" })}`, { headers: HEADERS });
    if (res.status === 404) return [];
    if (res.status === 429) continue;
    if (!res.ok) throw new Error(`Scryfall a répondu ${res.status} pour ${q}`);
    return ((await res.json()) as { data: Sf[] }).data;
  }
  throw new Error(`Scryfall limite les requêtes (429) pour ${q}`);
}

async function find(def: Card): Promise<string | undefined> {
  // Certains jetons portent un nom interne avec précision entre parenthèses : « Golem (vol) » est un Golem de Scryfall.
  const name = def.name.replace(/\s*\(.*\)$/, "").replace(/"/g, "");
  let candidates = await search(`t:token !"${name}"`);
  if (!candidates.length) candidates = await search(`t:token name:"${name}"`);
  // Les jetons Rôle de Scryfall portent le nom des deux faces (« Royal // Young Hero ») : on cherche par le mot de la carte.
  if (!candidates.length && name.endsWith(" Role")) candidates = await search(`t:token t:role name:"${name.replace(/ Role$/, "")}"`);
  const best = candidates.map((sf) => ({ sf, n: score(def, sf) })).sort((a, b) => a.n - b.n)[0];
  return best && best.n < 1000 ? imageOf(best.sf) : undefined;
}

async function main() {
  // Jetons dont la taille dépend de la carte (créés avec une force/endurance calculée) : leur image sert pour toutes les tailles (par nom).
  tokenDef("Hydra", "Token Creature — Hydra", 1, 1, ["G"]);
  tokenDef("Phyrexian Horror", "Token Creature — Phyrexian Horror", 1, 1, ["R"], ["Trample", "Haste"]);
  const tokens = knownTokens();
  console.log(`${tokens.length} jetons connus…`);
  // Incrémental : on garde les images déjà récupérées et on ne cherche que les jetons sans image (FULL=1 pour tout refaire).
  const full = process.env.FULL === "1";
  const byKey: Record<string, string> = full ? {} : { ...TOKEN_IMAGES };
  const byName: Record<string, string> = full ? {} : { ...TOKEN_IMAGES_BY_NAME };
  const missing: string[] = [];
  for (const { key, def, label } of tokens) {
    if (tokenKey(def) !== key) continue;
    if (byKey[key]) continue;
    const image = await find(def);
    if (!image) {
      missing.push(label);
      continue;
    }
    byKey[key] = image;
    // Image de secours pour les jetons de même nom dont la taille varie (Hydre X/X, Horreur X/1…).
    byName[def.name] ??= image;
  }
  const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  const body =
    "// Images des jetons (Scryfall). Fichier généré par `npm run fetch-token-images` : ne pas modifier à la main.\n" +
    `export const TOKEN_IMAGES: Record<string, string> = ${JSON.stringify(sorted(byKey), null, 1)};\n\n` +
    `/** Image de secours par nom de jeton (quand la clé exacte, avec la force/endurance, est inconnue). */\n` +
    `export const TOKEN_IMAGES_BY_NAME: Record<string, string> = ${JSON.stringify(sorted(byName), null, 1)};\n`;
  writeFileSync(OUT, body);
  console.log(`${Object.keys(byKey).length} images écrites dans src/shared/tokenImages.ts`);
  if (missing.length) {
    console.error("Sans image :", missing);
    process.exitCode = 1;
  }
}

main();
