// Diagnostic : parties à 4 avec un deck imposé (FIRST) à la place 1 ; affiche les décisions de priorité de ce joueur
// en phase principale (main, mana disponible, coups essayés avec leur gain, coup choisi).
// Usage : DECKS=... FIRST="Totor Bill" node scripts/diag-deck.ts [parties] [graine]
import { readFileSync } from "node:fs";
import type { CardDb } from "../src/shared/cards.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, createGame, whoMustAct } from "../src/engine/game.ts";
import { aiDecide, setAiClock } from "../src/engine/ai.ts";
import { setTraceHook } from "../src/engine/ai/priority.ts";
import { battlefieldOf, cardData, isLand } from "../src/engine/characteristics.ts";
import type { GameState } from "../src/engine/types.ts";

const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
const decks: { name: string; commanders: string[]; cards: { name: string; count: number }[] }[] = JSON.parse(readFileSync(process.env.DECKS!, "utf8"));
const games = Number(process.argv[2] ?? 1);
const seed0 = Number(process.argv[3] ?? 1);
const first = decks.find((d) => d.name === process.env.FIRST)!;
const others = decks.filter((d) => d !== first);
setAiClock(() => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
});
let main = true;
setTraceHook((s, me, tried) => {
  if (me !== 0) return;
  if (!(s.step === "main1" || s.step === "main2") || s.stack.length || s.activePlayer !== 0) {
    const c = tried.find((t) => t.chosen);
    if (c) console.log(`  [T${s.turn} ${s.step}, tour de IA ${s.activePlayer + 1}] → ${c.gain.toFixed(2)} ${c.label}`);
    return;
  }
  if (!tried.length) return;
  const p = s.players[0];
  const lands = battlefieldOf(s, 0).filter((i) => { try { return isLand(cardData(db, i)); } catch { return false; } });
  const untapped = battlefieldOf(s, 0).filter((i) => !i.tapped).length;
  console.log(`  [T${s.turn} ${s.step}] PV ${s.players.map((q) => q.life).join("/")} main(${p.hand.length}): ${p.hand.map((i) => s.cards[i].name).join(", ")} | terrains ${lands.length}, permanents dégagés ${untapped}`);
  for (const t of [...tried].sort((a, b) => b.gain - a.gain).slice(0, 8)) console.log(`     ${t.chosen ? "→" : " "} ${t.gain.toFixed(2).padStart(7)} ${t.label}`);
});
for (let g = 0; g < games; g++) {
  const seed = seed0 + g;
  const table = [first, others[(seed * 3) % others.length], others[(seed * 3 + 5) % others.length], others[(seed * 3 + 11) % others.length]];
  console.log(`=== Partie ${seed} : ${table.map((d) => d.name).join(" / ")}`);
  let s: GameState = createGame(db, table.map((d, i) => ({ name: `IA ${i + 1}`, deck: { name: d.name, commanders: d.commanders, cards: d.cards } })), "multi", seed);
  let actions = 0;
  while (s.winner === null && s.turn <= Number(process.env.TURNS ?? 40) && actions < 20000) {
    const who = whoMustAct(s);
    if (who === null) break;
    const acts = aiDecide(db, s, who, { budgetMs: Number(process.env.BUDGET ?? 100) });
    if (!acts.length) break;
    for (const a of acts) s = applyAction(db, s, a);
    actions += acts.length;
  }
  console.log(`=== fin partie ${seed} : tour ${s.turn}, gagnant ${s.winner === null ? "aucun" : `${s.players[s.winner].name} (${table[s.winner].name})`}, PV ${s.players.map((q) => q.life).join("/")}`);
}
