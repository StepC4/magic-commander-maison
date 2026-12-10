// Tournoi 1v1 IA contre IA : chaque paire de decks joue un Best of 3 (le joueur 1 commence ; le perdant de la partie précédente commence la suivante).
// Usage : node scripts/tournament.ts <index du lot> <nombre de lots> > resultats-N.jsonl
// Variables : GAMES (nombre de parties par duel, joué en entier avec départ alterné ; sans GAMES : Best of 3), BUDGET (ms par décision, défaut 60), TURNS (tours max, défaut 25 ; au-delà = nul).
import { readFileSync, readdirSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import type { GameState } from "../src/engine/types.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const shard = Number(process.argv[2] ?? 0);
const shards = Number(process.argv[3] ?? 1);
const budget = Number(process.env.BUDGET ?? 60);
const fixedGames = Number(process.env.GAMES ?? 0);
const maxTurns = Number(process.env.TURNS ?? 25);
// DECKS=chemin : decks enregistrés par l'application (decks.json) au lieu de data/decks.
const decks: { name: string; commanders: string[]; cards: { name: string; count: number }[] }[] = process.env.DECKS
  ? JSON.parse(readFileSync(process.env.DECKS, "utf8"))
  : readdirSync("data/decks").sort().map((f) => {
  const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
  return deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "duel");
});

function play(a: number, b: number, seed: number) {
  let s: GameState = createGame(db, [a, b].map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: decks[d].name, commanders: decks[d].commanders, cards: decks[d].cards } })), "duel", seed);
  let actions = 0;
  while (s.winner === null && s.turn <= maxTurns && actions < 6000) {
    const who = whoMustAct(s);
    if (who === null) break;
    const acts = aiDecide(db, s, who, { budgetMs: budget });
    if (!acts.length) break;
    for (const x of acts) s = applyAction(db, s, x);
    actions += acts.length;
  }
  return { winner: s.winner, turns: s.turn, life: s.players.map((p) => p.life) };
}

let k = 0;
for (let i = 0; i < decks.length; i++)
  for (let j = i + 1; j < decks.length; j++) {
    if (k++ % shards !== shard) continue;
    const wins = [0, 0];
    const games: unknown[] = [];
    let first = 0; // 0 = i commence, 1 = j commence
    for (let g = 0; g < (fixedGames || 3) && (fixedGames > 0 || (wins[0] < 2 && wins[1] < 2)); g++) {
      const [x, y] = first === 0 ? [i, j] : [j, i];
      const t0 = Date.now();
      let r;
      try { r = play(x, y, 1000 * k + g + 1); } catch (e) { r = { winner: null, turns: 0, life: [0, 0], error: String(e) }; }
      const w = r.winner === null ? null : (r.winner === 0 ? x : y) === i ? 0 : 1;
      if (w !== null) wins[w]++;
      games.push({ first, winner: w, turns: r.turns, life: r.life, sec: (Date.now() - t0) / 1000, error: (r as any).error });
      if (fixedGames > 0 || w === null) first = 1 - first;
      else first = 1 - w; // le perdant commence
    }
    console.log(JSON.stringify({ a: decks[i].name, b: decks[j].name, wins, games }));
  }
