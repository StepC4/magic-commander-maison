// IA : choix des attaques et des blocages.
import { weightsFor } from "./weights.ts";
import { sameTeam } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import { withFrozenState, battlefieldOf, isCreature, cardData, abilitiesLost, hasKeyword, power, isLand, isPlaneswalker, canBlock } from "../characteristics.ts";
import { cantBeAttacked, attackTaxFor, attackBanned, canAttack } from "../game.ts";
import type { GameState, Attack, CardInstance, Block } from "../types.ts";
import { now, ABILITY_MIN_GAIN } from "./settings.ts";
import { safe, evaluate } from "./evaluate.ts";
import { isGroupHug, hugAttackPenalty } from "./groupHug.ts";
import { livingOpponents, forcedDefender, quickAttacks, quickBlocks } from "./quick.ts";
import { tryActions, simCopy, rollout, pastStep, settledAt } from "./simulate.ts";
import { abilityCandidates, type Candidate } from "./candidates.ts";
import { simulateCandidate } from "./priority.ts";

// ───────────────────────── Combat ─────────────────────────

/**
 * Estimation des dégâts que les adversaires peuvent nous infliger avant notre prochain tour.
 * Chaque adversaire attaque pendant son propre tour : nos créatures dégagées peuvent bloquer à chaque fois.
 * En multijoueur, on compte surtout l'adversaire le plus dangereux (les autres ne nous visent pas forcément).
 */
export function crackBack(db: CardDb, s: GameState, me: number): number {
  return withFrozenState(s, () => crackBackFrozen(db, s, me));
}

function crackBackFrozen(db: CardDb, s: GameState, me: number): number {
  const guards = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false)).length;
  // Blazing Archon : personne ne peut nous attaquer.
  if (safe(() => cantBeAttacked(db, s, me), false)) return 0;
  const tax = safe(() => attackTaxFor(db, s, me), 0);
  const bridges = s.battlefield.map((i) => s.cards[i]).filter((b) => b?.name === "Ensnaring Bridge" && !safe(() => abilitiesLost(db, s, b), false));
  const threats = livingOpponents(s, me).map((q) => {
    // Orzhov Advokist : ce joueur ne peut pas nous attaquer jusqu'à notre prochain tour.
    if (attackBanned(s, q.id, me)) return 0;
    let attackers = battlefieldOf(s, q.id)
      .filter((i) => safe(() => isCreature(cardData(db, i)), false) && !safe(() => hasKeyword(db, s, i, "Defender"), false))
      .map((i) => ({ inst: i, pw: Math.max(0, safe(() => power(db, s, i), 0)) }))
      // Ensnaring Bridge : les créatures de force supérieure à la main de son contrôleur ne peuvent pas attaquer.
      .filter(({ pw }) => !bridges.some((b) => pw > s.players[b.controller].hand.length))
      .sort((a, b) => b.pw - a.pw);
    // Ghostly Prison, Propaganda, Sphere of Safety : il faut payer chaque attaquant avec ses terrains.
    if (tax > 0) attackers = attackers.slice(0, Math.floor(battlefieldOf(s, q.id).filter((i) => safe(() => isLand(cardData(db, i)), false)).length / tax));
    // Chaque bloqueur arrête une attaque (la plus grosse).
    const through = attackers.slice(guards);
    // Un commandant non bloqué qui atteindrait 21 blessures de commandant tue quels que soient nos points de vie.
    const cmd = s.players[me].commanderDamage;
    if (through.some(({ inst, pw }) => inst.isCommander && pw > 0 && (cmd[inst.iid] ?? 0) + pw >= 21)) return s.players[me].life;
    return through.reduce((a, b) => a + b.pw, 0);
  });
  if (!threats.length) return 0;
  threats.sort((a, b) => b - a);
  return threats[0] + threats.slice(1).reduce((a, b) => a + b, 0) * 0.25;
}

function combatScore(db: CardDb, s: GameState, me: number): number {
  let v = evaluate(db, s, me);
  if (s.players[me].lost || s.winner !== null) return v;
  const danger = crackBack(db, s, me);
  const life = s.players[me].life;
  // Une contre-attaque mortelle est très grave ; sinon on compte une partie des dégâts attendus.
  if (danger >= life) v -= 40 + (danger - life);
  else v -= danger * 0.35 * weightsFor(db, s, me).crack;
  return v;
}

function simulateAttack(db: CardDb, s: GameState, me: number, attacks: Attack[], reserve?: Map<string, number>): number | null {
  const next = tryActions(db, simCopy(s), [{ type: "declareAttackers", player: me, attacks }]);
  if (!next) return null;
  const end = rollout(db, next, pastStep({ ...next, step: "declareAttackers" }), 200);
  // Une créature qui attaque (sans vigilance) reste engagée : elle ne pourra plus utiliser sa capacité {T} plus tard.
  let lost = 0;
  if (reserve?.size) for (const a of attacks) if (reserve.has(a.attacker) && !safe(() => hasKeyword(db, s, s.cards[a.attacker], "Vigilance"), false)) lost += reserve.get(a.attacker)!;
  return combatScore(db, end, me) - lost - (isGroupHug(s, me) ? hugAttackPenalty(s, end, attacks) : 0);
}

/**
 * Ce que rapporterait la capacité {T} de chaque attaquant possible si elle restait à la maison
 * (Jhoira, Ageless Innovator : deux marqueurs à la fin du tour adverse) : estimé en l'activant sur une copie, hors combat.
 */
function tapReserve(db: CardDb, s: GameState, me: number, attackers: CardInstance[], deadline: number): Map<string, number> {
  const reserve = new Map<string, number>();
  const ids = new Set(attackers.map((i) => i.iid));
  const st: GameState = { ...simCopy(s), pending: null, step: "main2", priority: me, combat: null };
  const base = safe(() => evaluate(db, rollout(db, simCopy(st), settledAt(0)), me), 0);
  for (const c of safe(() => abilityCandidates(db, st, me, true), [] as Candidate[])) {
    if (now() >= deadline) break;
    const last = c.actions[c.actions.length - 1];
    if (!c.tapsCreature || last.type !== "activate" || !ids.has(last.iid)) continue;
    const r = safe(() => simulateCandidate(db, st, me, c, 0, settledAt(0)), null);
    if (!r) continue;
    const gain = safe(() => evaluate(db, r.end, me), base) - base - ABILITY_MIN_GAIN;
    if (gain > (reserve.get(last.iid) ?? 0)) reserve.set(last.iid, gain);
  }
  return reserve;
}

/**
 * Attaques : on part d'un plan simple et on l'améliore créature par créature, en simulant le combat.
 * Chaque créature peut rester, attaquer un adversaire ou attaquer un de ses planeswalkers.
 */
export function chooseAttacks(db: CardDb, s: GameState, me: number, deadline: number): Attack[] {
  const attackers = battlefieldOf(s, me).filter((i) => safe(() => canAttack(db, s, i), false));
  const foes = livingOpponents(s, me);
  if (!attackers.length || !foes.length) return [];
  const reserve = safe(() => tapReserve(db, s, me, attackers, now() + (deadline - now()) / 4), new Map<string, number>());
  // Cible d'une attaque : « p2 » pour le joueur 2, « w<iid> » pour un planeswalker.
  const walkers = foes.flatMap((q) => battlefieldOf(s, q.id)).filter((i) => safe(() => isPlaneswalker(cardData(db, i)), false));
  const options = (inst: CardInstance): (string | null)[] => {
    const forced = forcedDefender(s, inst, me);
    if (forced !== undefined) return [`p${forced}`];
    const players = foes.filter((q) => !inst.cantAttack?.includes(q.id) && !safe(() => cantBeAttacked(db, s, q.id), false) && !attackBanned(s, me, q.id));
    const pws = walkers.filter((w) => !inst.cantAttack?.includes(w.controller) && inst.goadedBy !== w.controller && !attackBanned(s, me, w.controller));
    return [null, ...players.map((q) => `p${q.id}`), ...pws.map((w) => `w${w.iid}`)];
  };
  const toAttack = (attacker: string, target: string): Attack =>
    target.startsWith("w")
      ? { attacker, defender: s.cards[target.slice(1)].controller, planeswalker: target.slice(1) }
      : { attacker, defender: Number(target.slice(1)) };
  const plan = new Map<string, string | null>();
  for (const inst of attackers) plan.set(inst.iid, options(inst)[0]);
  const toAttacks = (m: Map<string, string | null>): Attack[] =>
    [...m].flatMap(([attacker, target]) => (target === null ? [] : [toAttack(attacker, target)]));
  // Plans de départ : personne, l'attaque rapide, tout le monde sur chaque adversaire, puis sur chaque planeswalker.
  const starts: Map<string, string | null>[] = [new Map(plan)];
  const quick = quickAttacks(db, s, me);
  const qm = new Map(plan);
  for (const a of quick) qm.set(a.attacker, `p${a.defender}`);
  starts.push(qm);
  for (const target of [...foes.map((q) => `p${q.id}`), ...walkers.map((w) => `w${w.iid}`)]) {
    const all = new Map(plan);
    for (const inst of attackers) if (options(inst).includes(target)) all.set(inst.iid, target);
    starts.push(all);
  }
  // L'attaque rapide, sauf juste assez de créatures pour abattre chaque planeswalker (les plus petites d'abord).
  for (const w of walkers) {
    const pwPlan = new Map(qm);
    let loyalty = w.counters.loyalty ?? 0;
    const sent = [...attackers]
      .filter((i) => options(i).includes(`w${w.iid}`))
      .sort((a, b) => safe(() => power(db, s, a), 0) - safe(() => power(db, s, b), 0));
    for (const inst of sent) {
      if (loyalty <= 0) break;
      const p = safe(() => power(db, s, inst), 0);
      if (p <= 0) continue;
      pwPlan.set(inst.iid, `w${w.iid}`);
      loyalty -= p;
    }
    starts.push(pwPlan);
  }
  let best = plan;
  let bestScore = -Infinity;
  for (const st of starts) {
    if (now() >= deadline && bestScore > -Infinity) break;
    const sc = simulateAttack(db, s, me, toAttacks(st), reserve);
    if (sc !== null && sc > bestScore) {
      bestScore = sc;
      best = st;
    }
  }
  // Amélioration locale : changer l'affectation d'une créature à la fois.
  let improved = true;
  let rounds = 0;
  while (improved && rounds++ < 3 && now() < deadline) {
    improved = false;
    for (const inst of attackers) {
      if (now() >= deadline) break;
      for (const d of options(inst)) {
        if (best.get(inst.iid) === d) continue;
        const trial = new Map(best);
        trial.set(inst.iid, d);
        const sc = simulateAttack(db, s, me, toAttacks(trial), reserve);
        if (sc !== null && sc > bestScore + 0.01) {
          bestScore = sc;
          best = trial;
          improved = true;
        }
      }
    }
  }
  return bestScore === -Infinity ? quick : toAttacks(best);
}

function simulateBlocks(db: CardDb, s: GameState, me: number, blocks: Block[]): number | null {
  const next = tryActions(db, simCopy(s), [{ type: "declareBlockers", player: me, blocks }]);
  if (!next) return null;
  const end = rollout(db, next, pastStep({ ...next, step: "declareBlockers" }), 200);
  return evaluate(db, end, me);
}

/** Blocages : plan rapide puis améliorations (ajouter, changer ou retirer un bloqueur), en simulant les dégâts. */
export function chooseBlocks(db: CardDb, s: GameState, me: number, deadline: number): Block[] {
  const combat = s.combat;
  if (!combat) return [];
  const incoming = combat.attacks.filter((a) => sameTeam(s, a.defender, me));
  const blockers = battlefieldOf(s, me).filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false));
  if (!incoming.length || !blockers.length) return [];
  const can = new Map<string, string[]>();
  for (const b of blockers) can.set(b.iid, incoming.filter((a) => safe(() => canBlock(db, s, b, s.cards[a.attacker]), false)).map((a) => a.attacker));
  let best: Block[] = [];
  let bestScore = -Infinity;
  for (const start of [[], quickBlocks(db, s, me)]) {
    const sc = simulateBlocks(db, s, me, start);
    if (sc !== null && sc > bestScore) {
      bestScore = sc;
      best = start;
    }
  }
  let improved = true;
  let rounds = 0;
  while (improved && rounds++ < 3 && now() < deadline) {
    improved = false;
    for (const b of blockers) {
      if (now() >= deadline) break;
      const current = best.find((x) => x.blocker === b.iid)?.attacker ?? null;
      for (const target of [null, ...(can.get(b.iid) ?? [])]) {
        if (target === current) continue;
        // Beaucoup d'attaquants (armée de copies) : chaque essai coûte cher, on respecte le temps imparti.
        if (now() >= deadline) break;
        const trial = best.filter((x) => x.blocker !== b.iid);
        if (target) trial.push({ blocker: b.iid, attacker: target });
        const sc = simulateBlocks(db, s, me, trial);
        if (sc !== null && sc > bestScore + 0.01) {
          bestScore = sc;
          best = trial;
          improved = true;
        }
      }
    }
  }
  return best;
}
