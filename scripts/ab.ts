// Banc d'essai de l'IA : la version actuelle (« nouvelle ») contre une version de référence, en parties à 4 joueurs.
//
// Chaque partie est jouée deux fois avec les mêmes decks, aux mêmes places et avec la même graine :
// une fois la nouvelle IA tient les places 1 et 3 (la référence les places 2 et 4), une fois l'inverse.
// Chaque deck est donc joué autant par l'une que par l'autre : seule la qualité de l'IA départage.
// 50 % de victoires = pas de différence ; au-dessus, la nouvelle IA est meilleure.
//
// Préparer la référence (une fois) :  git worktree add /tmp/ai-base origin/main
// Lancer :                            node scripts/ab.ts
// Variables :
//   BASE    dossier de la version de référence (défaut /tmp/ai-base)
//   PAIRS   nombre de paires de parties (défaut 24, soit 48 parties)
//   JOBS    parties en parallèle (défaut 4 : une par cœur, le budget est compté en temps processeur)
//   BUDGET  temps de réflexion par décision en ms de processeur (défaut 100) ; NEW_BUDGET : celui de la nouvelle IA seule
//   TURNS   tours maximum (défaut 60, soit 15 tours de table) ; au-delà = partie nulle
//   SEED    décale les graines (pour un autre échantillon de parties)
//   DECKS   chemin d'un decks.json (decks enregistrés par l'application) au lieu de data/decks
//   OUT     fichier JSONL où écrire le détail des parties, au fur et à mesure (facultatif)
// Relire un fichier de résultats (même interrompu) :  node scripts/ab.ts --report resultats.jsonl
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, setAiClock } from "../src/engine/ai.ts";
import type { GameState } from "../src/engine/types.ts";

const base = resolve(process.env.BASE ?? "/tmp/ai-base");
const pairs = Number(process.env.PAIRS ?? 24);
const jobs = Number(process.env.JOBS ?? 4);
const budget = Number(process.env.BUDGET ?? 100);
/** Budget de la nouvelle IA seule (NEW_BUDGET) : pour vérifier que le banc voit l'effet d'un temps de réflexion plus long. */
const newBudget = Number(process.env.NEW_BUDGET ?? budget);
const maxTurns = Number(process.env.TURNS ?? 60);
const seedShift = Number(process.env.SEED ?? 0);
const maxSec = Number(process.env.MAX_SEC ?? 240);
const PLAYERS = 4;

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
type Deck = { name: string; commanders: string[]; cards: { name: string; count: number }[] };
const decks: Deck[] = process.env.DECKS
  ? JSON.parse(readFileSync(process.env.DECKS, "utf8"))
  : readdirSync("data/decks").sort().map((f) => {
      const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
      return deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "duel");
    });

/** Petit générateur pseudo-aléatoire (mulberry32) : même graine, mêmes decks tirés. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Quatre decks différents pour la paire n°k. */
function tableFor(k: number): number[] {
  const r = rng(7919 * (k + seedShift) + 17);
  const idx = decks.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, PLAYERS);
}

interface GameResult {
  pair: number;
  /** Places tenues par la nouvelle IA (0 = place 1). */
  newSeats: number[];
  decks: string[];
  winner: number | null;
  /** Qui a gagné : "new", "base" ou null (partie nulle). */
  side: "new" | "base" | null;
  turns: number;
  life: number[];
  /** Points de classement par place : 3 au premier, 2, 1, 0 au premier éliminé. */
  points?: number[];
  sec: number;
  error?: string;
}

async function worker(shard: number, shards: number) {
  const cpu = () => {
    const u = process.cpuUsage();
    return (u.user + u.system) / 1000;
  };
  // La référence : son IA, avec sa propre copie du moteur (et de ses cartes) pour ses simulations.
  await import(`${base}/src/engine/compile.ts`);
  await import(`${base}/src/engine/cards/index.ts`);
  const baseAi = (await import(`${base}/src/engine/ai.ts`)) as typeof import("../src/engine/ai.ts");
  setAiClock(cpu);
  baseAi.setAiClock(cpu);
  for (let pair = shard; pair < pairs; pair += shards) {
    const table = tableFor(pair);
    for (const newSeats of [[0, 2], [1, 3]]) {
      const t0 = Date.now();
      let s: GameState = createGame(db, table.map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: decks[d].name, commanders: decks[d].commanders, cards: decks[d].cards } })), "multi", 1000 + pair + 100000 * seedShift);
      let error: string | undefined;
      // Moment où chaque joueur a été éliminé (nombre d'actions jouées) : sert au classement.
      const outAt: (number | null)[] = s.players.map(() => null);
      try {
        let actions = 0;
        // Garde-fou : une partie qui s'éternise (boucle sans fin…) est arrêtée et classée aux points de vie (MAX_SEC, défaut 240 s).
        while (s.winner === null && s.turn <= maxTurns && actions < 20000 && Date.now() - t0 < maxSec * 1000) {
          const who = whoMustAct(s);
          if (who === null) break;
          const decide = newSeats.includes(who) ? aiDecide : baseAi.aiDecide;
          const acts = decide(db, s, who, { budgetMs: newSeats.includes(who) ? newBudget : budget });
          if (!acts.length) break;
          for (const a of acts) s = applyAction(db, s, a);
          actions += acts.length;
          s.players.forEach((p, i) => {
            if (p.lost && outAt[i] === null) outAt[i] = actions;
          });
        }
      } catch (e) {
        error = String(e);
      }
      const w = s.winner;
      // Classement : le gagnant, puis les survivants (par points de vie), puis les éliminés du plus tardif au plus précoce.
      const order = s.players
        .map((p, i) => ({ i, key: i === w ? 1e9 : outAt[i] === null ? 1e8 + p.life : outAt[i]! }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.i);
      const points = s.players.map(() => 0);
      order.forEach((i, rank) => (points[i] = PLAYERS - 1 - rank));
      const res: GameResult = {
        pair,
        newSeats,
        decks: table.map((d) => decks[d].name),
        winner: w,
        side: w === null || error ? null : newSeats.includes(w) ? "new" : "base",
        turns: s.turn,
        life: s.players.map((p) => p.life),
        points,
        sec: (Date.now() - t0) / 1000,
        error,
      };
      console.log(JSON.stringify(res));
    }
  }
}

function report(results: GameResult[]) {
  const won = results.filter((r) => r.side === "new").length;
  const lost = results.filter((r) => r.side === "base").length;
  const draws = results.length - won - lost;
  const n = won + lost;
  const p = n ? won / n : 0.5;
  const ci = n ? 1.96 * Math.sqrt((p * (1 - p)) / n) : 0;
  const lines: string[] = [];
  lines.push(`Parties : ${results.length} (${draws} nulles ou interrompues)`);
  lines.push(`Nouvelle IA : ${won} victoires, référence : ${lost} victoires`);
  lines.push(`Taux de victoire de la nouvelle IA : ${(100 * p).toFixed(1)} % (± ${(100 * ci).toFixed(1)} %)`);
  // Classement : part des points (3-2-1-0) gagnés par la nouvelle IA. Plus sensible que les seules victoires.
  // L'écart est calculé par table (les deux parties d'une paire ensemble) : la force des decks s'y annule.
  const byPair = new Map<number, number[]>();
  for (const r of results) if (r.points && !r.error) byPair.set(r.pair, [...(byPair.get(r.pair) ?? []), r.newSeats.reduce((t, i) => t + r.points![i], 0) / ((PLAYERS * (PLAYERS - 1)) / 2)]);
  const shares = [...byPair.values()].filter((v) => v.length === 2).map((v) => (v[0] + v[1]) / 2);
  if (shares.length) {
    const m = shares.reduce((a, b) => a + b, 0) / shares.length;
    const sd = Math.sqrt(shares.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, shares.length - 1));
    lines.push(`Part des points de classement (3-2-1-0) : ${(100 * m).toFixed(1)} % (± ${(100 * 1.96 * sd / Math.sqrt(shares.length)).toFixed(1)} %)`);
  }
  // Par deck : victoires quand la nouvelle IA le joue, contre quand la référence le joue.
  const by = new Map<string, { nw: number; ng: number; bw: number; bg: number }>();
  for (const r of results) {
    r.decks.forEach((d, seat) => {
      const e = by.get(d) ?? { nw: 0, ng: 0, bw: 0, bg: 0 };
      if (r.newSeats.includes(seat)) {
        e.ng++;
        if (r.winner === seat && r.side) e.nw++;
      } else {
        e.bg++;
        if (r.winner === seat && r.side) e.bw++;
      }
      by.set(d, e);
    });
  }
  lines.push("Par deck (victoires / parties) : nouvelle IA | référence");
  for (const [d, e] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) lines.push(`  ${d.padEnd(34)} ${e.nw}/${e.ng} | ${e.bw}/${e.bg}`);
  const errors = results.filter((r) => r.error);
  if (errors.length) lines.push(`Erreurs : ${errors.length} (ex. ${errors[0].error})`);
  const avgTurns = results.reduce((t, r) => t + r.turns, 0) / Math.max(1, results.length);
  lines.push(`Tours moyens : ${avgTurns.toFixed(1)}`);
  return lines.join("\n");
}

if (process.argv[2] === "--report") {
  const results = readFileSync(process.argv[3], "utf8").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as GameResult);
  console.log(report(results));
} else if (process.argv[2] === "--worker") {
  await worker(Number(process.argv[3]), Number(process.argv[4]));
} else {
  const t0 = Date.now();
  const results: GameResult[] = [];
  if (process.env.OUT) writeFileSync(process.env.OUT, "");
  await Promise.all(
    Array.from({ length: jobs }, (_, k) =>
      new Promise<void>((done) => {
        const child = spawn(process.execPath, [process.argv[1], "--worker", String(k), String(jobs)], { stdio: ["ignore", "pipe", "inherit"] });
        let buf = "";
        child.stdout.on("data", (chunk) => {
          buf += chunk;
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.startsWith("{")) continue;
            const r = JSON.parse(line) as GameResult;
            results.push(r);
            if (process.env.OUT) appendFileSync(process.env.OUT, line + "\n");
            process.stderr.write(`${results.length}/${2 * pairs} ${r.side ?? "nulle"} (${r.turns} tours, ${r.sec.toFixed(0)} s)\n`);
          }
        });
        child.on("close", () => done());
      }),
    ),
  );
  results.sort((a, b) => a.pair - b.pair || a.newSeats[0] - b.newSeats[0]);
  console.log(report(results));
  console.log(`Durée : ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}
