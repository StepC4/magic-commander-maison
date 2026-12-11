// Moteur : combat (attaquants, bloqueurs, blessures).
import type { CardDb } from "../../shared/cards.ts";
import { isCreature, cardData, abilitiesLost, battlefieldOf, isArtifact, hasKeyword, ignoresDefender, rhonasHeld, power, isEnchantment, isPlaneswalker, canBlock, combatAmount, protectedFrom, toughness } from "../characteristics.ts";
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
  if (inst.lasting?.keywords.includes("CantAttack")) return false;
  if (rhonasHeld(db, state, inst)) return false;
  if (inst.sick && !hasKeyword(db, state, inst, "Haste")) return false;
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
    (d) => isOpponent(state, d, inst.controller) && !inst.cantAttack?.includes(d) && !(cantAttackOwner(db, state, inst) && d === inst.owner) && !cantBeAttacked(db, state, d) && attackTaxFor(db, state, d) === 0 && !attackBanned(state, inst.controller, d),
  );
}

export function declareAttackers(db: CardDb, state: GameState, player: number, attacks: Attack[]) {
  const seen = new Set<string>();
  attacks = attacks.map((a) => ({ ...a }));
  for (const a of attacks) {
    const inst = getCard(state, a.attacker);
    if (a.planeswalker) {
      // Attaquer un planeswalker : le joueur défenseur est son contrôleur.
      const pw = state.cards[a.planeswalker];
      if (!pw || pw.zone !== "battlefield" || !isPlaneswalker(cardData(db, pw))) throw new RuleError("Planeswalker attaqué invalide.");
      if (!isOpponent(state, pw.controller, player)) throw new RuleError(`${inst.name} ne peut pas attaquer ton propre planeswalker ni celui de ton coéquipier.`);
      a.defender = pw.controller;
    } else delete a.planeswalker;
    if (seen.has(a.attacker)) throw new RuleError(`${inst.name} attaque déjà.`);
    seen.add(a.attacker);
    if (inst.controller !== player || !canAttack(db, state, inst)) throw new RuleError(`${inst.name} ne peut pas attaquer.`);
    const def = state.players[a.defender];
    if (!def || def.lost || !isOpponent(state, a.defender, player)) throw new RuleError("Joueur attaqué invalide.");
    if (inst.cantAttack?.includes(a.defender)) throw new RuleError(`${inst.name} ne peut pas attaquer ${def.name} ce combat-ci.`);
    if (cantAttackOwner(db, state, inst) && a.defender === inst.owner) throw new RuleError(`${inst.name} ne peut pas attaquer son propriétaire ni ses planeswalkers.`);
    if (attackBanned(state, player, a.defender)) throw new RuleError(`Tes créatures ne peuvent pas attaquer ${def.name} ni ses planeswalkers jusqu'à son prochain tour (Orzhov Advokist).`);
    if (!a.planeswalker && cantBeAttacked(db, state, a.defender)) throw new RuleError(`Les créatures ne peuvent pas attaquer ${def.name} (Blazing Archon).`);
    if (hasKeyword(db, state, inst, "Defender") && !ignoresDefender(db, state, inst) && !sentinelsMayAttack(db, state, inst).includes(a.defender)) {
      throw new RuleError(`${inst.name} ne peut attaquer que les joueurs qui t'ont attaqué pendant leur dernier tour.`);
    }
    // Provocation : un autre joueur que celui qui a provoqué, s'il y en a un qu'on peut vraiment attaquer (pas protégé par Blazing Archon, Orzhov Advokist, Ghostly Prison…).
    const others = livingPlayers(state).filter(
      (q) => isOpponent(state, q.id, player) && q.id !== inst.goadedBy && !inst.cantAttack?.includes(q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    if (inst.goadedBy === a.defender && others.length) {
      throw new RuleError(`${inst.name} est provoqué : il doit attaquer un autre joueur que ${def.name}.`);
    }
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
      (q) => isOpponent(state, q.id, player) && !inst.cantAttack?.includes(q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    if (must && foes.length) throw new RuleError(`${inst.name} doit attaquer ce combat-ci.`);
  }
  // Public Enemy : les créatures qui attaquent doivent attaquer le contrôleur de la créature enchantée si elles le peuvent.
  for (const a of attacks) {
    const req = requiredDefenders(db, state, state.cards[a.attacker]);
    if (req.length && !req.includes(a.defender)) throw new RuleError(`${state.cards[a.attacker].name} doit attaquer ${req.map((d) => playerName(state, d)).join(" ou ")} (Public Enemy).`);
  }
  for (const inst of battlefieldOf(state, player)) {
    if (inst.mustAttack === undefined || state.players[inst.mustAttack]?.lost || !canAttack(db, state, inst)) continue;
    if (cantBeAttacked(db, state, inst.mustAttack) || attackTaxFor(db, state, inst.mustAttack) > 0 || attackBanned(state, player, inst.mustAttack)) continue;
    if (!attacks.some((a) => a.attacker === inst.iid && a.defender === inst.mustAttack)) {
      throw new RuleError(`${inst.name} doit attaquer ${playerName(state, inst.mustAttack)} ce tour-ci.`);
    }
  }
  const combat = state.combat!;
  combat.attacks = [...(combat.declaredBy?.length ? combat.attacks : []), ...attacks];
  // Troll à deux têtes : le coéquipier déclare ensuite ses propres attaquants.
  combat.declaredBy = [...(combat.declaredBy ?? []), player];
  const nextAttacker = activeTeam(state).find((id) => !combat.declaredBy!.includes(id));
  combat.attackersDeclared = nextAttacker === undefined;
  state.players[player].attackedLastTurn = [...new Set(attacks.map((a) => a.defender))];
  const pa = state.players[player];
  pa.attackCount = { turn: state.turn, n: (pa.attackCount?.turn === state.turn ? pa.attackCount.n : 0) + attacks.length };
  for (const a of attacks) {
    const inst = state.cards[a.attacker];
    inst.attackedTurn = state.turn;
    if (!hasKeyword(db, state, inst, "Vigilance")) {
      inst.tapped = true;
      state.events.push({ kind: "tapped", iid: a.attacker, player });
    }
    state.events.push({ kind: "attacks", iid: a.attacker, player, defender: a.defender, ...(a.planeswalker ? { target: a.planeswalker } : {}) });
  }
  // Ghostly Prison, Sphere of Safety : le coût des attaques est payé une fois les attaquants engagés.
  const tax = attacks.reduce((n, a) => n + attackTaxFor(db, state, a.defender, a.planeswalker), 0);
  if (tax > 0) {
    if (!autoPay(db, state, player, `{${tax}}`)) throw new RuleError(`Pour attaquer ainsi, il faut payer {${tax}} (Ghostly Prison / Sphere of Safety).`);
    log(state, `${playerName(state, player)} paie {${tax}} pour attaquer (Ghostly Prison / Sphere of Safety).`);
  }
  if (attacks.length) state.events.push({ kind: "attackersDeclared", player, iids: attacks.map((a) => a.attacker) });
  if (attacks.length) {
    const byDef = new Map<string, string[]>();
    for (const a of attacks) {
      const key = a.planeswalker ? `${state.cards[a.planeswalker].name} (${playerName(state, a.defender)})` : playerName(state, a.defender);
      byDef.set(key, [...(byDef.get(key) ?? []), state.cards[a.attacker].name]);
    }
    for (const [def, names] of byDef) log(state, `${playerName(state, player)} attaque ${def} avec ${names.join(", ")}.`);
  } else {
    log(state, `${playerName(state, player)} n'attaque pas.`);
  }
  state.pending = nextAttacker === undefined ? null : { kind: "declareAttackers", player: nextAttacker };
  state.priority = state.activePlayer;
  state.passes = 0;
}

export function declareBlockers(db: CardDb, state: GameState, player: number, blocks: { blocker: string; attacker: string }[]) {
  const combat = state.combat!;
  const used = new Set<string>();
  for (const b of blocks) {
    const blocker = getCard(state, b.blocker);
    const attacker = getCard(state, b.attacker);
    if (blocker.controller !== player || blocker.zone !== "battlefield") throw new RuleError(`${blocker.name} n'est pas à toi.`);
    if (used.has(b.blocker)) throw new RuleError(`${blocker.name} bloque déjà.`);
    used.add(b.blocker);
    const attack = combat.attacks.find((a) => a.attacker === b.attacker);
    if (!attack || !sameTeam(state, attack.defender, player)) throw new RuleError(`${attacker.name} ne t'attaque pas.`);
    if (!canBlock(db, state, blocker, attacker)) throw new RuleError(`${blocker.name} ne peut pas bloquer ${attacker.name}.`);
  }
  // Troll à deux têtes : les bloqueurs des deux défenseurs comptent ensemble pour la menace ; le premier peut bloquer seul si son coéquipier n'a pas encore déclaré.
  const teammateLater = defendersToAsk(state).some((d) => d !== player && sameTeam(state, d, player));
  for (const a of combat.attacks) {
    const n = blocks.filter((b) => b.attacker === a.attacker).length + combat.blocks.filter((b) => b.attacker === a.attacker).length;
    if (n !== 1 || teammateLater || !hasKeyword(db, state, state.cards[a.attacker], "Menace")) continue;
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

export function combatDamage(db: CardDb, state: GameState, firstStrikeStep: boolean) {
  const combat = state.combat!;
  const struck: string[] = [];
  const events: (() => void)[] = [];

  for (const attack of combat.attacks) {
    const attacker = state.cards[attack.attacker];
    if (!attacker || attacker.zone !== "battlefield") continue;
    const blockers = combat.blocks
      .filter((b) => b.attacker === attack.attacker)
      .map((b) => state.cards[b.blocker])
      .filter((b) => b && b.zone === "battlefield");
    const wasBlocked = combat.blocks.some((b) => b.attacker === attack.attacker);

    for (const blocker of blockers) {
      if (!strikesNow(db, state, blocker, firstStrikeStep, combat.struckFirst)) continue;
      struck.push(blocker.iid);
      const dmg = combatAmount(db, state, blocker);
      if (protectedFrom(db, attacker, cardData(db, blocker).colors, state)) continue;
      events.push(() => dealDamage(state, db, blocker, { kind: "card", iid: attacker.iid }, dmg, true));
    }

    if (!strikesNow(db, state, attacker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(attacker.iid);
    let dmg = combatAmount(db, state, attacker);
    if (dmg <= 0) continue;
    const trample = hasKeyword(db, state, attacker, "Trample");
    // 702.19b/c : le piétinement ordinaire attribue tout l'excédent au planeswalker attaqué ; seul « trample over planeswalkers » peut blesser son contrôleur.
    const overPw = hasKeyword(db, state, attacker, "Trample over planeswalkers");
    // Planeswalker attaqué : s'il a quitté le champ de bataille, seul le piétinement blesse encore son contrôleur.
    const pw = attack.planeswalker ? state.cards[attack.planeswalker] : undefined;
    const pwAlive = !!pw && pw.zone === "battlefield" && pw.controller === attack.defender && isPlaneswalker(cardData(db, pw));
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
    if (!wasBlocked) {
      hitDefender(dmg);
      continue;
    }
    const deathtouch = hasKeyword(db, state, attacker, "Deathtouch");
    blockers.forEach((blocker, i) => {
      const lethal = deathtouch ? 1 : Math.max(0, toughness(db, state, blocker) - blocker.damage);
      const last = i === blockers.length - 1;
      const amount = last && !trample ? dmg : Math.min(dmg, lethal);
      dmg -= amount;
      if (!protectedFrom(db, blocker, cardData(db, attacker).colors, state)) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: blocker.iid }, amount, true));
    });
    if (dmg > 0 && trample) hitDefender(dmg);
  }
  for (const e of events) e();
  if (firstStrikeStep) combat.struckFirst = struck;
}
