// Relevé des erreurs de l'IA : des parties à 4 joueurs, et à chaque combat ou choix de cible un contrôle simple
// (attaque gratuite manquée, attaquant perdu pour rien, mort évitable par un blocage, sort nuisible sur soi…).
// Ce ne sont que des soupçons : relire quelques exemples avant de corriger.
//
// Lancer :   DECKS=decks.json node scripts/ai-mistakes.ts [parties] [graine]
// Variables : JOBS (défaut 4), BUDGET (ms de processeur par décision, défaut 100), TURNS (défaut 60),
//             AI (dossier d'une autre version de l'IA à relever, pour comparer), OUT (fichier JSONL des relevés),
//             DUMP=dossier (écrit la position de chaque relevé, pour la rejouer)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CardDb } from "../src/shared/cards.ts";
import "../src/engine/compile.ts";
import "../src/engine/cards/index.ts";
import { applyAction, canAttack, cantBeAttacked, attackBanned, attackTaxFor, createGame, whoMustAct } from "../src/engine/game.ts";
import { battlefieldOf, canBlock, cardData, hasKeyword, isCreature, power } from "../src/engine/characteristics.ts";
import { aiDecide as ownDecide, setAiClock } from "../src/engine/ai.ts";
import { permanentValue, safe } from "../src/engine/ai/evaluate.ts";
import { fightOutcome, HARMFUL, livingOpponents, sourceText } from "../src/engine/ai/quick.ts";
import { crackBack } from "../src/engine/ai/combat.ts";
import type { Action, CardInstance, GameState } from "../src/engine/types.ts";

const games = Number(process.argv[2] ?? 12);
const seed0 = Number(process.argv[3] ?? 1);
const jobs = Number(process.env.JOBS ?? 4);
const budget = Number(process.env.BUDGET ?? 100);
const maxTurns = Number(process.env.TURNS ?? 60);

interface Finding {
  kind: string;
  game: number;
  turn: number;
  deck: string;
  text: string;
  cost: number;
}

async function worker(shard: number) {
  const db = JSON.parse(readFileSync("data/cards.json", "utf8")) as CardDb;
  const decks = JSON.parse(readFileSync(process.env.DECKS!, "utf8")) as { name: string; commanders: string[]; cards: { name: string; count: number }[] }[];
  const cpu = () => {
    const u = process.cpuUsage();
    return (u.user + u.system) / 1000;
  };
  let aiDecide = ownDecide;
  setAiClock(cpu);
  if (process.env.AI) {
    const dir = resolve(process.env.AI);
    await import(`${dir}/src/engine/compile.ts`);
    await import(`${dir}/src/engine/cards/index.ts`);
    const other = (await import(`${dir}/src/engine/ai.ts`)) as typeof import("../src/engine/ai.ts");
    other.setAiClock(cpu);
    aiDecide = other.aiDecide;
  }
  for (let g = shard; g < games; g += jobs) {
    let x = (seed0 * 1000 + g) * 7919 + 17;
    const rnd = () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 4294967296);
    const idx = decks.map((_, i) => i).map((i) => [rnd(), i]).sort((a, b) => a[0] - b[0]).slice(0, 4).map((e) => e[1]);
    let s: GameState = createGame(db, idx.map((d, i) => ({ name: `IA ${i + 1}`, deck: decks[d] })), "multi", seed0 * 1000 + g);
    const t0 = Date.now();
    let n = 0;
    const found = (kind: string, st: GameState, who: number, text: string, cost: number) => {
      const f: Finding = { kind, game: g, turn: st.turn, deck: decks[idx[who]].name, text, cost: Math.round(cost * 10) / 10 };
      if (process.env.DUMP) writeFileSync(`${process.env.DUMP}/${g}-${n}-${kind}.json`, JSON.stringify({ f, who, s: { ...st, log: st.log.slice(-30) } }));
      console.log(JSON.stringify(f));
    };
    const val = (st: GameState, i: string) => permanentValue(db, st, st.cards[i]);
    const nm = (st: GameState, i: string) => {
      const c = st.cards[i];
      return `${c.name} ${safe(() => power(db, st, c), 0)}/${safe(() => (cardData(db, c), db && permTough(st, c)), 0)}`;
    };
    const permTough = (st: GameState, c: CardInstance) => safe(() => toughnessOf(st, c), 0);
    const { toughness } = await import("../src/engine/characteristics.ts");
    const toughnessOf = (st: GameState, c: CardInstance) => toughness(db, st, c);
    // Combat en cours : position au moment des attaques, puis des blocages.
    let fight: { s: GameState; me: number; attacks: { attacker: string; defender: number; planeswalker?: string }[]; crackNo: number } | null = null;
    let lastBlock: { s: GameState; who: number; blocks: { blocker: string; attacker: string }[] }[] = [];
    /** Créatures engagées pour attaquer à son dernier tour, par joueur. */
    const sent: Record<number, { s: GameState; attackers: string[] }> = {};
    const lost = s.players.map(() => false);
    try {
      while (s.winner === null && s.turn <= maxTurns && Date.now() - t0 < 240000) {
        const who = whoMustAct(s);
        if (who === null) break;
        const acts = aiDecide(db, s, who, { budgetMs: budget });
        if (!acts.length) break;
        const before = s;
        const last = acts[acts.length - 1];
        for (const a of acts) s = applyAction(db, s, a);
        n++;
        if (last.type === "declareAttackers") {
          const st = before;
          const sending = new Set(last.attacks.map((a) => a.attacker));
          const foes = livingOpponents(st, who).filter((q) => !cantBeAttacked(db, st, q.id) && attackTaxFor(db, st, q.id) === 0 && !attackBanned(st, who, q.id));
          const crack = crackBack(db, { ...st, cards: { ...st.cards, ...Object.fromEntries([...sending].map((i) => [i, { ...st.cards[i], tapped: !hasKeyword(db, st, st.cards[i], "Vigilance") }])) } }, who);
          const able = battlefieldOf(st, who).filter((i) => safe(() => canAttack(db, st, i), false));
          for (const c of able.filter((i) => !sending.has(i.iid))) {
            const pw = power(db, st, c);
            if (pw < 2) continue;
            const free = foes.find((q) => !battlefieldOf(st, q.id).some((b) => !b.tapped && isCreature(cardData(db, b)) && canBlock(db, st, b, c)));
            if (!free) continue;
            // Rester à la maison sert-il à quelque chose ? Dégâts attendus avec et sans elle.
            const risk = crackBack(db, { ...st, cards: { ...st.cards, [c.iid]: { ...c, tapped: true } } }, who);
            if (risk < st.players[who].life * 0.5) found("attaque-gratuite", st, who, `${nm(st, c.iid)} reste ; ${decks[idx[free.id]].name} (${free.life} PV) sans bloqueur ; danger ${risk.toFixed(0)}/${st.players[who].life}`, pw);
          }
          fight = { s: st, me: who, attacks: last.attacks, crackNo: crack };
          lastBlock = [];
          if (last.attacks.length) sent[who] = { s: st, attackers: [...sending].filter((i) => !hasKeyword(db, st, st.cards[i], "Vigilance")) };
          else delete sent[who];
        }
        if (last.type === "declareBlockers") {
          lastBlock.push({ s: before, who, blocks: last.blocks });
          const used = new Set(last.blocks.map((b) => b.blocker));
          const blocked = new Set(last.blocks.map((b) => b.attacker));
          for (const b of battlefieldOf(before, who).filter((i) => !i.tapped && !used.has(i.iid) && isCreature(cardData(db, i)))) {
            for (const a of before.combat!.attacks.filter((a) => a.defender === who && !blocked.has(a.attacker))) {
              const att = before.cards[a.attacker];
              if (!canBlock(db, before, b, att) || hasKeyword(db, before, att, "Menace")) continue;
              const o = fightOutcome(db, before, att, b);
              if (o.blockerSurvives && (o.attackerDies || power(db, before, att) >= 3)) found(o.attackerDies ? "blocage-gagnant-manqué" : "blocage-gratuit-manqué", before, who, `${nm(before, b.iid)} aurait bloqué ${nm(before, att.iid)}`, o.attackerDies ? val(before, att.iid) : power(db, before, att) * 0.5);
            }
          }
        }
        if (last.type === "cast" || last.type === "activate" || (last.type === "choose" && before.pending && (before.pending.kind === "triggerTargets" || before.pending.kind === "spellTargets"))) {
          const targets = last.targets ?? [];
          const p = before.pending;
          const src = last.type !== "choose" ? last.iid : p?.kind === "spellTargets" ? p.iid : p?.kind === "triggerTargets" ? p.item.source : undefined;
          const text = sourceText(db, before, src);
          const label = p?.kind === "triggerTargets" ? p.item.label : src ? before.cards[src]?.name : "";
          if (targets.length) {
            const names = targets.map((t) => (t.kind === "ability" ? "capacité" : t.kind === "player" ? `joueur ${t.player === who ? "MOI" : decks[idx[t.player]].name}` : `${before.cards[t.iid]?.name}${before.cards[t.iid]?.controller === who ? " (à moi)" : ""} [${val(before, t.iid).toFixed(0)}, ${before.cards[t.iid]?.zone}]`));
            const bad = HARMFUL.test(text) && targets.every((t) => (t.kind === "ability" ? false : t.kind === "player" ? t.player === who : before.cards[t.iid]?.controller === who && before.cards[t.iid]?.zone === "battlefield"));
            if (bad) found("nuisible-sur-soi", before, who, `${label} → ${names.join(", ")}`, 1);
            if (/destroy target|exile target|damage to (any )?target/i.test(text)) {
              const t = targets[0];
              if (t.kind === "card" && before.cards[t.iid]?.zone === "battlefield" && before.cards[t.iid].controller !== who) {
                const here = val(before, t.iid);
                const type = (i: CardInstance) => cardData(db, i).typeLine.match(/Creature|Artifact|Enchantment|Planeswalker|Land/)?.[0];
                const best = before.battlefield.map((i) => before.cards[i]).filter((i) => i.controller !== who && type(i) === type(before.cards[t.iid])).map((i) => ({ i, v: val(before, i.iid) })).sort((a, b) => b.v - a.v)[0];
                if (best.v > here * 1.6 + 2) found("petite-cible", before, who, `${label} → ${names.join(", ")} au lieu de ${best.i.name} [${best.v.toFixed(0)}]`, best.v - here);
              }
            }
          }
        }
        // Fin du combat : bilan des pertes.
        if (fight && (s.turn !== fight.s.turn || !["beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage"].includes(s.step))) {
          const f = fight;
          fight = null;
          const dead = (st: GameState, i: string) => st.cards[i] && s.cards[i]?.zone !== "battlefield";
          if (f.attacks.length) {
            const mineLost = f.attacks.map((a) => a.attacker).filter((i) => dead(f.s, i));
            const theirs = f.s.battlefield.filter((i) => f.s.cards[i].controller !== f.me && isCreature(cardData(db, f.s.cards[i])) && dead(f.s, i));
            const dmg = f.s.players.reduce((t, q) => t + (q.id === f.me ? 0 : Math.max(0, q.life - s.players[q.id].life)), 0);
            const a = mineLost.reduce((t, i) => t + val(f.s, i), 0);
            const b = theirs.reduce((t, i) => t + val(f.s, i), 0);
            if (a - b - dmg * 0.5 > 3) found("attaque-perdante", f.s, f.me, `perdu ${mineLost.map((i) => nm(f.s, i)).join(", ")} ; tué ${theirs.map((i) => nm(f.s, i)).join(", ") || "rien"} ; ${dmg} blessures ; bloqué par ${lastBlock.flatMap((l) => l.blocks.map((x) => `${nm(l.s, x.blocker)}→${l.s.cards[x.attacker].name}`)).join(", ")}`, a - b - dmg * 0.5);
          }
          for (const l of lastBlock) {
            const mineLost = l.blocks.map((b) => b.blocker).filter((i) => dead(l.s, i));
            const killed = [...new Set(l.blocks.map((b) => b.attacker))].filter((i) => dead(l.s, i));
            const a = mineLost.reduce((t, i) => t + val(l.s, i), 0);
            const b = killed.reduce((t, i) => t + val(l.s, i), 0);
            const inc = l.s.combat!.attacks.filter((x) => x.defender === l.who && !x.planeswalker).reduce((t, x) => t + power(db, l.s, l.s.cards[x.attacker]), 0);
            if (a - b > 4 && inc < l.s.players[l.who].life * 0.6 && !s.players[l.who].lost) found("blocage-perdant", l.s, l.who, `perdu ${mineLost.map((i) => nm(l.s, i)).join(", ")} contre ${l.blocks.map((x) => nm(l.s, x.attacker)).join(", ")} ; attaque ${inc}/${l.s.players[l.who].life} PV`, a - b);
            if (s.players[l.who].lost && !lost[l.who]) {
              const used = new Set(l.blocks.map((b) => b.blocker));
              const idle = battlefieldOf(l.s, l.who).filter((i) => !i.tapped && !used.has(i.iid) && isCreature(cardData(db, i)) && l.s.combat!.attacks.some((x) => x.defender === l.who && canBlock(db, l.s, i, l.s.cards[x.attacker])));
              if (idle.length) found("mort-bloqueurs-libres", l.s, l.who, `mort (${l.s.players[l.who].life} PV) avec ${idle.map((i) => nm(l.s, i.iid)).join(", ")} non utilisés contre ${l.s.combat!.attacks.filter((x) => x.defender === l.who).map((x) => nm(l.s, x.attacker)).join(", ")}`, 20);
            }
          }
        }
        s.players.forEach((q, i) => {
          if (!q.lost || lost[i]) return;
          lost[i] = true;
          const by = s.activePlayer;
          // Mort au combat après avoir engagé ses propres créatures pour attaquer.
          if (sent[i] && by !== i && s.turn - sent[i].s.turn < 4 && s.combat) found("mort-après-attaque", sent[i].s, i, `attaque avec ${sent[i].attackers.map((a) => nm(sent[i].s, a)).join(", ")} à ${sent[i].s.players[i].life} PV, mort ${s.turn - sent[i].s.turn} tour(s) après ; danger prévu ${crackBack(db, { ...sent[i].s, cards: { ...sent[i].s.cards, ...Object.fromEntries(sent[i].attackers.map((a) => [a, { ...sent[i].s.cards[a], tapped: true }])) } }, i).toFixed(0)}`, 20);
        });
      }
    } catch (e) {
      console.log(JSON.stringify({ kind: "erreur", game: g, turn: s.turn, deck: "", text: String((e as Error).stack).slice(0, 400), cost: 0 }));
    }
    console.log(JSON.stringify({ kind: "partie", game: g, turn: s.turn, deck: s.winner === null ? "" : decks[idx[s.winner]].name, text: `${((Date.now() - t0) / 1000).toFixed(0)} s`, cost: 0 }));
  }
}

if (process.argv[4] === "--worker") await worker(Number(process.argv[5]));
else {
  if (process.env.DUMP) mkdirSync(process.env.DUMP, { recursive: true });
  const all: Finding[] = [];
  await Promise.all(
    Array.from({ length: jobs }, (_, k) =>
      new Promise<void>((done) => {
        const child = spawn(process.execPath, [process.argv[1], String(games), String(seed0), "--worker", String(k)], { stdio: ["ignore", "pipe", "inherit"] });
        let buf = "";
        child.stdout.on("data", (c) => {
          buf += c;
          const lines = buf.split("\n");
          buf = lines.pop()!;
          for (const l of lines) if (l.startsWith("{")) all.push(JSON.parse(l));
        });
        child.on("close", () => done());
      }),
    ),
  );
  if (process.env.OUT) writeFileSync(process.env.OUT, all.map((f) => JSON.stringify(f)).join("\n") + "\n");
  const by = new Map<string, Finding[]>();
  for (const f of all) by.set(f.kind, [...(by.get(f.kind) ?? []), f]);
  for (const [k, l] of [...by].sort((a, b) => b[1].length - a[1].length)) console.log(`${k.padEnd(26)} ${String(l.length).padStart(5)}   coût ${l.reduce((t, f) => t + f.cost, 0).toFixed(0)}`);
}
