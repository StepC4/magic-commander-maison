// Empreinte déterministe du moteur et de l'IA : fait jouer des parties IA avec une horloge simulée
// (chaque lecture de l'horloge avance d'une unité), puis affiche un condensé de chaque partie.
// Sert à vérifier qu'une réorganisation du code ne change aucun comportement :
// lancer avant et après, les empreintes doivent être identiques.
// Usage : node scripts/fingerprint.ts [nombre de parties] [joueurs]  (variables : BUDGET, TURNS)
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, setAiClock } from "../src/engine/ai.ts";
import type { GameState } from "../src/engine/types.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const games = Number(process.argv[2] ?? 8);
const players = Number(process.argv[3] ?? 4);
const budget = Number(process.env.BUDGET ?? 3000);
const turns = Number(process.env.TURNS ?? 8);
let tick = 0;
setAiClock(() => tick++);
const decks = readdirSync("data/decks").sort().map((f) => {
  const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
  return deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "duel");
});
const all = createHash("sha256");
for (let g = 0; g < games; g++) {
  const chosen = Array.from({ length: players }, (_, i) => decks[(g * 5 + i * 3) % decks.length]);
  let s: GameState = createGame(db, chosen.map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: d.name, commanders: d.commanders, cards: d.cards } })), players === 2 ? "duel" : "multi", 1000 + g);
  let actions = 0;
  while (s.winner === null && s.turn <= turns && actions < 3000) {
    const who = whoMustAct(s);
    if (who === null) break;
    const acts = aiDecide(db, s, who, { budgetMs: budget });
    if (!acts.length) break;
    for (const a of acts) s = applyAction(db, s, a);
    actions += acts.length;
  }
  const h = createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 16);
  all.update(h);
  console.log(`Partie ${g} : ${chosen.map((d) => d.name).join(" / ")} → tour ${s.turn}, ${actions} actions, ${h}`);
}
console.log(`Empreinte globale : ${all.digest("hex").slice(0, 16)}`);
