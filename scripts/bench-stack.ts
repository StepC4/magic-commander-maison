// Mesure : longue pile de déclenchements (Mesmeric Orb + Zellix) en Troll à deux têtes, 3 IA + 1 humain qui passe.
// Reproduit la boucle de l'application (arrêts automatiques, puis l'IA réfléchit avec une pause visible).
// Usage : node scripts/bench-stack.ts   (variables : SEED, BUDGET (ms, défaut 1500), DELAY (ms de pause visible, défaut 450),
//   OLD=1 pour le comportement d'avant (pause avant chaque coup de l'IA, pas de mémoire des passes), VERBOSE=1 pour le détail)
import { readFileSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import { parseDeckList } from "../src/shared/deckParser.ts";
import { deckFromParsed } from "../src/shared/deckImport.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide } from "../src/engine/ai.ts";
import { autoAction, passKey } from "../src/engine/autoPass.ts";
import { cardData, isLand } from "../src/engine/characteristics.ts";
import type { Action, GameState } from "../src/engine/types.ts";
import { teamIndex } from "../src/engine/teams.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const budget = Number(process.env.BUDGET ?? 1500);
const seed = Number(process.env.SEED ?? 7);
const load = (f: string) => {
  const parsed = parseDeckList(readFileSync(`data/decks/${f}`, "utf8"));
  const d = deckFromParsed(db, parsed, parsed.commanders[0]?.name ?? f, "multi");
  return { name: d.name, commanders: d.commanders, cards: d.cards };
};
const HUMAN = 1;
const setups = [
  { name: "Stef", deck: load("kenrith-the-returned-king.txt"), team: 0, ai: true },
  { name: "Steph", deck: load("zellix-sanity-flayer.txt"), team: 1 },
  { name: "Antortue", deck: load("electro-assaulting-battery.txt"), team: 0, ai: true },
  { name: "Joe", deck: load("bristly-bill-spine-sower.txt"), team: 1, ai: true },
];
let s: GameState = createGame(db, setups, "multi", seed);
while (s.pending?.kind === "mulligan") s = applyAction(db, s, { type: "keep", player: s.pending.player });
const simple = (st: GameState): GameState => {
  const p = st.pending;
  if (p?.kind === "declareAttackers") return applyAction(db, st, { type: "declareAttackers", player: p.player, attacks: [] });
  if (p?.kind === "declareBlockers") return applyAction(db, st, { type: "declareBlockers", player: p.player, blocks: [] });
  if (p?.kind === "discard") return applyAction(db, st, { type: "discard", player: p.player, iids: st.players[p.player].hand.slice(0, p.count) });
  if (p) return applyAction(db, st, aiDecide(db, st, p.player, { budgetMs: 50 })[0]);
  return applyAction(db, st, { type: "pass", player: st.priority });
};
// Jusqu'à l'étape de fin du tour de l'équipe de Steph.
let guard = 500;
while (!(teamIndex(s, s.activePlayer) === 1 && s.step === "end" && s.turn >= 2 && !s.stack.length && !s.pending) && guard-- > 0) s = simple(s);

function put(player: number, pred: (name: string, land: boolean) => boolean, n: number, tapped = false) {
  const p = s.players[player];
  let k = 0;
  for (const iid of [...p.library, ...p.hand]) {
    if (k >= n) break;
    const inst = s.cards[iid];
    const land = isLand(cardData(db, inst));
    if (!pred(inst.name, land)) continue;
    const list = inst.zone === "library" ? p.library : p.hand;
    list.splice(list.indexOf(iid), 1);
    inst.zone = "battlefield";
    inst.sick = false;
    inst.tapped = tapped;
    inst.controller = player;
    inst.enteredTurn = s.turn - 1;
    s.battlefield.push(iid);
    k++;
  }
}
put(HUMAN, (n) => ["Zellix, Sanity Flayer", "Mesmeric Orb", "Altar of the Brood"].includes(n), 3);
put(HUMAN, (_n, l) => l, 8);
// Commandants en jeu (capacités activables à vitesse instant : Kenrith).
for (const p of [0, 2, 3]) {
  const c = s.players[p].command[0];
  if (!c || process.env.NOCMD) continue;
  s.players[p].command.splice(0, 1);
  Object.assign(s.cards[c], { zone: "battlefield", sick: false, tapped: teamIndex(s, p) === 0, controller: p, enteredTurn: s.turn - 1 });
  s.battlefield.push(c);
}
for (const p of [0, 2, 3]) {
  put(p, (_n, l) => l, 8, teamIndex(s, p) === 0);
  put(p, (_n, l) => !l, 4, teamIndex(s, p) === 0);
  // Quelques cartes en main (éphémères possibles).
  for (let i = 0; i < 3 && s.players[p].library.length; i++) {
    const iid = s.players[p].library.shift()!;
    s.cards[iid].zone = "hand";
    s.players[p].hand.push(iid);
  }
}
s.passUntilTurn = [HUMAN];
const tappedCount = s.battlefield.filter((i) => s.cards[i].tapped).length;

// Boucle de l'application.
const DELAY = Number(process.env.DELAY ?? 450);
// OLD=1 : comportement d'avant (pause avant chaque décision de l'IA, pas de mémoire des passes).
const OLD = !!process.env.OLD;
const passed = new Set<string>();
const isAi = (p: number) => p !== HUMAN;
let aiCalls = 0, aiThink = 0, autoMs = 0, autos = 0, maxStack = 0, resolved = 0, delays = 0;
const t0 = performance.now();
guard = 3000;
while (!(teamIndex(s, s.activePlayer) === 0 && s.step === "main1" && !s.stack.length && !s.pending) && guard-- > 0) {
  maxStack = Math.max(maxStack, s.stack.length);
  const before = s.stack.length;
  const ta = performance.now();
  const a = autoAction(db, s, true, isAi, OLD ? undefined : passed);
  autoMs += performance.now() - ta;
  let actions: Action[];
  if (a) {
    autos++;
    actions = [a];
  } else {
    const who = whoMustAct(s)!;
    if (who === null || who === undefined) { console.log("stop", s.winner, s.step, s.turn, s.log.slice(-5).map((l) => l.text)); break; }
    const tb = performance.now();
    actions = aiDecide(db, s, who, { budgetMs: budget });
    if (isAi(who)) {
      aiThink += performance.now() - tb;
      aiCalls++;
      if (OLD || !(actions.length === 1 && actions[0].type === "pass")) delays += DELAY;
      if (process.env.VERBOSE) { const top = s.stack[s.stack.length - 1]; console.error(`IA ${s.players[who].name} ${Math.round(performance.now() - tb)}ms pile=${s.stack.length} top=${top ? s.players[top.controller].name + ":" + (top.label ?? top.ability ?? "") : "-"} pending=${s.pending?.kind ?? "-"} step=${s.step} → ${actions.map((x) => x.type).join(",")}`); }
    }
    if (!actions.length) actions = [{ type: "pass", player: who }];
  }
  for (const x of actions) {
    const key = !OLD && x.type === "pass" ? passKey(s, x.player) : null;
    if (key) passed.add(key);
    s = applyAction(db, s, x);
  }
  if (s.stack.length < before) resolved += before - s.stack.length;
}
const wall = performance.now() - t0;
const out = { tappedCount, maxStack, resolved, aiCalls, autos, aiThinkMs: Math.round(aiThink), autoPassMs: Math.round(autoMs), pauseMs: delays, totalMs: Math.round(wall + delays), step: s.step, turn: s.turn };
console.log(JSON.stringify(out));
