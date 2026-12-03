// Fait jouer des IA entre elles pour vérifier qu'elles terminent leurs parties.
// Usage : node scripts/ai-match.ts [nombre de joueurs] [nombre de parties] [graine]
// Variables : BUDGET (ms par décision), TURNS (tours max), FIRST (deck imposé au joueur 1), LOG=1 (journal), HANDS=1 (mains).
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
const players = Number(process.argv[2] ?? 2);
const games = Number(process.argv[3] ?? 1);
const seed0 = Number(process.argv[4] ?? 1);
const budget = Number(process.env.BUDGET ?? 400);
// DECKS=chemin : utilise les decks enregistrés par l'application (fichier decks.json du dossier de données) au lieu de data/decks.
const decks: { name: string; commanders: string[]; cards: { name: string; count: number }[] }[] = process.env.DECKS
  ? JSON.parse(readFileSync(process.env.DECKS, "utf8"))
  : readdirSync("data/decks").sort().map((f) => {
      const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
      return deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "duel");
    });
for (let g = 0; g < games; g++) {
  const seed = seed0 + g;
  // Avec les decks de l'application, l'écart entre les sièges change d'une graine à l'autre pour essayer toutes les paires.
  const n = decks.length;
  const step = 1 + (Math.floor(seed / n) % Math.max(1, n - 1));
  const chosen = Array.from({ length: players }, (_, i) => (process.env.DECKS ? decks[(seed + i * step) % n] : decks[(seed * 7 + i * 5) % n]));
  // FIRST=nom : impose ce deck au premier joueur (ex. FIRST="Animar, Soul").
  if (process.env.FIRST) {
    const forced = decks.find((d) => d.name.includes(process.env.FIRST!) || d.commanders.some((c) => c.includes(process.env.FIRST!)));
    if (forced) {
      chosen[0] = forced;
      for (let i = 1; i < players; i++) if (chosen[i] === forced) chosen[i] = decks[(decks.indexOf(forced) + i) % decks.length];
    }
  }
  let s: GameState = createGame(db, chosen.map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: d.name, commanders: d.commanders, cards: d.cards } })), players === 2 ? "duel" : "multi", seed);
  const t0 = Date.now();
  let actions = 0;
  let slowest = 0;
  while (s.winner === null && s.turn <= Number(process.env.TURNS ?? 30) && actions < 6000) {
    const who = whoMustAct(s);
    if (who === null) break;
    const t = Date.now();
    const acts = aiDecide(db, s, who, { budgetMs: budget });
    slowest = Math.max(slowest, Date.now() - t);
    if (Date.now() - t > 5000) console.log(`LENT : ${Date.now() - t} ms au tour ${s.turn} (${s.step}, ${s.pending?.kind ?? "priorité"}), ${s.battlefield.length} permanents`);
    if (!acts.length) { console.log("BLOQUÉ", s.pending, s.step); break; }
    if (process.env.HANDS && s.step === "main1" && !s.pending && s.stack.length === 0 && acts[0].type === "pass") {
      const p = s.players[who];
      console.log(`[${s.turn}] main de ${p.name} : ${p.hand.map((i) => s.cards[i].name).join(", ")} | terrains ${s.battlefield.filter((i) => s.cards[i].controller === who).map((i) => s.cards[i].name).join(", ")}`);
    }
    for (const a of acts) s = applyAction(db, s, a);
    actions += acts.length;
  }
  console.log(`Partie ${seed} : ${chosen.map((d) => d.name).join(" / ")} → tour ${s.turn}, gagnant ${s.winner === null ? "aucun" : s.players[s.winner].name}, PV ${s.players.map((p) => p.life).join("/")}, ${actions} actions, ${((Date.now() - t0) / 1000).toFixed(1)} s, décision la plus lente ${slowest} ms`);
  if (process.env.LOG) console.log(s.log.map((l) => `[${l.turn}] ${l.text}`).join("\n"));
}
