// IA : décision quand l'IA a la priorité, et point d'entrée aiDecide.
import { scriptFor } from "../cardScripts.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { CardDb, Card } from "../../shared/cards.ts";
import { cardData, battlefieldOf, isLand, power, isCreature, canBlock } from "../characteristics.ts";
import { playableLands, landFaces, canAttack, cantBeAttacked, attackBanned, whoMustAct, decider } from "../game.ts";
import { MAX_LOOP_REPEAT } from "../loop.ts";
import { saiComboPriority, saiHandlesLoop } from "../aiSai.ts";
import { vorelPriority, storageTaps } from "../aiVorel.ts";
import { comboPriority } from "../aiCombo.ts";
import { chainCount, CHAIN_VALUE } from "../aiChain.ts";
import { tezzeretPlan } from "../aiTezzeret.ts";
import { fetchPlan } from "../aiFetch.ts";
import type { GameState, Action, Attack, Block, Pending } from "../types.ts";
import { now, ABILITY_MIN_GAIN, MAX_FOLLOW_DEPTH, DEEP_MIN_GAIN, LAST_MOMENT_PENALTY, type AiOptions, DEFAULT_BUDGET } from "./settings.ts";
import { evaluate, safe, permanentValue, playsNext, redStorageTaps, setFocus, opponentWeights } from "./evaluate.ts";
import { MANA_ABILITY, producedColors, livingOpponents, quickAttacks, forcedDefender, quickChoice, setJudging } from "./quick.ts";
import { tryActions, rollout, simCopy, settledAt, pastStep, fallbackTries } from "./simulate.ts";
import { manaBoosts, castCandidates, abilityCandidates, type Candidate } from "./candidates.ts";
import { crackBack } from "./combat.ts";
import { decidePending, pendingCandidates } from "./pending.ts";
import { tezHelpers } from "./choices.ts";

// ───────────────────────── Priorité ─────────────────────────

/** Pour les scripts de diagnostic : reçoit les coups essayés à chaque décision de priorité. */
let traceHook: ((s: GameState, me: number, tried: { label: string; ability: boolean; gain: number; chosen: boolean }[]) => void) | null = null;
export function setTraceHook(fn: typeof traceHook): void {
  traceHook = fn;
}

/**
 * Répéter la boucle détectée par le moteur : on essaie plusieurs nombres de répétitions
 * et on garde le meilleur (une boucle qui gagne la partie est jouée jusqu'au bout).
 */
function bestLoop(db: CardDb, s: GameState, me: number, deadline: number): Action[] | null {
  const base = evaluate(db, s, me);
  let best: Action[] | null = null;
  let bestScore = base + 0.5;
  // Coût d'une répétition, mesuré sur le premier essai : une boucle chère (des centaines de jetons…)
  // n'est pas essayée 500 fois, sinon la décision peut durer des minutes.
  let perRepeat = 0;
  for (const times of [3, 20, 100, MAX_LOOP_REPEAT]) {
    if (best && now() >= deadline) break;
    if (perRepeat && times * perRepeat > Math.max(deadline - now(), 0) + 1000) break;
    const action: Action = { type: "repeatLoop", player: me, times };
    const t0 = now();
    const next = tryActions(db, s, [action]);
    perRepeat = Math.max(perRepeat, (now() - t0) / times);
    if (!next) continue;
    const end = rollout(db, simCopy(next), settledAt(s.stack.length));
    const sc = evaluate(db, end, me);
    // Plus de répétitions seulement si cela rapporte vraiment plus.
    if (sc > bestScore + 0.5) {
      bestScore = sc;
      best = [action];
    }
    if (sc >= 100000) break;
  }
  return best;
}

/**
 * Terrain qui apporte une couleur qui nous manque : celles du commandant (en zone de commandement)
 * comptent le plus, puis celles des sorts en main. Ex. : Ketria Triome pour lancer Animar ({G}{U}{R}).
 * `after` est la partie où le terrain vient d'être posé : pour une carte double face (Pathway),
 * c'est la face réellement jouée qui compte.
 */
function newColorsBonus(db: CardDb, after: GameState, me: number, landIid: string): number {
  const played = safe(() => cardData(db, after.cards[landIid]), undefined as Card | undefined);
  if (!played) return 0;
  // Face avant d'une carte double face : seulement son texte (cardData garde le texte des deux faces).
  const land = played.faces ? { ...played, typeLine: played.faces[0].typeLine, oracleText: played.faces[0].oracleText } : played;
  const have = new Set<string>();
  for (const inst of battlefieldOf(after, me)) {
    if (inst.iid === landIid) continue;
    const c = safe(() => cardData(db, inst), undefined as Card | undefined);
    if (c && (isLand(c) || MANA_ABILITY.test(c.oracleText))) for (const col of producedColors(c)) have.add(col);
  }
  const colorsOf = (iid: string) => safe(() => cardData(db, after.cards[iid]).manaCost.match(/[WUBRG]/g) ?? [], [] as string[]);
  const fromCommander = new Set(after.players[me].command.flatMap(colorsOf));
  const fromHand = new Set(after.players[me].hand.filter((i) => i !== landIid).flatMap(colorsOf));
  let bonus = 0;
  for (const col of producedColors(land)) {
    if (have.has(col)) continue;
    if (fromCommander.has(col)) bonus += 1.2;
    else if (fromHand.has(col)) bonus += 0.4;
  }
  return bonus;
}

/** Ce que l'IA fait quand elle a la priorité. */
function decidePriority(db: CardDb, s: GameState, me: number, deadline: number): Action[] {
  const startedAt = now();
  const pass: Action[] = [{ type: "pass", player: me }];
  const active = isActive(s, me);
  const main = active && (s.step === "main1" || s.step === "main2") && s.stack.length === 0;
  // Combos du deck Sai (Basalt Monolith + Rings of Brighthearth, Painter's Servant + Grindstone) : joués pas à pas.
  const saiCombo = saiComboPriority(db, s, me);
  if (saiCombo) return saiCombo;
  // Deck Vorel : marqueurs de charge gratuits sur Darksteel Reactor avant de doubler.
  const vorelFirst = safe(() => vorelPriority(db, s, me, permanentValue), null);
  if (vorelFirst) return vorelFirst;
  const topIsMine = s.stack.length > 0 && s.stack[s.stack.length - 1].controller === me;
  if (topIsMine) return pass;
  // Necropotence : en deuxième phase principale, payer des PV jusqu'à sept cartes (main et cartes en attente), sans descendre sous 12 PV.
  if (main && s.step === "main2" && s.players[me].life > 12) {
    const necro = s.battlefield.find((i) => s.cards[i].controller === me && s.cards[i].name === "Necropotence");
    const waiting = (s.delayed ?? []).filter((d) => d.key === "edNecro" && d.controller === me).length;
    if (necro && s.players[me].hand.length + waiting < 7 && s.players[me].library.length > 10) return [{ type: "activate", player: me, iid: necro, ability: 0, x: 0, targets: [] }];
  }

  // 0. Un combo gagnant est prêt (Kiki-Jiki + Pestermite, Animar + Ancestral Statue + Walking Ballista…) : on le joue.
  const combo = safe(() => comboPriority(db, s, me), null);
  if (combo) return combo;

  // 0 bis. Une boucle vient d'être détectée (Animar + Ancestral Statue…) : la répéter si elle rapporte.
  const name = s.players[me].name;
  const repeats = s.log.filter((l) => l.turn === s.turn && l.text.startsWith(`${name} répète la boucle`)).length;
  // Une boucle de blessures peut viser chaque adversaire à son tour : autant de répétitions que d'adversaires (plus une).
  const foesLeft = s.players.filter((q) => !q.lost && isOpponent(s, me, q.id)).length;
  if (s.loopOffer?.player === me && !s.pending && repeats < Math.max(2, foesLeft + 1) && !saiHandlesLoop(s)) {
    const loop = bestLoop(db, s, me, deadline);
    if (loop) return loop;
  }

  // 0 ter. Avant le combat : si une attaque tue un adversaire dès maintenant, on y va tout de suite
  // (inutile de poser ses autres cartes d'abord ; elles attendront la deuxième phase principale).
  if (main && s.step === "main1" && safe(() => lethalAttack(db, s, me, deadline), false)) return pass;

  // 1. Phase principale : un terrain d'abord.
  if (main) {
    const lands = safe(() => playableLands(db, s, me), [] as string[]);
    if (lands.length) {
      let bestLand: Action[] | null = null;
      let bestScore = -Infinity;
      const distinctLands = new Set(lands.map((i) => s.cards[i]?.name)).size;
      for (const [iid, back] of lands.flatMap((iid) => safe(() => landFaces(db, s.cards[iid]), [false]).map((b) => [iid, b] as const))) {
        const actions: Action[] = [{ type: "playLand", player: me, iid, back }];
        const next = tryActions(db, simCopy(s), actions);
        if (!next) continue;
        const end = rollout(db, next, settledAt(0));
        // Un terrain qui arrive dégagé vaut un peu plus (on pourra s'en servir tout de suite).
        const landInst = end.cards[iid];
        let sc = evaluate(db, end, me) + (landInst && landInst.zone === "battlefield" && !landInst.tapped ? 0.5 : 0) + newColorsBonus(db, next, me, iid);
        // Ce que le terrain permet de lancer tout de suite (Forêt puis Birds of Paradise au tour 1…).
        if (distinctLands > 1 && now() < deadline && end.priority === me && !end.pending && !end.stack.length) {
          const follow = bestFollowUp(db, end, me, now() + (deadline - now()) / lands.length);
          if (follow > 0) sc += 0.9 * follow;
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestLand = actions;
        }
      }
      if (bestLand) return bestLand;
    }
  }

  // 1 bis. Fetchlands : cassés dès la phase principale (avant les sorts) ou au dernier moment, pour les couleurs qui manquent
  // (avec Yavimaya, Cradle of Growth, le fetchland donnait déjà {G} et l'IA ne le cassait jamais : pas de rouge pour Animar).
  const fetch = safe(() => fetchPlan(db, s, me, { main, lastMoment: isLastMoment(s, me) && s.stack.length === 0 }), null);
  if (fetch) return fetch;

  // 1 ter. Electro, Ashling : à l'étape de fin, on engage les sources de mana rouge restées inutilisées.
  // Le mana reste dans la réserve (sorts X, éphémères, déclenchement d'Electro s'il meurt pendant le tour adverse)
  // et les terrains se dégagent à notre prochain tour : le mana d'un tour n'est jamais perdu.
  if (s.step === "end" && s.stack.length === 0 && !s.pending && (active || playsNext(s, me))) {
    const taps = redStorageTaps(db, s, me);
    if (taps.length) {
      const stored = tryActions(db, simCopy(s), taps);
      if (stored) return taps;
    }
  }

  // 1 quater. Terrains de stockage restés dégagés à la fin du tour du joueur qui nous précède : un marqueur de plus.
  if (!active && s.step === "end" && playsNext(s, me)) {
    const storage = safe(() => storageTaps(db, s, me), []);
    if (storage.length) return storage;
  }

  // 2. Quand agir à vitesse d'éphémère ?
  const opponentOnStack = s.stack.length > 0 && !topIsMine;
  const endOfOpponentTurn = !active && s.step === "end" && s.stack.length === 0;
  const combatTrick = s.step === "declareBlockers" && s.stack.length === 0 && !!s.combat?.attacks.length;
  const instantWindow = opponentOnStack || endOfOpponentTurn || combatTrick;
  if (!main && !instantWindow) return pass;

  const boosts = manaBoosts(db, s, me);
  let candidates = [...castCandidates(db, s, me, !main, boosts), ...abilityCandidates(db, s, me, !main, boosts)];
  // Pendant son tour, avant la phase principale (entretien, pioche…), le mana du tour est gardé pour les cartes de la main :
  // une capacité payée en mana attend la phase principale (après les sorts) ou le combat.
  if (active && (s.step === "untap" || s.step === "upkeep" || s.step === "draw")) candidates = candidates.filter((c) => !c.deferrable);
  if (!candidates.length) return pass;

  // Avant le combat, on garde en main les Ninjas qu'un petit attaquant permettra de poser par ninjutsu.
  if (active && s.step === "main1" && battlefieldOf(s, me).some((i) => safe(() => canAttack(db, s, i) && cardData(db, i).cmc <= 3 && !cardData(db, i).typeLine.includes("Ninja"), false)))
    candidates = candidates.filter((c) => {
      const a = c.actions[c.actions.length - 1];
      return a.type !== "cast" || s.cards[a.iid]?.zone !== "hand" || !safe(() => scriptFor(db, cardData(db, s.cards[a.iid])).activated.some((x) => !!x.cost.sacrifice?.toHand), false);
    });
  // Ninjutsu : la simulation s'arrête avant les blessures et ne voit pas son intérêt ; on le fait d'office
  // en renvoyant l'attaquant le moins cher (jamais un Ninja plus cher que celui qui arrive).
  if (combatTrick && active) {
    const value = (iid: string) => safe(() => cardData(db, s.cards[iid]).cmc + (s.cards[iid].name.startsWith("Yuriko") ? 10 : 0) + (s.cards[iid].isCommander ? 5 : 0), 0);
    const swaps = candidates.flatMap((c) => {
      const a = c.actions[c.actions.length - 1];
      if (a.type !== "activate" || !c.label.includes("Ninjutsu") || !a.costChoices?.length) return [];
      const back = a.costChoices[0];
      const better = value(a.iid) - value(back);
      const isNinjaBack = safe(() => cardData(db, s.cards[back]).typeLine.includes("Ninja"), false);
      return s.cards[back].isToken || (isNinjaBack && better <= 0) || value(back) > 4 ? [] : [{ c, score: better }];
    });
    swaps.sort((a, b) => b.score - a.score);
    if (swaps.length) return swaps[0].c.actions;
  }

  // Tezzeret the Seeker : tuteur d'abord (−X), et seulement une fois le reste joué, sauf pièce de combo à aller chercher.
  const tez = main ? safe(() => tezzeretPlan(db, s, me, candidates.map((c) => c.actions), tezHelpers()), null) : null;
  if (tez?.now) return tez.now;
  if (tez) {
    candidates = candidates.filter((c) => !tez.held(c.actions));
    if (!candidates.length) return tez.later ?? pass;
  }

  // Horizon commun : en phase principale, la pile vidée ; sinon la fin de l'étape (ou du combat).
  const depth = s.stack.length;
  // Un de nos sorts attend sous l'objet adverse (ward, « contrecarrez à moins de payer {N} ») : on regarde jusqu'à ce qu'il se résolve.
  // Sinon, répondre au ward avec le mana gardé pour le payer (Lightning Bolt au visage) semblait gratuit : le sort contrecarré ne se voyait pas.
  let mineBelow = -1;
  for (let k = depth - 2; k >= 0 && mineBelow < 0; k--) if (s.stack[k].controller === me) mineBelow = k;
  const horizon = main ? settledAt(0) : opponentOnStack ? settledAt(mineBelow >= 0 ? mineBelow : depth - 1) : pastStep(s);
  const base = rollout(db, simCopy(s), horizon);
  const baseScore = main ? evaluate(db, s, me) : evaluate(db, base, me);

  // Les sorts les plus chers d'abord : ils utilisent mieux le mana si le temps manque.
  const costOfCandidate = (c: Candidate) => {
    const last = c.actions[c.actions.length - 1];
    const iid = last.type === "cast" || last.type === "activate" ? last.iid : "";
    return safe(() => cardData(db, s.cards[iid]).cmc, 0);
  };
  // Premier passage : une seule version (meilleures cibles rapides) de chaque sort ou capacité ;
  // les autres choix de cibles viennent ensuite, s'il reste du temps.
  const firstOf = new Set<string>();
  const primary: Candidate[] = [];
  const secondary: Candidate[] = [];
  for (const c of candidates) {
    const last = c.actions[c.actions.length - 1];
    const key = last.type === "activate" ? `${last.iid}#${last.ability}` : `${c.label}`;
    if (firstOf.has(key)) secondary.push(c);
    else {
      firstOf.add(key);
      primary.push(c);
    }
  }
  primary.sort((a, b) => costOfCandidate(b) - costOfCandidate(a));
  candidates.length = 0;
  candidates.push(...primary, ...secondary);

  // Fin du tour du joueur qui nous précède : le dernier moment pour engager ou sacrifier nos créatures
  // (elles se dégagent aussitôt) et pour casser un bibelot (la carte arrive à notre entretien).
  const lastMomentNow = isLastMoment(s, me);
  const refDanger = lastMomentNow ? 0 : safe(() => crackBack(db, main ? s : base, me), 0);
  const baseKills = kills(s, base, me);
  // Animar, Sai : combien de sorts déclencheurs on peut encore enchaîner ce tour (voir aiChain.ts).
  const chainBase = main ? safe(() => chainCount(db, s, me), 0) : 0;
  const tried: { c: Candidate; play: Action[]; end: GameState; gain: number }[] = [];
  for (const c of candidates) {
    if (now() >= deadline) break;
    const r = simulateCandidate(db, s, me, c, depth, horizon);
    if (!r) continue;
    // Un adversaire tué (ou la partie gagnée) : on le fait tout de suite, sans chercher plus loin.
    if (!baseKills && kills(s, r.end, me)) return r.play;
    let gain = evaluate(db, r.end, me) - baseScore;
    if (c.ability) gain -= ABILITY_MIN_GAIN;
    if (main) gain += CHAIN_VALUE * (safe(() => chainCount(db, r.end, me), 0) - chainBase);
    if (c.lastMoment && !lastMomentNow) gain -= lastMomentCost(db, r.end, me, refDanger);
    tried.push({ c, play: r.play, end: r.end, gain });
  }

  // Deuxième coup : en phase principale, un coup sans gain immédiat peut préparer le suivant
  // (Urza : payer {5} pour une carte gratuite, Paradox Engine qui dégage tout…). On regarde,
  // pour les coups les plus prometteurs, le meilleur coup qu'ils permettent ensuite.
  // S'il reste plus de la moitié du temps, on regarde plus loin (jusqu'à quatre coups à la suite)
  // pour les trois meilleurs : approfondissement progressif, jamais au-delà du temps donné.
  if (main) {
    const promising = [...tried].sort((a, b) => b.gain - a.gain).slice(0, 6);
    const own = (t: (typeof tried)[number]) =>
      t.end.priority === me && isActive(t.end, me) && !t.end.pending && !t.end.stack.length && t.end.step === s.step;
    const immediate = new Map(promising.map((t) => [t, t.gain]));
    // Une capacité qui ne rapporte rien par elle-même (Lightning Greaves rééquipée, va-et-vient gratuit…)
    // ne vaut que ce qu'elle débloque en plus de ce qu'on peut déjà faire maintenant : sinon, en regardant
    // « un coup plus loin » à chaque fois, l'IA la rejouerait sans fin sans jamais avancer.
    const bestNow = Math.max(0, ...tried.map((t) => t.gain));
    const credit = (t: (typeof tried)[number], follow: number) => (t.c.ability && immediate.get(t)! <= 0 ? Math.max(0, follow - bestNow) : follow);
    const follows = new Map<(typeof tried)[number], number>();
    for (const t of promising) {
      if (now() >= deadline) break;
      if (!own(t)) continue;
      const follow = credit(t, bestFollowUp(db, t.end, me, deadline));
      follows.set(t, follow);
      if (follow > 0) t.gain += 0.9 * follow;
    }
    for (let level = 2; level <= MAX_FOLLOW_DEPTH; level++) {
      if (now() >= startedAt + (deadline - startedAt) / 2) break;
      // Un niveau n'est retenu que s'il est fini pour tous : sinon les coups déjà approfondis seraient avantagés.
      const top = [...follows.keys()].sort((a, b) => b.gain - a.gain).slice(0, 3);
      const deeper = top.map((t) => credit(t, bestFollowUp(db, t.end, me, deadline, level)));
      if (now() >= deadline) break;
      top.forEach((t, k) => {
        if (deeper[k] > (follows.get(t) ?? 0) + DEEP_MIN_GAIN / 2) {
          follows.set(t, deeper[k]);
          t.gain = immediate.get(t)! + 0.9 * deeper[k];
        }
      });
    }
  }

  // Pendant son tour, les cartes de la main d'abord : une capacité payée en mana à vitesse d'éphémère
  // (doubler les marqueurs, Adaptation…) attend le mana qui reste, sauf si aucun sort ne rapporte.
  const spellFirst = main && active && tried.some((t) => !t.c.ability && t.gain > 0);
  let best: (typeof tried)[number] | null = null;
  for (const t of tried) if (!(spellFirst && t.c.deferrable) && t.gain > (best?.gain ?? 0) + 1e-6) best = t;
  traceHook?.(s, me, tried.map((t) => ({ label: t.c.label, ability: !!t.c.ability, gain: t.gain, chosen: t === best })));
  if (best) return best.play;
  if (tez?.later) return tez.later;
  return pass;
}

/**
 * Depuis la phase principale 1 : une attaque simple (tout le monde sur un adversaire, ou l'attaque rapide)
 * tue-t-elle un adversaire, bloqueurs compris ?
 */
function lethalAttack(db: CardDb, s: GameState, me: number, deadline: number): boolean {
  const attackers = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
  if (!attackers.length) return false;
  const total = attackers.reduce((n, i) => n + Math.max(0, safe(() => power(db, s, i), 0)), 0);
  const commander = Math.max(0, ...attackers.filter((i) => i.isCommander).map((i) => safe(() => power(db, s, i), 0)));
  const foes = livingOpponents(s, me);
  // Filtre rapide : assez de force pour les points de vie d'un adversaire (ou pour finir aux blessures de commandant).
  if (!foes.some((q) => total >= q.life || (commander > 0 && commander + Math.max(0, ...Object.values(q.commanderDamage)) >= 21))) return false;
  const combatSteps = ["declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat", "main2", "end", "cleanup"];
  const atCombat = rollout(db, simCopy(s), (t) => t.pending?.kind === "declareAttackers" || t.turn !== s.turn || combatSteps.includes(t.step), 40);
  if (atCombat.pending?.kind !== "declareAttackers" || atCombat.pending.player !== me) return false;
  const able = battlefieldOf(atCombat, me).filter((i) => safe(() => canAttack(db, atCombat, i), false));
  const plans: Attack[][] = [quickAttacks(db, atCombat, me)];
  for (const q of foes) {
    if (safe(() => cantBeAttacked(db, atCombat, q.id), false) || attackBanned(atCombat, me, q.id)) continue;
    plans.push(able.filter((i) => !i.cantAttack?.includes(q.id)).map((i) => ({ attacker: i.iid, defender: forcedDefender(atCombat, i, me) ?? q.id })));
  }
  for (const attacks of plans) {
    if (now() >= deadline) return false;
    if (!attacks.length) continue;
    let t = tryActions(db, simCopy(atCombat), [{ type: "declareAttackers", player: me, attacks }]);
    if (!t) continue;
    // Les défenseurs bloquent au pire pour nous : chaque bloqueur arrête le plus gros attaquant qu'il peut bloquer
    // (bloqueurs sacrifiés compris), pour ne pas renoncer à ses cartes sur une attaque qui ne tuera pas.
    const done = pastStep({ ...t, step: "declareAttackers" });
    for (let k = 0; k < 6 && t; k++) {
      t = rollout(db, t, (u) => done(u) || u.pending?.kind === "declareBlockers", 200);
      if (t.pending?.kind !== "declareBlockers") break;
      const blocks = worstBlocks(db, t, t.pending.player);
      t = tryActions(db, t, [{ type: "declareBlockers", player: t.pending.player, blocks }]) ?? tryActions(db, t, quickChoice(db, t, t.pending));
    }
    if (!t) continue;
    const end = rollout(db, t, done, 200);
    if (kills(s, end, me)) return true;
  }
  return false;
}

/** Blocages les plus gênants pour l'attaquant : chaque créature bloque le plus gros attaquant qu'elle peut arrêter. */
function worstBlocks(db: CardDb, s: GameState, defender: number): Block[] {
  const attackers = (s.combat?.attacks ?? [])
    .filter((a) => a.defender === defender && !a.planeswalker)
    .map((a) => s.cards[a.attacker])
    .filter(Boolean)
    .sort((a, b) => safe(() => power(db, s, b), 0) - safe(() => power(db, s, a), 0));
  const free = new Set(attackers.map((a) => a.iid));
  const blocks: Block[] = [];
  for (const b of battlefieldOf(s, defender).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false))) {
    const target = attackers.find((a) => free.has(a.iid) && safe(() => canBlock(db, s, b, a), false));
    if (!target) continue;
    free.delete(target.iid);
    blocks.push({ blocker: b.iid, attacker: target.iid });
  }
  return blocks;
}

/** C'est la fin du tour du joueur qui nous précède (on joue juste après). */
function isLastMoment(s: GameState, me: number): boolean {
  return !isActive(s, me) && (s.step === "end" || s.step === "cleanup") && safe(() => playsNext(s, me), false);
}

/** Ce que coûte une capacité de dernier moment jouée maintenant : un peu de souplesse, et les blessures qu'on ne pourra plus bloquer. */
function lastMomentCost(db: CardDb, end: GameState, me: number, refDanger: number): number {
  const danger = safe(() => crackBack(db, end, me), refDanger);
  return LAST_MOMENT_PENALTY + 0.35 * Math.max(0, danger - refDanger);
}

/** Le coup a tué un adversaire encore en vie avant, ou gagné la partie. */
function kills(before: GameState, after: GameState, me: number): boolean {
  if (after.players[me]?.lost) return false;
  if (after.winner === me) return true;
  return after.players.some((q) => isOpponent(after, me, q.id) && q.lost && !before.players[q.id].lost);
}

/** Joue un coup candidat sur une copie et laisse la situation se dénouer. */
export function simulateCandidate(db: CardDb, s: GameState, me: number, c: Candidate, depth: number, horizon: (t: GameState) => boolean): { play: Action[]; end: GameState } | null {
  let next = tryActions(db, simCopy(s), c.actions);
  let play = c.actions;
  if (!next) {
    // Le mana a déclenché une capacité (City of Brass…) qui bloque un sort de rituel :
    // on engage d'abord, on laisse la capacité se résoudre, puis on lance le sort au coup suivant.
    const taps = c.actions.slice(0, -1);
    if (!taps.length) return null;
    const tapped = tryActions(db, simCopy(s), taps);
    if (!tapped) return null;
    const calm = rollout(db, tapped, (t) => settledAt(depth)(t) || t.step !== s.step);
    if (calm.step !== s.step || calm.priority !== me) return null;
    next = tryActions(db, calm, [c.actions[c.actions.length - 1]]);
    if (!next) return null;
    play = taps;
  }
  return { play, end: rollout(db, next, horizon) };
}

/**
 * Meilleur gain d'une suite de coups joués juste après : un seul coup (depth = 1),
 * ou jusqu'à `depth` coups à la suite (pour les 3 meilleurs de chaque niveau), chaque coup suivant compté à 90 %.
 */
export function bestFollowUp(db: CardDb, s: GameState, me: number, deadline: number, depth = 1): number {
  const base = evaluate(db, s, me);
  const boosts = manaBoosts(db, s, me);
  const options = [...castCandidates(db, s, me, false, boosts), ...abilityCandidates(db, s, me, false, boosts)];
  // Une version par sort ou capacité, les plus chers d'abord.
  const seen = new Set<string>();
  const list = options.filter((c) => {
    const last = c.actions[c.actions.length - 1];
    const key = last.type === "activate" ? `${last.iid}#${last.ability}` : c.label;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let best = 0;
  const results: { gain: number; end: GameState }[] = [];
  for (const c of list.slice(0, 10)) {
    if (now() >= deadline) break;
    const r = simulateCandidate(db, s, me, c, 0, settledAt(0));
    if (!r) continue;
    if (kills(s, r.end, me)) return evaluate(db, r.end, me) - base;
    const gain = evaluate(db, r.end, me) - base - (c.ability ? ABILITY_MIN_GAIN : 0) - (c.lastMoment ? LAST_MOMENT_PENALTY : 0);
    if (gain > best) best = gain;
    results.push({ gain, end: r.end });
  }
  if (depth > 1) {
    for (const r of results.sort((a, b) => b.gain - a.gain).slice(0, 3)) {
      if (now() >= deadline) break;
      const e = r.end;
      if (e.priority !== me || !isActive(e, me) || e.pending || e.stack.length || e.step !== s.step) continue;
      const follow = bestFollowUp(db, e, me, deadline, depth - 1);
      // Seule une vraie suite compte (un sort qui devient possible…) : pas une chaîne de petits gains de capacités.
      if (follow > DEEP_MIN_GAIN && r.gain + 0.9 * follow > best) best = r.gain + 0.9 * follow;
    }
  }
  return best;
}

/**
 * Décision de l'IA pour le joueur `me` : la liste d'actions à appliquer (souvent une seule,
 * ou les engagements de mana suivis du sort). Renvoie [] si ce n'est pas à `me` d'agir.
 */
export function aiDecide(db: CardDb, s: GameState, me: number, opts: AiOptions = {}): Action[] {
  if (whoMustAct(s) !== me) return [];
  const deadline = now() + (opts.budgetMs ?? DEFAULT_BUDGET);
  // Pendant un tour contrôlé, `me` est le joueur visé : ses coups sont choisis pour le plus grand bien de son contrôleur.
  const judge = safe(() => decider(s, me), me);
  setJudging(judge !== me ? { acting: me, judge } : null);
  setFocus({ me: judge, weights: opponentWeights(s, judge, db) });
  let actions: Action[];
  try {
    actions = s.pending ? decidePending(db, s, s.pending, deadline) : decidePriority(db, s, me, deadline);
  } finally {
    setFocus(null);
    setJudging(null);
  }
  // Répéter une boucle (combo) : pas de vérification, trop coûteuse avec des centaines de répétitions ;
  // le moteur arrête proprement la répétition si un tour de boucle échoue.
  // On vérifie seulement qu'un tour de boucle se rejoue.
  if (actions.length === 1 && actions[0].type === "repeatLoop" && s.loopOffer?.player === me) {
    if (tryActions(db, s, [{ ...actions[0], times: 1 }])) return actions;
    actions = [{ type: "pass", player: me }];
  }
  // Dernière vérification : si le moteur refuse, on se rabat sur un coup sûr.
  if (tryActions(db, s, actions)) return actions;
  if (s.pending) {
    const quick = quickChoice(db, s, s.pending);
    if (tryActions(db, s, quick)) return quick;
    const fb = fallbackActions(db, s, s.pending);
    if (fb) return fb;
    return [];
  }
  return [{ type: "pass", player: me }];
}

/** Variante de fallbackChoice qui renvoie les actions plutôt que l'état. */
function fallbackActions(db: CardDb, s: GameState, p: Pending): Action[] | null {
  for (const actions of [...pendingCandidates(db, s, p), ...fallbackTries(db, s, p)]) if (tryActions(db, s, actions)) return actions;
  return null;
}
