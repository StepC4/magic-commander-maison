// Lance seulement les tests touchés par les changements par rapport à une branche de base (défaut : origin/main).
// Repli sur la suite complète si un fichier hors src/ et tests/ change (données, config, dépendances, scripts de CI).
// Usage : npm run test:changed [-- <base>]    ·    FULL=1 npm run test:changed force la suite complète.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const base = process.argv[2] ?? process.env.BASE ?? "origin/main";
const git = (...a: string[]) => execFileSync("git", a, { encoding: "utf8" }).trim();
const run = (args: string[]) => process.exit(spawnSync("npx", ["vitest", "run", ...args], { stdio: "inherit", shell: process.platform === "win32" }).status ?? 1);

if (process.env.FULL) { console.log("FULL=1 : suite complète."); run([]); }

let files: string[];
try {
  const mb = git("merge-base", base, "HEAD");
  files = [...git("diff", "--name-only", mb).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean);
} catch {
  console.log(`Base ${base} introuvable : suite complète.`); run([]); process.exit(1);
}
if (!files.length) { console.log("Aucun changement : rien à tester."); process.exit(0); }
const outside = files.filter((f) => !/^(src|tests)\//.test(f) && f !== "scripts/test-changed.ts" && !/\.(md|png|jpe?g)$/.test(f));
if (outside.length) { console.log(`Fichiers hors src/tests (${outside.slice(0, 3).join(", ")}…) : suite complète.`); run([]); }
const touched = files.filter((f) => /^(src|tests)\/.*\.(ts|tsx|json)$/.test(f));

// Les fichiers de cartes de decks (src/engine/cards/<deck>.ts) sont tous branchés par cards/index.ts :
// vitest les croit donc reliés à tous les tests. On les traite à part : seuls les tests qui parlent du deck tournent.
const SHARED = new Set(["index", "common", "spells", "extra"]);
const CARDS = "src/engine/cards/";
const isLeaf = (f: string) => f.startsWith(CARDS) && /^[\w-]+\.ts$/.test(f.slice(CARDS.length)) && !SHARED.has(f.slice(CARDS.length, -3));
const leaves = touched.filter(isLeaf);
const others = touched.filter((f) => !isLeaf(f));

const stems = new Set(leaves.map((f) => f.slice(CARDS.length, -3)));
for (const f of readdirSync(CARDS).filter((x) => x.endsWith(".ts"))) { // une carte qui en importe une autre en dépend
  const src = readFileSync(CARDS + f, "utf8");
  for (const s of [...stems]) if (new RegExp(`from "\\./${s}\\.ts"`).test(src)) stems.add(f.slice(0, -3));
}
const tests = readdirSync("tests").filter((f) => f.endsWith(".test.ts"));
const picked = new Set<string>();
for (const t of tests) {
  const text = readFileSync(`tests/${t}`, "utf8").toLowerCase();
  for (const s of stems) if (t.includes(s) || new RegExp(`\\b${s}`).test(text)) picked.add(`tests/${t}`);
}
if (stems.size) for (const t of ["ai-plan", "fidelity", "decks"]) if (existsSync(`tests/${t}.test.ts`)) picked.add(`tests/${t}.test.ts`);

console.log(`Changements : ${others.length} fichier(s) communs, ${leaves.length} fichier(s) de cartes de deck (${[...stems].join(", ") || "-"}).`);
if (!others.length) { console.log(`Tests choisis : ${picked.size}`); run(picked.size ? ["--passWithNoTests", ...picked] : ["--passWithNoTests", "--changed", "HEAD"]); }
else {
  // Graphe d'imports maison (vitest related plante sur les imports .mwDeck) : on remonte des fichiers changés vers les tests.
  const all: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(e) && all.push(p); } };
  walk("src"); walk("tests");
  const importers = new Map<string, string[]>();
  for (const f of all) {
    for (const m of readFileSync(f, "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      const base = normalize(join(dirname(f), m[1]));
      for (const c of [base, base.replace(/\.js$/, ".ts"), base + ".ts", base + ".tsx", join(base, "index.ts")]) if (all.includes(c)) { (importers.get(c) ?? importers.set(c, []).get(c)!).push(f); break; }
    }
  }
  const seen = new Set(others), queue = [...others];
  while (queue.length) for (const i of importers.get(queue.pop()!) ?? []) if (!seen.has(i)) { seen.add(i); queue.push(i); }
  const hit = [...seen].filter((f) => /^tests\/[^/]+\.test\.ts$/.test(f));
  console.log(`Tests liés aux fichiers communs : ${hit.length}, plus ${picked.size} pour les decks touchés.`);
  run(["--passWithNoTests", ...new Set([...hit, ...picked])]);
}
