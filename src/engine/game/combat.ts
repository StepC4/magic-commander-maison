// Moteur : combat (attaquants, bloqueurs, blessures).
import type { CardDb } from "../../shared/cards.ts";
import { isCreature, cardData, abilitiesLost, battlefieldOf, isArtifact, hasKeyword, ignoresDefender, rhonasHeld, power, isEnchantment, isPlaneswalker, isBattle, canBlock, combatAmount, protectedFrom, toughness } from "../characteristics.ts";
import { livingPlayers, playerName, log, dealDamage } from "../ops.ts";
import { isActive, isOpponent, activeTeam, sameTeam } from "../teams.ts";
import type { GameState, CardInstance, Attack } from "../types.ts";
import { RuleError } from "./setup.ts";
import { getCard } from "./actions.ts";
import { defendersToAsk } from "./turns.ts";
import { autoPay } from "./costs.ts";

// ───────────────────────── Combat ─────────────────────────

export function canAttack(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !isActive(state, inst.controller) || inst.tapped || inst.stolenBy) return false;
  // Troll à deux têtes : un joueur actif qui a déjà déclaré ses attaquants ne peut plus en ajouter.
  if (state.combat?.declaredBy?.includes(inst.controller)) return false;
  if (!isCreature(cardData(db, inst))) return false;
  if (/can't attack unless you control four or more artifacts/.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst)) {
    if (battlefieldOf(state, inst.controller).filter((i) => isArtifact(cardData(db, i))).length < 4) return false;
  }
  if (hasKeyword(db, state, inst, "Defender") && !ignoresDefender(db, state, inst) && !sentinelsMayAttack(db, state, inst).length) return false;
  if (/^This creature can't attack\.?$/m.test(cardData(db, inst).oracleText)) return false;
  // Twisted Caverns : ne peut pas attaquer jusqu'au prochain tour d'un joueur.
  if (inst.lasting?.keywords.includes("CantAttack") || inst.grants.includes("CantAttack")) return false;
  if (rhonasHeld(db, state, inst)) return false;
  if (inst.sick && !hasKeyword(db, state, inst, "Haste")) return false;
  // Glacial Chasm : les créatures de son contrôleur ne peuvent pas attaquer.
  if (state.battlefield.some((i) => state.cards[i]?.name === "Glacial Chasm" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i]))) return false;
  // Ensnaring Bridge : les créatures de force supérieure au nombre de cartes en main de son contrôleur ne peuvent pas attaquer.
  for (const iid of state.battlefield) {
    const b = state.cards[iid];
    if (b?.name === "Ensnaring Bridge" && !abilitiesLost(db, state, b) && power(db, state, inst) > state.players[b.controller].hand.length) return false;
  }
  return true;
}

/** Weathered Sentinels : joueurs qu'il peut attaquer malgré le défenseur (ceux qui ont attaqué son contrôleur à leur dernier tour). */
function sentinelsMayAttack(db: CardDb, state: GameState, inst: CardInstance): number[] {
  if (inst.name !== "Weathered Sentinels" || inst.suppressed) return [];
  return state.players.filter((q) => !q.lost && isOpponent(state, q.id, inst.controller) && q.attackedLastTurn?.includes(inst.controller)).map((q) => q.id);
}

/** Orzhov Advokist : les créatures de `attacker` ne peuvent pas attaquer `defender` ni ses planeswalkers. */
export function attackBanned(state: GameState, attacker: number, defender: number): boolean {
  return !!state.attackBans?.some((b) => b.attacker === attacker && b.defender === defender);
}

/** Port Razer ne peut pas attaquer un joueur qu'il a déjà attaqué ce tour-ci. */
export function alreadyRazed(inst: CardInstance, defender: number): boolean {
  return (inst.name === "Port Razer" || inst.name === "Bloodthirster") && !!inst.activations[`razed${defender}`];
}

/** Blazing Archon : « Creatures can't attack you. » (le joueur ; ses planeswalkers peuvent être attaqués). */
export function cantBeAttacked(db: CardDb, state: GameState, defender: number): boolean {
  return battlefieldOf(state, defender).some((i) => /^Creatures can't attack you\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i));
}

/**
 * Coût à payer pour qu'une créature attaque ce joueur (ou l'un de ses planeswalkers) :
 * Ghostly Prison ({2}, le joueur seulement), Sphere of Safety ({X}, X = enchantements de son contrôleur, joueur et planeswalkers).
 */
export function attackTaxFor(db: CardDb, state: GameState, defender: number, planeswalker?: string): number {
  let n = 0;
  for (const i of battlefieldOf(state, defender)) {
    if (abilitiesLost(db, state, i)) continue;
    // Onakke Oathkeeper : {1} par créature qui attaque un planeswalker de son contrôleur.
    if (planeswalker && i.name === "Onakke Oathkeeper") n += 1;
    const text = cardData(db, i).oracleText;
    if (!planeswalker && /^Creatures can't attack you unless their controller pays \{2\} for each creature they control that's attacking you\.$/m.test(text)) n += 2;
    if (/^Creatures can't attack you or planeswalkers you control unless their controller pays \{X\} for each of those creatures, where X is the number of enchantments you control\.$/m.test(text))
      n += battlefieldOf(state, defender).filter((e) => isEnchantment(cardData(db, e))).length;
  }
  return n;
}

/** Xantcha : ne peut pas attaquer son propriétaire ni les planeswalkers qu'il contrôle. */
export function cantAttackOwner(db: CardDb, state: GameState, inst: CardInstance): boolean {
  return /can't attack its owner/.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst);
}

/** Public Enemy : joueurs que toutes les créatures doivent attaquer (contrôleurs des créatures enchantées). */
export function publicEnemies(db: CardDb, state: GameState): number[] {
  const out = new Set<number>();
  for (const iid of state.battlefield) {
    const aura = state.cards[iid];
    if (!aura?.attachedTo || aura.suppressed || cardData(db, aura).name !== "Public Enemy") continue;
    const host = state.cards[aura.attachedTo];
    if (host?.zone === "battlefield" && !state.players[host.controller]?.lost) out.add(host.controller);
  }
  return [...out];
}

/** Joueurs que cette créature doit attaquer si elle le peut (Public Enemy), en tenant compte de ses interdits. */
export function requiredDefenders(db: CardDb, state: GameState, inst: CardInstance): number[] {
  return publicEnemies(db, state).filter(
    (d) => isOpponent(state, d, inst.controller) && !inst.cantAttack?.includes(d) && !vowed(inst, d) && !(cantAttackOwner(db, state, inst) && d === inst.owner) && !cantBeAttacked(db, state, d) && attackTaxFor(db, state, d) === 0 && !attackBanned(state, inst.controller, d),
  );
}

/** L'attaque vise-t-elle une bataille (et non un joueur ou un planeswalker) ? */
export function isBattleAttack(db: CardDb, state: GameState, a: Attack): boolean {
  const t = a.planeswalker ? state.cards[a.planeswalker] : undefined;
  return !!t && isBattle(cardData(db, t));
}

/** Promise of Loyalty : la créature a un marqueur serment et ne peut pas attaquer ce joueur ni ses planeswalkers. */
export function vowed(inst: CardInstance, defender: number): boolean {
  return (inst.counters.vow ?? 0) > 0 && !!inst.vowTo?.includes(defender);
}

/** Crawlspace : pas plus de deux créatures ne peuvent attaquer ce joueur à chaque combat. */
export function crawlLimit(state: GameState, defender: number): number {
  return state.battlefield.some((i) => state.cards[i]?.name === "Crawlspace" && state.cards[i].controller === defender && !state.cards[i].suppressed) ? 2 : Infinity;
}

/** Retire d'une liste d'attaques celles qui dépasseraient Crawlspace (les premières sont gardées). */
export function capAttacks(state: GameState, attacks: Attack[]): Attack[] {
  const n = new Map<number, number>();
  return attacks.filter((a) => {
    if (a.planeswalker) return true;
    n.set(a.defender, (n.get(a.defender) ?? 0) + 1);
    return n.get(a.defender)! <= crawlLimit(state, a.defender);
  });
}

export function declareAttackers(db: CardDb, state: GameState, player: number, attacks: Attack[]) {
  // Crawlspace : attaques déjà déclarées (coéquipier) comprises.
  const earlier = state.combat!.declaredBy?.length ? state.combat!.attacks : [];
  const aimed = (d: number) => [...earlier, ...attacks].filter((a) => !a.planeswalker && a.defender === d).length;
  for (const d of new Set(attacks.map((a) => a.defender))) {
    if (aimed(d) > crawlLimit(state, d)) throw new RuleError(`Deux créatures au plus peuvent attaquer ${playerName(state, d)} (Crawlspace).`);
  }
  const seen = new Set<string>();
  attacks = attacks.map((a) => ({ ...a }));
  for (const a of attacks) {
    const inst = getCard(state, a.attacker);
    let battle = false;
    if (a.planeswalker && state.cards[a.planeswalker]?.zone === "battlefield" && isBattle(cardData(db, state.cards[a.planeswalker]))) {
      // Attaquer une bataille : le joueur défenseur est son protecteur (310.8d), qui ne peut pas l'attaquer lui-même (310.8b).
      const b = state.cards[a.planeswalker];
      if (b.protector === undefined || state.players[b.protector]?.lost) throw new RuleError(`${b.name} n'a pas de protecteur.`);
      if (b.protector === player || !isOpponent(state, b.protector, player)) throw new RuleError(`${inst.name} ne peut pas attaquer ${b.name} : c'est toi${b.protector === player ? "" : " ou ton coéquipier"} qui la protèges.`);
      a.defender = b.protector;
      battle = true;
    } else if (a.planeswalker) {
      // Attaquer un planeswalker : le joueur défenseur est son contrôleur.
      const pw = state.cards[a.planeswalker];
      if (!pw || pw.zone !== "battlefield" || !isPlaneswalker(cardData(db, pw))) throw new RuleError("Planeswalker attaqué invalide.");
      if (!isOpponent(state, pw.controller, player)) throw new RuleError(`${inst.name} ne peut pas attaquer ton propre planeswalker ni celui de ton coéquipier.`);
      a.defender = pw.controller;
      // Jace, Multiverse Architect : les créatures d'un joueur qui n'a pas payé {2} ne peuvent pas attaquer ses Jace.
      if (cardData(db, pw).typeLine.includes("Jace") && state.jaceBans?.some((b) => b.turn === state.turn && b.attacker === player && b.owner === pw.controller)) throw new RuleError(`${inst.name} ne peut pas attaquer ${pw.name} (Jace, Multiverse Architect).`);
    } else delete a.planeswalker;
    if (seen.has(a.attacker)) throw new RuleError(`${inst.name} attaque déjà.`);
    seen.add(a.attacker);
    if (inst.controller !== player || !canAttack(db, state, inst)) throw new RuleError(`${inst.name} ne peut pas attaquer.`);
    const def = state.players[a.defender];
    if (!def || def.lost || !isOpponent(state, a.defender, player)) throw new RuleError("Joueur attaqué invalide.");
    if (!battle && inst.cantAttack?.includes(a.defender)) throw new RuleError(`${inst.name} ne peut pas attaquer ${def.name} ce combat-ci.`);
    if (!battle && cantAttackOwner(db, state, inst) && a.defender === inst.owner) throw new RuleError(`${inst.name} ne peut pas attaquer son propriétaire ni ses planeswalkers.`);
    if (!battle && vowed(inst, a.defender)) throw new RuleError(`${inst.name} a fait serment : il ne peut pas attaquer ${def.name} ni ses planeswalkers.`);
    if (!battle && attackBanned(state, player, a.defender)) throw new RuleError(`Tes créatures ne peuvent pas attaquer ${def.name} ni ses planeswalkers jusqu'à son prochain tour (Orzhov Advokist).`);
    if (!a.planeswalker && alreadyRazed(inst, a.defender)) throw new RuleError(`${inst.name} a déjà attaqué ${def.name} ce tour-ci.`);
    if (!a.planeswalker && cantBeAttacked(db, state, a.defender)) throw new RuleError(`Les créatures ne peuvent pas attaquer ${def.name} (Blazing Archon).`);
    if (hasKeyword(db, state, inst, "Defender") && !ignoresDefender(db, state, inst) && !sentinelsMayAttack(db, state, inst).includes(a.defender)) {
      throw new RuleError(`${inst.name} ne peut attaquer que les joueurs qui t'ont attaqué pendant leur dernier tour.`);
    }
    // Provocation : un autre joueur que celui qui a provoqué, s'il y en a un qu'on peut vraiment attaquer (pas protégé par Blazing Archon, Orzhov Advokist, Ghostly Prison…).
    const others = livingPlayers(state).filter(
      (q) => isOpponent(state, q.id, player) && q.id !== inst.goadedBy && !inst.cantAttack?.includes(q.id) && !vowed(inst, q.id) && aimed(q.id) < crawlLimit(state, q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    // Une créature provoquée doit attaquer un autre joueur que celui qui l'a provoquée : attaquer une bataille ne compte pas.
    if ((inst.goadedBy === a.defender || (battle && inst.goadedBy !== undefined)) && others.length) {
      throw new RuleError(`${inst.name} est provoqué : il doit attaquer un autre joueur que ${def.name}.`);
    }
  }
  // The Eternal Wanderer, Tomik : une seule créature peut attaquer ce planeswalker.
  for (const pwId of new Set(attacks.filter((a) => a.planeswalker).map((a) => a.planeswalker!))) {
    const pw = state.cards[pwId];
    if (!pw || attacks.filter((a) => a.planeswalker === pwId).length < 2) continue;
    const wanderer = pw.name === "The Eternal Wanderer" && !abilitiesLost(db, state, pw);
    const tomik = battlefieldOf(state, pw.controller).some((o) => o.name === "Tomik, Orzhov Lawmage" && !abilitiesLost(db, state, o));
    if (wanderer || tomik) throw new RuleError(`Une seule créature peut attaquer ${pw.name} par combat.`);
  }
  // Créatures qui attaquent à chaque combat si elles le peuvent (provocation, Chaos Dragon…).
  for (const inst of battlefieldOf(state, player)) {
    if (!canAttack(db, state, inst) || attacks.some((a) => a.attacker === inst.iid)) continue;
    const must =
      inst.goadedBy !== undefined ||
      requiredDefenders(db, state, inst).length > 0 ||
      hasKeyword(db, state, inst, "Attacks each combat if able") ||
      (/attacks each combat if able(?:\.| and)/.test(cardData(db, inst).oracleText.replace(/\([^)]*\)/g, "")) && !/^Delirium/m.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst));
    // Une attaque qui demande de payer un coût (Ghostly Prison) n'est jamais obligatoire.
    const foes = livingPlayers(state).filter(
      (q) => isOpponent(state, q.id, player) && !inst.cantAttack?.includes(q.id) && !vowed(inst, q.id) && aimed(q.id) < crawlLimit(state, q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    if (must && foes.length) throw new RuleError(`${inst.name} doit attaquer ce combat-ci.`);
  }
  // Public Enemy : les créatures qui attaquent doivent attaquer le contrôleur de la créature enchantée si elles le peuvent.
  for (const a of attacks) {
    const req = requiredDefenders(db, state, state.cards[a.attacker]);
    if (req.length && req.some((d) => !vowed(state.cards[a.attacker], d) && aimed(d) < crawlLimit(state, d)) && (!req.includes(a.defender) || isBattleAttack(db, state, a))) throw new RuleError(`${state.cards[a.attacker].name} doit attaquer ${req.map((d) => playerName(state, d)).join(" ou ")} (Public Enemy).`);
  }
  for (const inst of battlefieldOf(state, player)) {
    if (inst.mustAttack === undefined || state.players[inst.mustAttack]?.lost || !canAttack(db, state, inst)) continue;
    if (vowed(inst, inst.mustAttack) || aimed(inst.mustAttack) >= crawlLimit(state, inst.mustAttack) || cantBeAttacked(db, state, inst.mustAttack) || attackTaxFor(db, state, inst.mustAttack) > 0 || attackBanned(state, player, inst.mustAttack)) continue;
    if (!attacks.some((a) => a.attacker === inst.iid && a.defender === inst.mustAttack && !isBattleAttack(db, state, a))) {
      throw new RuleError(`${inst.name} doit attaquer ${playerName(state, inst.mustAttack)} ce tour-ci.`);
    }
  }
  // Mirri, Weatherlight Duelist engagée : une seule créature peut attaquer son contrôleur.
  for (const q of state.players) {
    if (!mirriGuards(db, state, q.id)) continue;
    if (attacks.filter((a) => a.defender === q.id && !a.planeswalker).length > 1) throw new RuleError(`Une seule créature peut attaquer ${q.name} (Mirri).`);
  }
  // « Ne peut pas attaquer seul » (jeton de Toby, Beastie Befriender).
  if (attacks.length + earlier.length === 1 && hasKeyword(db, state, state.cards[(attacks[0] ?? earlier[0]).attacker], "CantAttackOrBlockAlone")) throw new RuleError(`${state.cards[(attacks[0] ?? earlier[0]).attacker].name} ne peut pas attaquer seul.`);
  const combat = state.combat!;
  combat.attacks = [...(combat.declaredBy?.length ? combat.attacks : []), ...attacks];
  // Troll à deux têtes : le coéquipier déclare ensuite ses propres attaquants.
  combat.declaredBy = [...(combat.declaredBy ?? []), player];
  const nextAttacker = activeTeam(state).find((id) => !combat.declaredBy!.includes(id));
  combat.attackersDeclared = nextAttacker === undefined;
  state.players[player].attackedLastTurn = [...new Set(attacks.map((a) => a.defender))];
  const pa = state.players[player];
  pa.attackCount = { turn: state.turn, n: (pa.attackCount?.turn === state.turn ? pa.attackCount.n : 0) + attacks.length };
  if (attacks.some((a) => state.cards[a.attacker]?.isToken)) pa.tokenAttackTurn = state.turn;
  for (const a of attacks) {
    const inst = state.cards[a.attacker];
    inst.attackedTurn = state.turn;
    if (!a.planeswalker) inst.activations[`attacked${a.defender}`] = 1; // Angel of Destiny
    if (!hasKeyword(db, state, inst, "Vigilance")) {
      inst.tapped = true;
      state.events.push({ kind: "tapped", iid: a.attacker, player });
    }
    state.events.push({ kind: "attacks", iid: a.attacker, player, defender: a.defender, ...(a.planeswalker ? { target: a.planeswalker } : {}) });
    // Décomposition (decayed) : quand elle attaque, la créature est sacrifiée à la fin du combat.
    if (hasKeyword(db, state, inst, "Decayed")) inst.grants.push("DecayedSacrifice");
  }
  // Ghostly Prison, Sphere of Safety : le coût des attaques est payé une fois les attaquants engagés.
  // Ghostly Prison, Sphere of Safety, Onakke Oathkeeper ne protègent que le joueur et ses planeswalkers, pas les batailles qu'il protège.
  const tax = attacks.reduce((n, a) => n + (isBattleAttack(db, state, a) ? 0 : attackTaxFor(db, state, a.defender, a.planeswalker)), 0);
  if (tax > 0) {
    if (!autoPay(db, state, player, `{${tax}}`)) throw new RuleError(`Pour attaquer ainsi, il faut payer {${tax}} (Ghostly Prison / Sphere of Safety).`);
    log(state, `${playerName(state, player)} paie {${tax}} pour attaquer (Ghostly Prison / Sphere of Safety).`);
  }
  if (attacks.length) state.events.push({ kind: "attackersDeclared", player, iids: attacks.map((a) => a.attacker) });
  if (attacks.length) {
    const byDef = new Map<string, string[]>();
    for (const a of attacks) {
      const key = a.planeswalker ? `${state.cards[a.planeswalker].name} (${isBattleAttack(db, state, a) ? "protégée par " : ""}${playerName(state, a.defender)})` : playerName(state, a.defender);
      byDef.set(key, [...(byDef.get(key) ?? []), state.cards[a.attacker].name]);
    }
    for (const [def, names] of byDef) log(state, `${playerName(state, player)} attaque ${def} avec ${names.join(", ")}.`);
  } else {
    log(state, `${playerName(state, player)} n'attaque pas.`);
  }
  state.pending = nextAttacker === undefined ? null : { kind: "declareAttackers", player: nextAttacker };
  state.priority = state.activePlayer;
  state.passes = 0;
  for (const a of attacks) if (!a.planeswalker && (state.cards[a.attacker]?.name === "Port Razer" || state.cards[a.attacker]?.name === "Bloodthirster")) state.cards[a.attacker].activations[`razed${a.defender}`] = 1;
}

const NUMBER_WORDS: Record<string, number> = { an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };

/** Nombre de créatures qu'un bloqueur peut bloquer (« can block an additional creature each combat », « any number of creatures »). */
export function maxBlocks(db: CardDb, state: GameState, inst: CardInstance): number {
  if (abilitiesLost(db, state, inst)) return 1;
  if (inst.grants.includes("BlockAny") || hasKeyword(db, state, inst, "BlockAny")) return Infinity;
  const text = cardData(db, inst).oracleText;
  if (/can block any number of creatures/i.test(text)) return Infinity;
  const m = /can block (an|one|two|three|four|five) additional creatures? each combat/i.exec(text);
  // Brave the Sands : chaque créature de son contrôleur bloque une créature de plus.
  const sands = state.battlefield.filter((i) => state.cards[i]?.name === "Brave the Sands" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])).length;
  const extra = sands + (m ? NUMBER_WORDS[m[1].toLowerCase()] : 0) + inst.grants.filter((g) => g === "BlockAdditional").length;
  return 1 + extra;
}

/** Mirri, Weatherlight Duelist engagée protège ce joueur. */
export function mirriGuards(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((c) => c.name === "Mirri, Weatherlight Duelist" && c.tapped && !abilitiesLost(db, state, c));
}

/** IA : retire les attaques interdites par Mirri (la plus forte reste). */
export function mirriAttacks(db: CardDb, state: GameState, attacks: Attack[]): Attack[] {
  const kept: Attack[] = [];
  for (const a of [...attacks].sort((x, y) => power(db, state, state.cards[y.attacker]) - power(db, state, state.cards[x.attacker])))
    if (a.planeswalker || !mirriGuards(db, state, a.defender) || !kept.some((k) => k.defender === a.defender && !k.planeswalker)) kept.push(a);
  const out = attacks.filter((a) => kept.includes(a));
  // Jeton de Toby : il n'attaque pas seul.
  if (out.length === 1 && hasKeyword(db, state, state.cards[out[0].attacker], "CantAttackOrBlockAlone")) return [];
  return out;
}

/** IA : respecte Mirri (un seul bloqueur) et Nacatl War-Pride (doit être bloquée si possible). */
export function lureBlocks(db: CardDb, state: GameState, player: number, blocks: { blocker: string; attacker: string }[]) {
  const one = state.combat?.oneBlocker?.includes(player);
  const alone = (list: { blocker: string; attacker: string }[]) => (new Set(list.map((b) => b.blocker)).size === 1 && hasKeyword(db, state, state.cards[list[0].blocker], "CantAttackOrBlockAlone") && !state.combat?.blocks.length ? [] : list);
  const out = one ? blocks.filter((b) => b.blocker === blocks[0].blocker) : [...blocks];
  for (const a of state.combat?.attacks ?? []) {
    if (state.cards[a.attacker]?.name !== "Nacatl War-Pride" || !sameTeam(state, a.defender, player) || out.some((b) => b.attacker === a.attacker)) continue;
    if (one && out.length) break;
    const free = battlefieldOf(state, player).find((c) => !out.some((b) => b.blocker === c.iid) && canBlock(db, state, c, state.cards[a.attacker]));
    if (free) out.push({ blocker: free.iid, attacker: a.attacker });
  }
  return alone(out);
}

export function declareBlockers(db: CardDb, state: GameState, player: number, blocks: { blocker: string; attacker: string }[]) {
  const combat = state.combat!;
  const used = new Map<string, number>();
  const pairs = new Set<string>();
  for (const b of blocks) {
    const blocker = getCard(state, b.blocker);
    const attacker = getCard(state, b.attacker);
    if (blocker.controller !== player || blocker.zone !== "battlefield") throw new RuleError(`${blocker.name} n'est pas à toi.`);
    const n = (used.get(b.blocker) ?? 0) + 1;
    if (n > maxBlocks(db, state, blocker) || pairs.has(`${b.blocker}>${b.attacker}`)) throw new RuleError(`${blocker.name} bloque déjà.`);
    used.set(b.blocker, n);
    pairs.add(`${b.blocker}>${b.attacker}`);
    const attack = combat.attacks.find((a) => a.attacker === b.attacker);
    if (!attack || !sameTeam(state, attack.defender, player)) throw new RuleError(`${attacker.name} ne t'attaque pas.`);
    if (!canBlock(db, state, blocker, attacker)) throw new RuleError(`${blocker.name} ne peut pas bloquer ${attacker.name}.`);
  }
  // « Ne peut pas bloquer seul » (jeton de Toby, Beastie Befriender).
  const allBlockers = new Set([...used.keys(), ...combat.blocks.map((b) => b.blocker)]);
  if (allBlockers.size === 1 && hasKeyword(db, state, state.cards[[...allBlockers][0]], "CantAttackOrBlockAlone")) throw new RuleError(`${state.cards[[...allBlockers][0]].name} ne peut pas bloquer seul.`);
  if (combat.oneBlocker?.includes(player) && used.size > 1) throw new RuleError("Mirri : une seule créature peut bloquer ce combat.");
  // Nacatl War-Pride : doit être bloquée par exactement une créature si c'est possible.
  for (const a of combat.attacks) {
    if (state.cards[a.attacker]?.name !== "Nacatl War-Pride" || !sameTeam(state, a.defender, player) || blocks.some((b) => b.attacker === a.attacker) || combat.blocks.some((b) => b.attacker === a.attacker)) continue;
    if (combat.oneBlocker?.includes(player) && used.size) continue;
    if (battlefieldOf(state, player).some((c) => !used.has(c.iid) && canBlock(db, state, c, state.cards[a.attacker]))) throw new RuleError("Nacatl War-Pride doit être bloquée.");
  }
  // Troll à deux têtes : les bloqueurs des deux défenseurs comptent ensemble pour la menace ; le premier peut bloquer seul si son coéquipier n'a pas encore déclaré.
  const teammateLater = defendersToAsk(state).some((d) => d !== player && sameTeam(state, d, player));
  for (const a of combat.attacks) {
    const n = blocks.filter((b) => b.attacker === a.attacker).length + combat.blocks.filter((b) => b.attacker === a.attacker).length;
    // Alpha Authority : pas plus d'un bloqueur.
    if (n > 1 && hasKeyword(db, state, state.cards[a.attacker], "CantBeDoubleBlocked")) throw new RuleError(`${state.cards[a.attacker].name} ne peut pas être bloqué par plus d'une créature.`);
    if (n !== 1|| teammateLater || !hasKeyword(db, state, state.cards[a.attacker], "Menace")) continue;
    const earlier = combat.blocks.find((b) => b.attacker === a.attacker);
    if (!earlier) throw new RuleError(`${state.cards[a.attacker].name} a la menace : il faut au moins deux bloqueurs.`);
    // Le coéquipier a bloqué seul une créature avec la menace et personne ne l'a rejoint : ce blocage n'est pas permis.
    combat.blocks = combat.blocks.filter((b) => b !== earlier);
    log(state, `${state.cards[earlier.blocker].name} ne peut pas bloquer seul ${state.cards[a.attacker].name} (menace).`);
  }
  combat.blocks.push(...blocks);
  combat.blockersDeclared.push(player);
  for (const b of blocks) log(state, `${state.cards[b.blocker].name} bloque ${state.cards[b.attacker].name}.`);
  for (const b of blocks) state.events.push({ kind: "blocks", iid: b.blocker, player, target: b.attacker });
  if (!blocks.length) log(state, `${playerName(state, player)} ne bloque pas.`);
  const next = defendersToAsk(state);
  if (next.length) {
    state.pending = { kind: "declareBlockers", player: next[0] };
  } else {
    state.pending = null;
    state.priority = state.activePlayer;
    state.passes = 0;
    // Créatures attaquantes non bloquées (frénésie).
    for (const a of combat.attacks) if (!combat.blocks.some((b) => b.attacker === a.attacker)) state.events.push({ kind: "unblocked", iid: a.attacker, player: state.cards[a.attacker]?.controller ?? state.activePlayer, defender: a.defender });
  }
}

function strikesNow(db: CardDb, state: GameState, inst: CardInstance, firstStrikeStep: boolean, struckFirst: string[]): boolean {
  const fs = hasKeyword(db, state, inst, "First strike");
  const ds = hasKeyword(db, state, inst, "Double strike");
  if (firstStrikeStep) return fs || ds;
  return ds || !struckFirst.includes(inst.iid);
}

/** Blessures mortelles pour un bloqueur (702.2c : 1 suffit avec le contact mortel ; les blessures déjà marquées comptent). */
export function lethalFor(db: CardDb, state: GameState, blocker: CardInstance, deathtouch: boolean): number {
  const left = Math.max(0, toughness(db, state, blocker) - blocker.damage);
  return deathtouch ? Math.min(1, left) : left;
}

/** Valeur d'un bloqueur qu'on peut tuer (0 s'il survivra quoi qu'il arrive : indestructible, protection). */
function killValue(db: CardDb, state: GameState, attacker: CardInstance, blocker: CardInstance): number {
  if (hasKeyword(db, state, blocker, "Indestructible")) return 0;
  if (protectedFrom(db, blocker, cardData(db, attacker).colors, state)) return 0;
  const card = cardData(db, blocker);
  let v = 2 * Math.max(0, power(db, state, blocker)) + Math.max(0, toughness(db, state, blocker)) + (card.cmc ?? 0) + 1;
  if (blocker.isCommander) v += 8;
  for (const k of ["Deathtouch", "Lifelink", "Flying", "First strike", "Double strike", "Trample", "Vigilance"]) if (hasKeyword(db, state, blocker, k)) v += 1;
  if (blocker.token) v -= 1;
  return Math.max(1, v);
}

/**
 * Répartition par défaut des blessures d'un attaquant bloqué (IA, et proposition faite au joueur) :
 * tuer les bloqueurs qui valent le plus avec les blessures disponibles ; le piétinement n'envoie l'excédent au joueur
 * qu'une fois chaque bloqueur couvert de blessures mortelles (510.1c-d, règles de Foundations).
 */
export function autoAssignDamage(db: CardDb, state: GameState, attackerIid: string, blockerIids: string[], amount: number, trample: boolean, deathtouch: boolean): Record<string, number> {
  const attacker = state.cards[attackerIid];
  const blockers = blockerIids.map((i) => state.cards[i]).filter(Boolean);
  const out: Record<string, number> = {};
  for (const b of blockers) out[b.iid] = 0;
  if (!blockers.length) {
    if (trample && amount > 0) out.defender = amount;
    return out;
  }
  const lethal = blockers.map((b) => lethalFor(db, state, b, deathtouch));
  const total = lethal.reduce((a, n) => a + n, 0);
  if (trample && amount >= total) {
    blockers.forEach((b, i) => (out[b.iid] = lethal[i]));
    if (amount > total) out.defender = amount - total;
    return out;
  }
  const value = blockers.map((b) => (attacker ? killValue(db, state, attacker, b) : 1));
  // Meilleur ensemble de bloqueurs à tuer (recherche complète jusqu'à 12 bloqueurs, sinon gloutonne).
  let best: number[] = [];
  if (blockers.length <= 12) {
    let bestV = -1;
    let bestCost = Infinity;
    for (let mask = 0; mask < 1 << blockers.length; mask++) {
      let cost = 0;
      let v = 0;
      for (let i = 0; i < blockers.length; i++) if (mask & (1 << i)) ((cost += lethal[i]), (v += value[i]));
      if (cost > amount) continue;
      if (v > bestV || (v === bestV && cost < bestCost)) {
        bestV = v;
        bestCost = cost;
        best = blockers.map((_, i) => i).filter((i) => mask & (1 << i));
      }
    }
  } else {
    let left = amount;
    for (const i of blockers.map((_, i) => i).sort((a, b) => value[b] / Math.max(1, lethal[b]) - value[a] / Math.max(1, lethal[a]))) {
      if (lethal[i] <= left) ((left -= lethal[i]), best.push(i));
    }
  }
  let left = amount;
  for (const i of best) ((out[blockers[i].iid] = lethal[i]), (left -= lethal[i]));
  // Le reste sur les survivants qui valent le plus (sans le piétinement, rien ne peut aller au joueur).
  const rest = blockers.map((_, i) => i).filter((i) => !best.includes(i)).sort((a, b) => value[b] - value[a]);
  for (const i of rest) {
    if (left <= 0) break;
    const n = Math.min(left, lethal[i]);
    out[blockers[i].iid] += n;
    left -= n;
  }
  if (left > 0) out[(rest[0] !== undefined ? blockers[rest[0]] : blockers[best[0] ?? 0]).iid] += left;
  return out;
}

/** Vérifie une répartition choisie par le joueur ; renvoie un message d'erreur, ou null si elle est permise. */
export function assignmentError(db: CardDb, state: GameState, p: Extract<GameState["pending"], { kind: "assignDamage" }>, assign: Record<string, number>): string | null {
  let sum = 0;
  for (const [k, n] of Object.entries(assign)) {
    if (!Number.isInteger(n) || n < 0) return "Les blessures doivent être des nombres entiers positifs.";
    if (k === "defender" ? !p.trample : !p.recipients.includes(k)) return "Blessures attribuées à une créature qui n'est pas dans ce combat.";
    sum += n;
  }
  if (sum !== p.amount) return `Il faut répartir exactement ${p.amount} blessure(s) (${sum} attribuée(s)).`;
  if ((assign.defender ?? 0) > 0) {
    for (const b of p.recipients) {
      const inst = state.cards[b];
      if (inst?.zone === "battlefield" && (assign[b] ?? 0) < lethalFor(db, state, inst, p.deathtouch))
        return `Piétinement : ${inst.name} doit recevoir des blessures mortelles avant que le reste aille au joueur.`;
    }
  }
  return null;
}

/** Le joueur choisit sa répartition (créature bloquée par plusieurs créatures) ; les blessures de l'étape sont ensuite infligées. */
export function assignDamage(db: CardDb, state: GameState, player: number, assign: Record<string, number>) {
  const p = state.pending;
  if (p?.kind !== "assignDamage" || p.player !== player) throw new RuleError("Aucune répartition de blessures à choisir.");
  const err = assignmentError(db, state, p, assign);
  if (err) throw new RuleError(err);
  const combat = state.combat!;
  (combat.assigned ??= {})[p.source] = { ...assign };
  state.pending = null;
  combatDamage(db, state, p.firstStrike);
}

/** Bloqueurs encore en jeu d'un attaquant. */
function blockersOf(state: GameState, attacker: string): CardInstance[] {
  return state.combat!.blocks.filter((b) => b.attacker === attacker).map((b) => state.cards[b.blocker]).filter((b) => b && b.zone === "battlefield");
}

/** Attaquants encore en jeu (et toujours attaquants) que bloque ce bloqueur. */
function attackersBlockedBy(state: GameState, blocker: string): CardInstance[] {
  const combat = state.combat!;
  return [...new Set(combat.blocks.filter((b) => b.blocker === blocker).map((b) => b.attacker))]
    .filter((a) => combat.attacks.some((x) => x.attacker === a))
    .map((a) => state.cards[a])
    .filter((a) => a && a.zone === "battlefield");
}

export function combatDamage(db: CardDb, state: GameState, firstStrikeStep: boolean) {
  const combat = state.combat!;
  // Un joueur humain choisit d'abord comment répartir les blessures de chaque créature bloquée par plusieurs créatures,
  // ou qui bloque plusieurs attaquants (seulement quand il n'a pas de quoi toutes les tuer : sinon la répartition par défaut est la bonne).
  const asks: { source: CardInstance; recipients: CardInstance[]; blocking: boolean }[] = [];
  for (const attack of combat.attacks) {
    const attacker = state.cards[attack.attacker];
    if (!attacker || attacker.zone !== "battlefield") continue;
    asks.push({ source: attacker, recipients: blockersOf(state, attacker.iid), blocking: false });
  }
  for (const blocker of new Set(combat.blocks.map((b) => b.blocker))) {
    const inst = state.cards[blocker];
    if (inst?.zone === "battlefield") asks.push({ source: inst, recipients: attackersBlockedBy(state, blocker), blocking: true });
  }
  for (const { source, recipients, blocking } of asks) {
    if (combat.assigned?.[source.iid] || recipients.length < 2 || source.grants.includes("AsUnblocked")) continue;
    if (state.ai?.includes(source.controller) || !strikesNow(db, state, source, firstStrikeStep, combat.struckFirst)) continue;
    const amount = combatAmount(db, state, source);
    const deathtouch = hasKeyword(db, state, source, "Deathtouch");
    const total = recipients.reduce((n, r) => n + lethalFor(db, state, r, deathtouch), 0);
    if (amount <= 0 || amount >= total) continue;
    state.pending = {
      kind: "assignDamage",
      player: source.controller,
      source: source.iid,
      amount,
      recipients: recipients.map((r) => r.iid),
      blocking,
      trample: !blocking && hasKeyword(db, state, source, "Trample"),
      deathtouch,
      firstStrike: firstStrikeStep,
    };
    return;
  }
  const struck: string[] = [];
  const events: (() => void)[] = [];

  // Blessures des bloqueurs : un bloqueur qui bloque plusieurs attaquants répartit ses blessures entre eux (510.1d).
  for (const iid of new Set(combat.blocks.map((b) => b.blocker))) {
    const blocker = state.cards[iid];
    if (!blocker || blocker.zone !== "battlefield" || !strikesNow(db, state, blocker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(blocker.iid);
    const attackers = attackersBlockedBy(state, iid);
    const dmg = combatAmount(db, state, blocker);
    if (!attackers.length || dmg <= 0) continue;
    const deathtouch = hasKeyword(db, state, blocker, "Deathtouch");
    const split = attackers.length === 1 ? { [attackers[0].iid]: dmg } : (combat.assigned?.[iid] ?? autoAssignDamage(db, state, iid, attackers.map((a) => a.iid), dmg, false, deathtouch));
    for (const attacker of attackers) {
      const amount = split[attacker.iid] ?? 0;
      if (amount <= 0 || protectedFrom(db, attacker, cardData(db, blocker).colors, state)) continue;
      events.push(() => dealDamage(state, db, blocker, { kind: "card", iid: attacker.iid }, amount, true));
    }
  }

  for (const attack of combat.attacks) {
    const attacker = state.cards[attack.attacker];
    if (!attacker || attacker.zone !== "battlefield") continue;
    const blockers = blockersOf(state, attack.attacker);
    const wasBlocked = combat.blocks.some((b) => b.attacker === attack.attacker);

    if (!strikesNow(db, state, attacker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(attacker.iid);
    let dmg = combatAmount(db, state, attacker);
    if (dmg <= 0) continue;
    const trample = hasKeyword(db, state, attacker, "Trample");
    // 702.19b/c : le piétinement ordinaire attribue tout l'excédent au planeswalker attaqué ; seul « trample over planeswalkers » peut blesser son contrôleur.
    const overPw = !(attack.planeswalker && state.cards[attack.planeswalker] && isBattle(cardData(db, state.cards[attack.planeswalker]))) && hasKeyword(db, state, attacker, "Trample over planeswalkers");
    // Planeswalker attaqué : s'il a quitté le champ de bataille, seul le piétinement blesse encore son contrôleur.
    // Bataille attaquée : elle reçoit les blessures tant qu'elle est en jeu et toujours protégée par le même joueur (le piétinement ne va jamais au protecteur).
    const pw = attack.planeswalker ? state.cards[attack.planeswalker] : undefined;
    const battle = !!pw && pw.zone === "battlefield" && isBattle(cardData(db, pw));
    const pwAlive = !!pw && pw.zone === "battlefield" && (battle ? pw.protector === attack.defender : pw.controller === attack.defender && isPlaneswalker(cardData(db, pw)));
    const hitDefender = (amount: number) => {
      if (amount <= 0) return;
      if (!attack.planeswalker) {
        events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, amount, true));
        return;
      }
      let rest = amount;
      if (pwAlive) {
        const toPw = overPw ? Math.min(rest, Math.max(0, pw!.counters.loyalty ?? 0)) : rest;
        rest -= toPw;
        if (toPw > 0) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: pw!.iid }, toPw, true));
      } else if (!overPw) rest = 0;
      if (rest > 0 && overPw) events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, rest, true));
    };
    // Tornado Elemental : blessures assignées comme s'il n'était pas bloqué (choisi au blocage).
    if (!wasBlocked || attacker.grants.includes("AsUnblocked")) {
      hitDefender(dmg);
      continue;
    }
    const deathtouch = hasKeyword(db, state, attacker, "Deathtouch");
    // 510.1c (Foundations) : répartition libre entre les bloqueurs, choisie par le joueur ou par défaut.
    const chosen = combat.assigned?.[attacker.iid];
    const split = chosen ?? autoAssignDamage(db, state, attacker.iid, blockers.map((b) => b.iid), dmg, trample, deathtouch);
    for (const blocker of blockers) {
      const amount = split[blocker.iid] ?? 0;
      if (amount > 0 && !protectedFrom(db, blocker, cardData(db, attacker).colors, state)) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: blocker.iid }, amount, true));
    }
    if (trample) hitDefender(split.defender ?? 0);
  }
  for (const e of events) e();
  combat.assigned = undefined;
  if (firstStrikeStep) combat.struckFirst = struck;
}
