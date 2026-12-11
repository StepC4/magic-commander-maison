// Réglage automatique des poids de l'IA (src/engine/ai/weights.ts), par style de plan de jeu.
//
// Méthode (SPSA, approximation stochastique par perturbations simultanées) : à chaque étape, on tire au hasard
// un sens (+ ou −) pour chaque poids de chaque style, puis on fait jouer des parties à 4 joueurs où deux places
// jugent avec les poids « + » et deux avec les poids « − » (chaque table est jouée deux fois en échangeant les places).
// Pour chaque style, la différence de points de classement (3-2-1-0) entre ses joueurs « + » et « − »
// indique dans quel sens déplacer ses poids. Les poids bougent un peu à chaque étape ; la moyenne des
// dernières étapes est le résultat (plus stable qu'une seule valeur, les parties étant très bruitées).
//
// Usage : node scripts/tune.ts            (reprend l'état enregistré s'il existe)
// Variables : STEPS (étapes, défaut 400), JOBS (paires jouées en parallèle par étape, défaut 4), BUDGET (ms, défaut 100),
//   TURNS (défaut 60), DECKS (decks.json de l'application au lieu de data/decks), STATE (fichier d'état, défaut tune-state.json), C (amplitude des essais, défaut 0.15), A (pas, défaut 0.005).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, setAiClock } from "../src/engine/ai.ts";
import { planOf, type PlanStyle } from "../src/engine/aiPlan.ts";
import { setSeatWeights, WEIGHT_KEYS, DEFAULT_WEIGHTS, type Weights } from "../src/engine/ai/weights.ts";
import type { GameState } from "../src/engine/types.ts";

const STYLES: PlanStyle[] = ["aggro", "combo", "value", "mill"];
const steps = Number(process.env.STEPS ?? 400);
const jobs = Number(process.env.JOBS ?? 4);
const budget = Number(process.env.BUDGET ?? 100);
const maxTurns = Number(process.env.TURNS ?? 60);
const stateFile = process.env.STATE ?? "tune-state.json";
const C = Number(process.env.C ?? 0.15);
const A = Number(process.env.A ?? 0.005);
const PLAYERS = 4;
/** Durée maximale d'une partie (secondes). */
const MAX_SEC = Number(process.env.MAX_SEC ?? 240);

type Theta = Record<string, Weights>;
interface SeatResult {
  style: PlanStyle;
  plus: boolean;
  points: number;
}

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
// DECKS=chemin : decks enregistrés par l'application (decks.json) au lieu de data/decks.
const decks: { name: string; commanders: string[]; cards: { name: string; count: number }[] }[] = process.env.DECKS
  ? JSON.parse(readFileSync(process.env.DECKS, "utf8"))
  : readdirSync("data/decks").sort().map((f) => {
      const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
      return deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "duel");
    });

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

/** Une paire de parties (places échangées) entre les poids « + » et « − ». */
function playPair(k: number, plus: Theta, minus: Theta): SeatResult[] {
  const r = rng(104729 * k + 3);
  const idx = decks.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const table = idx.slice(0, PLAYERS);
  const out: SeatResult[] = [];
  for (const plusSeats of [[0, 2], [1, 3]]) {
    const seats: Record<number, Theta> = {};
    for (let i = 0; i < PLAYERS; i++) seats[i] = plusSeats.includes(i) ? plus : minus;
    setSeatWeights(seats as never);
    let s: GameState = createGame(db, table.map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: decks[d].name, commanders: decks[d].commanders, cards: decks[d].cards } })), "multi", 500000 + k);
    const outAt: (number | null)[] = s.players.map(() => null);
    const t0 = Date.now();
    try {
      let actions = 0;
      // Garde-fou : une partie qui s'éternise (boucle sans fin…) est arrêtée et classée aux points de vie.
      while (s.winner === null && s.turn <= maxTurns && actions < 20000 && Date.now() - t0 < MAX_SEC * 1000) {
        const who = whoMustAct(s);
        if (who === null) break;
        const acts = aiDecide(db, s, who, { budgetMs: budget });
        if (!acts.length) break;
        for (const a of acts) s = applyAction(db, s, a);
        actions += acts.length;
        s.players.forEach((p, i) => {
          if (p.lost && outAt[i] === null) outAt[i] = actions;
        });
      }
    } catch {
      continue; // partie en erreur : ignorée
    }
    const w = s.winner;
    const order = s.players
      .map((p, i) => ({ i, key: i === w ? 1e9 : outAt[i] === null ? 1e8 + p.life : outAt[i]! }))
      .sort((a, b) => b.key - a.key)
      .map((x) => x.i);
    order.forEach((i, rank) => out.push({ style: planOf(s, i, db).style, plus: plusSeats.includes(i), points: PLAYERS - 1 - rank }));
  }
  return out;
}

const clamp = (x: number) => Math.min(4, Math.max(0.25, x));

if (process.argv[2] === "--worker") {
  const { k, plus, minus } = JSON.parse(process.argv[3]);
  const cpu = () => {
    const u = process.cpuUsage();
    return (u.user + u.system) / 1000;
  };
  setAiClock(cpu);
  console.log(JSON.stringify(playPair(k, plus, minus)));
} else {
  let state: { step: number; theta: Theta; history: Theta[] } = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, "utf8"))
    : { step: 0, theta: Object.fromEntries(STYLES.map((st) => [st, { ...DEFAULT_WEIGHTS }])), history: [] };
  const runPair = (k: number, plus: Theta, minus: Theta) =>
    new Promise<SeatResult[]>((done) => {
      const child = spawn(process.execPath, [process.argv[1], "--worker", JSON.stringify({ k, plus, minus })], { stdio: ["ignore", "pipe", "inherit"] });
      let buf = "";
      child.stdout.on("data", (c) => (buf += c));
      // Garde-fou : une décision ou une action qui ne se termine pas (bug du moteur) bloque la partie ; on abandonne la paire.
      const timer = setTimeout(() => {
        console.error(`paire ${k} abandonnée : bloquée plus de ${3 * MAX_SEC} s`);
        child.kill("SIGKILL");
      }, 3 * MAX_SEC * 1000);
      child.on("close", () => {
        clearTimeout(timer);
        try {
          done(JSON.parse(buf.trim().split("\n").pop() ?? "[]"));
        } catch {
          done([]);
        }
      });
    });
  while (state.step < steps) {
    const t0 = Date.now();
    const r = rng(15485863 + state.step);
    const delta: Record<string, Record<string, number>> = {};
    const plus: Theta = {};
    const minus: Theta = {};
    for (const st of STYLES) {
      delta[st] = {};
      plus[st] = { ...state.theta[st] };
      minus[st] = { ...state.theta[st] };
      for (const key of WEIGHT_KEYS) {
        const d = r() < 0.5 ? -1 : 1;
        delta[st][key] = d;
        plus[st][key] = clamp(state.theta[st][key] * (1 + C * d));
        minus[st][key] = clamp(state.theta[st][key] * (1 - C * d));
      }
    }
    const results = (await Promise.all(Array.from({ length: jobs }, (_, j) => runPair(state.step * jobs + j, plus, minus)))).flat();
    const report: string[] = [];
    for (const st of STYLES) {
      const p = results.filter((x) => x.style === st && x.plus).map((x) => x.points);
      const m = results.filter((x) => x.style === st && !x.plus).map((x) => x.points);
      if (!p.length || !m.length) continue;
      const diff = p.reduce((a, b) => a + b, 0) / p.length - m.reduce((a, b) => a + b, 0) / m.length;
      // Gradient estimé (en multiplicateur relatif) : diff / (2 C Δ) ; pas A.
      for (const key of WEIGHT_KEYS) state.theta[st][key] = clamp(state.theta[st][key] * (1 + (A * diff) / (2 * C * delta[st][key])));
      report.push(`${st} ${diff >= 0 ? "+" : ""}${diff.toFixed(2)}`);
    }
    state.step++;
    state.history.push(JSON.parse(JSON.stringify(state.theta)));
    if (state.history.length > 100) state.history.shift();
    writeFileSync(stateFile, JSON.stringify(state, null, 1));
    console.error(`étape ${state.step}/${steps} (${((Date.now() - t0) / 1000).toFixed(0)} s, ${results.length} résultats) : ${report.join(", ")}`);
  }
  // Résultat : moyenne des 100 dernières étapes.
  const avg: Theta = {};
  for (const st of STYLES) {
    avg[st] = { ...DEFAULT_WEIGHTS };
    for (const key of WEIGHT_KEYS) avg[st][key] = Number((state.history.reduce((a, h) => a + h[st][key], 0) / state.history.length).toFixed(3));
  }
  console.log(JSON.stringify(avg, null, 1));
}
