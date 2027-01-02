// IA : choix des attaques et des blocages.
import { weightsFor } from "./weights.ts";
import { sameTeam } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import { withFrozenState, combatAmount, toughness, battlefieldOf, isCreature, cardData, abilitiesLost, hasKeyword, power, isLand, isPlaneswalker, canBlock } from "../characteristics.ts";
import { alreadyRazed, capAttacks, vowed, cantBeAttacked, attackTaxFor, attackBanned, canAttack } from "../game.ts";
import type { GameState, Attack, CardInstance, Block } from "../types.ts";
import { attackableBattles } from "../battles.ts";
import { now, ABILITY_MIN_GAIN } from "./settings.ts";
import { safe, evaluate, permanentValue } from "./evaluate.ts";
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
export function crackBack(db: CardDb, s: GameState, me: number, skip?: number): number {
  return withFrozenState(s, () => crackBackFrozen(db, s, me, skip));
}

function crackBackFrozen(db: CardDb, s: GameState, me: number, skip?: number): number {
  const guards = battlefieldOf(s, me)
    .filter((i) => !i.tapped && safe(() => isCreature(cardData(db, i)), false))
    .map((i) => ({ inst: i, tough: Math.max(0, safe(() => toughness(db, s, i), 0)) }))
    .sort((a, b) => a.tough - b.tough);
  // Blazing Archon : personne ne peut nous attaquer.
  if (safe(() => cantBeAttacked(db, s, me), false)) return 0;
  const tax = safe(() => attackTaxFor(db, s, me), 0);
  const bridges = s.battlefield.map((i) => s.cards[i]).filter((b) => b?.name === "Ensnaring Bridge" && !safe(() => abilitiesLost(db, s, b), false));
  const threats = livingOpponents(s, me).filter((q) => q.id !== skip).map((q) => {
    // Orzhov Advokist : ce joueur ne peut pas nous attaquer jusqu'à notre prochain tour.
    if (attackBanned(s, q.id, me)) return 0;
    let attackers = battlefieldOf(s, q.id)
      .filter((i) => safe(() => isCreature(cardData(db, i)), false) && !safe(() => hasKeyword(db, s, i, "Defender"), false))
      .map((i) => ({ inst: i, pw: Math.max(0, safe(() => combatAmount(db, s, i), 0)) }))
      // Ensnaring Bridge : les créatures de force supérieure à la main de son contrôleur ne peuvent pas attaquer.
      .filter(({ pw }) => !bridges.some((b) => pw > s.players[b.controller].hand.length))
      .sort((a, b) => b.pw - a.pw);
    // Ghostly Prison, Propaganda, Sphere of Safety : il faut payer chaque attaquant avec ses terrains.
    if (tax > 0) attackers = attackers.slice(0, Math.floor(battlefieldOf(s, q.id).filter((i) => safe(() => isLand(cardData(db, i)), false)).length / tax));
    // Chaque bloqueur arrête une attaque (la plus grosse qu'il peut bloquer : une créature au sol n'arrête pas un volant).
    const free = [...guards];
    const through: { inst: CardInstance; pw: number }[] = [];
    for (const [k, a] of attackers.entries()) {
      if (!free.length || a.pw <= 0) {
        through.push(a);
        continue;
      }
      // Les petites créatures d'une grande armée : on ne vérifie plus une à une qui peut les bloquer.
      const exact = k < 12;
      const kw = (w: string) => safe(() => hasKeyword(db, s, a.inst, w), false);
      const stoppers = exact ? free.filter((g) => safe(() => canBlock(db, s, g.inst, a.inst), false)) : free;
      const need = exact && kw("Menace") ? 2 : 1;
      if (stoppers.length < need) {
        through.push(a);
        continue;
      }
      // Contre un piétineur, le plus endurant ; sinon le plus petit suffit.
      const trample = exact && kw("Trample");
      const used = trample ? stoppers.slice(-need) : stoppers.slice(0, need);
      for (const g of used) free.splice(free.indexOf(g), 1);
      const over = trample ? a.pw - used.reduce((n, g) => n + (kw("Deathtouch") ? 1 : g.tough), 0) : 0;
      if (over > 0) through.push({ inst: a.inst, pw: over });
    }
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
  // Planeswalkers adverses et batailles que protège un adversaire (« w<iid> » aussi) : on attaque une bataille pour la vaincre (la sienne)
  // ou pour empêcher un adversaire de la retourner (rarement utile : la simulation en juge).
  const walkers = [
    ...foes.flatMap((q) => battlefieldOf(s, q.id)).filter((i) => safe(() => isPlaneswalker(cardData(db, i)), false)),
    ...safe(() => attackableBattles(db, s, me), [] as CardInstance[]),
  ];
  const defenderOf = (w: CardInstance) => w.protector ?? w.controller;
  const options = (inst: CardInstance): (string | null)[] => {
    const forced = forcedDefender(s, inst, me);
    if (forced !== undefined) return [`p${forced}`];
    const players = foes.filter((q) => !inst.cantAttack?.includes(q.id) && !vowed(inst, q.id) && !safe(() => cantBeAttacked(db, s, q.id), false) && !attackBanned(s, me, q.id) && !alreadyRazed(inst, q.id));
    const pws = walkers.filter((w) => (w.protector !== undefined ? inst.goadedBy === undefined : !inst.cantAttack?.includes(w.controller) && !vowed(inst, w.controller) && inst.goadedBy !== w.controller && !attackBanned(s, me, w.controller)));
    return [null, ...players.map((q) => `p${q.id}`), ...pws.map((w) => `w${w.iid}`)];
  };
  const toAttack = (attacker: string, target: string): Attack =>
    target.startsWith("w")
      ? { attacker, defender: defenderOf(s.cards[target.slice(1)]), planeswalker: target.slice(1) }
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
  const force = attackers.reduce((n, i) => n + Math.max(0, safe(() => combatAmount(db, s, i), 0)), 0);
  // Les adversaires qu'une attaque générale peut tuer passent en premier : si le temps manque, c'est le plan à avoir essayé.
  const targets = [...foes].sort((a, b) => Number(force >= b.life) - Number(force >= a.life) || a.life - b.life);
  for (const target of [...targets.map((q) => `p${q.id}`), ...walkers.map((w) => `w${w.iid}`)]) {
    const all = new Map(plan);
    for (const inst of attackers) if (options(inst).includes(target)) all.set(inst.iid, target);
    starts.push(all);
  }
  // L'attaque rapide, sauf juste assez de créatures pour abattre chaque planeswalker ou bataille (les plus petites d'abord).
  for (const w of walkers) {
    const pwPlan = new Map(qm);
    let loyalty = w.protector !== undefined ? (w.counters.defense ?? 0) : (w.counters.loyalty ?? 0);
    const sent = [...attackers]
      .filter((i) => options(i).includes(`w${w.iid}`))
      .sort((a, b) => safe(() => combatAmount(db, s, a), 0) - safe(() => combatAmount(db, s, b), 0));
    for (const inst of sent) {
      if (loyalty <= 0) break;
      const p = safe(() => combatAmount(db, s, inst), 0);
      if (p <= 0) continue;
      pwPlan.set(inst.iid, `w${w.iid}`);
      loyalty -= p;
    }
    starts.push(pwPlan);
  }
  // Créatures identiques (armée de jetons) : deux plans qui n'échangent que des jumelles sont le même plan.
  const kinds = new Map(attackers.map((i) => [i.iid, twinKey(db, s, i)]));
  const seen = new Set<string>();
  const isNew = (m: Map<string, string | null>) => {
    const key = [...m].map(([iid, t]) => `${kinds.get(iid)}>${t}`).sort().join(";");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  let best = plan;
  let bestScore = -Infinity;
  let tries = 0;
  for (const st of starts) {
    // « Personne », l'attaque rapide et l'attaque générale mortelle sont toujours comparées, même sans temps :
    // sinon l'IA restait à la maison devant un adversaire sans défense.
    const must = tries < 2 || (tries === 2 && force >= targets[0].life);
    if (!must && now() >= deadline && bestScore > -Infinity) break;
    tries++;
    if (!isNew(st)) continue;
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
    // D'abord toutes les jumelles ensemble (dix jetons changent de cible d'un coup), puis une créature à la fois.
    const packs = [...new Set(kinds.values())].map((k) => attackers.filter((i) => kinds.get(i.iid) === k)).filter((p) => p.length > 1);
    for (const group of [...packs, ...attackers.map((i) => [i])]) {
      if (now() >= deadline) break;
      for (const d of options(group[0])) {
        if (now() >= deadline) break;
        const trial = new Map(best);
        for (const inst of group) trial.set(inst.iid, d);
        if (!isNew(trial)) continue;
        const sc = simulateAttack(db, s, me, toAttacks(trial), reserve);
        if (sc !== null && sc > bestScore + 0.01) {
          bestScore = sc;
          best = trial;
          improved = true;
        }
      }
    }
  }
  return capAttacks(s, bestScore === -Infinity ? quick : toAttacks(best));
}

/** Deux créatures de même clé sont interchangeables pour le combat (même carte, mêmes force, marqueurs et contraintes). */
function twinKey(db: CardDb, s: GameState, i: CardInstance): string {
  return [i.name, i.copied?.name, safe(() => power(db, s, i), 0), safe(() => toughness(db, s, i), 0) - i.damage, JSON.stringify(i.counters), i.goadedBy, i.mustAttack, i.cantAttack?.join(), i.grants.join(), i.isCommander, s.battlefield.some((o) => s.cards[o]?.attachedTo === i.iid) ? i.iid : ""].join("|");
}

function simulateBlocks(db: CardDb, s: GameState, me: number, blocks: Block[]): number | null {
  const next = tryActions(db, simCopy(s), [{ type: "declareBlockers", player: me, blocks }]);
  if (!next) return null;
  const end = rollout(db, next, pastStep({ ...next, step: "declareBlockers" }), 200);
  const v = evaluate(db, end, me);
  const q = end.players[me];
  // Mort dans tous les cas essayés jusqu'ici : on préfère quand même le blocage qui en laisse passer le moins. La recherche peut
  // alors avancer blocage par blocage jusqu'à la survie (avant, tous se valaient et l'IA finissait par ne plus bloquer du tout).
  if (q.lost) return v + Math.max(-5000, Math.min(0, q.life)) - Math.max(0, ...Object.values(q.commanderDamage).map((d) => d - 20));
  if (end.winner !== null) return v;
  // Les adversaires qui jouent encore avant nous peuvent finir le travail : garder de quoi survivre à leur attaque.
  const danger = crackBack(db, end, me, s.activePlayer);
  return danger >= q.life ? v - 40 - Math.min(40, danger - q.life) : v - danger * 0.35;
}

/**
 * Blocages à plusieurs : pour chacun des trois plus gros attaquants, les deux ou trois créatures les moins précieuses
 * qui le tuent ensemble (ou qui arrêtent une créature avec la menace). La simulation dit si ça vaut le coup.
 */
function gangBlocks(db: CardDb, s: GameState, attackers: (CardInstance | undefined)[], blockers: CardInstance[], can: Map<string, string[]>): Block[][] {
  if (blockers.length < 2) return [];
  return withFrozenState(s, () => {
    const pw = (i: CardInstance) => Math.max(0, safe(() => combatAmount(db, s, i), 0));
    const out: Block[][] = [];
    const big = attackers.filter((i): i is CardInstance => !!i).sort((a, b) => permanentValue(db, s, b) - permanentValue(db, s, a)).slice(0, 3);
    for (const att of big) {
      const left = safe(() => toughness(db, s, att), 0) - att.damage;
      const able = blockers.filter((b) => pw(b) > 0 && can.get(b.iid)?.includes(att.iid)).sort((a, b) => permanentValue(db, s, a) - permanentValue(db, s, b));
      const pick = able.slice(0, 2);
      if (pick.length < 2) continue;
      // Pas assez de force : on ajoute une troisième créature, ou on remplace les plus faibles par les plus fortes.
      const total = (l: CardInstance[]) => l.reduce((n, b) => n + pw(b), 0);
      const strong = [...able].sort((a, b) => pw(b) - pw(a));
      const team = [pick, able.slice(0, 3), strong.slice(0, 2), strong.slice(0, 3)].find((l) => total(l) >= left || l.some((b) => safe(() => hasKeyword(db, s, b, "Deathtouch"), false)));
      if (team) out.push(team.map((b) => ({ blocker: b.iid, attacker: att.iid })));
    }
    return out;
  });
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
  const starts = [[], quickBlocks(db, s, me), ...gangBlocks(db, s, incoming.map((a) => s.cards[a.attacker]), blockers, can)];
  for (const [k, start] of starts.entries()) {
    // Ne pas bloquer et le plan rapide sont toujours comparés, même sans temps.
    if (k >= 2 && now() >= deadline) break;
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
