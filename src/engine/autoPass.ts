import { isActive } from "./teams.ts";
import type { CardDb } from "../shared/cards.ts";
import { cardData, isLand } from "./characteristics.ts";
import { costOf } from "./cardScripts.ts";
import { activatedAbilities, canCastNow, cannotActivate, manaOptions, playableExile } from "./game.ts";
import { targetKey } from "./targets.ts";
import type { Action, GameState } from "./types.ts";
import { autoManaForSpell, autoManaForCost } from "./autoMana.ts";

/** Le joueur qui a la priorité peut-il lancer un sort maintenant (mana compris) ? */
export function hasPlayableSpell(db: CardDb, s: GameState, player: number, instantOnly: boolean): boolean {
  const p = s.players[player];
  return [...p.hand, ...p.command, ...playableExile(s, player, db)].some((iid) => {
    const inst = s.cards[iid];
    if (!canCastNow(db, s, player, inst)) return false;
    const card = cardData(db, inst);
    if (instantOnly && !(card.typeLine.includes("Instant") || card.keywords.includes("Flash"))) return false;
    return autoManaForSpell(db, s, player, iid) !== null;
  }) || hasInstantAbility(db, s, player);
}

/**
 * Une capacité activable maintenant (coût en mana compris), hors mana et hors terrains
 * (pour ne pas s'arrêter à chaque fetchland).
 */
export function hasInstantAbility(db: CardDb, s: GameState, player: number): boolean {
  const onField = s.battlefield.some((iid) => {
    const inst = s.cards[iid];
    if (inst.controller !== player || isLand(cardData(db, inst))) return false;
    return activatedAbilities(db, s, inst).some((ab, i) => !ab.isMana && !ab.sorcery && cannotActivate(db, s, player, inst, i) === null && canPayAbility(db, s, player, inst, ab));
  });
  if (onField) return true;
  // Ninjutsu : depuis la main ou la zone de commandement, une fois les bloqueurs connus.
  const p = s.players[player];
  return [...p.hand, ...p.command].some((iid) => {
    const inst = s.cards[iid];
    return activatedAbilities(db, s, inst).some((ab, i) => !!ab.cost.sacrifice?.toHand && cannotActivate(db, s, player, inst, i) === null && canPayAbility(db, s, player, inst, ab));
  });
}

/** Peut-on copier maintenant une capacité sur la pile (Lithoform Engine, Peter Parker's Camera) ? */
function canCopyAbility(db: CardDb, s: GameState, player: number): boolean {
  return s.battlefield.some((iid) => {
    const inst = s.cards[iid];
    if (inst.controller !== player) return false;
    return activatedAbilities(db, s, inst).some((ab, i) => ab.copiesAbility && cannotActivate(db, s, player, inst, i) === null && canPayAbility(db, s, player, inst, ab));
  });
}

/** Le coût en mana de la capacité est-il payable (réserve + sources disponibles) ? */
function canPayAbility(db: CardDb, s: GameState, player: number, inst: GameState["cards"][string], ab: ReturnType<typeof activatedAbilities>[number]): boolean {
  try {
    const mana = costOf(db, s, ab, inst).mana;
    return !mana || autoManaForCost(db, s, player, mana, 0, { abilitySource: inst }) !== null;
  } catch {
    return true;
  }
}

/** Capacité activée d'un permanent qu'on contrôle, dégagé, qui peut s'engager pour du mana. */
function canTapSourceInResponse(db: CardDb, s: GameState, player: number, source?: string, ability?: string): boolean {
  if (!source || !ability || !/#a\d+$/.test(ability)) return false;
  const inst = s.cards[source];
  if (!inst || inst.zone !== "battlefield" || inst.controller !== player || inst.tapped) return false;
  return manaOptions(db, s, inst).length > 0;
}

/**
 * Faut-il passer automatiquement pour le joueur qui a la priorité ?
 * Le joueur actif s'arrête en phases principales ; pendant le combat et la fin de tour,
 * chaque joueur s'arrête s'il a quelque chose à jouer (éphémère, flash ou capacité).
 *
 * Arrêts des adversaires du joueur actif :
 * - début du combat : engager une créature avant qu'elle n'attaque ;
 * - déclaration des attaquants (s'il y a des attaquants) : répondre à l'attaque avant de bloquer ;
 * - déclaration des bloqueurs : agir une fois les bloqueurs connus, avant les blessures ;
 * - étape de fin.
 */
export function shouldAutoPass(db: CardDb, s: GameState): boolean {
  if (s.pending || s.winner !== null) return false;
  const player = s.priority;
  const active = isActive(s, player);
  const canRespond = () => hasPlayableSpell(db, s, player, true);
  if (s.stack.length) {
    const top = s.stack[s.stack.length - 1];
    if (top.controller === player) {
      // Son propre sort au-dessus de la pile : on garde la main (règle 117.3c) si l'on peut y répondre
      // soi-même (le copier, lancer autre chose par-dessus…) ; sinon on passe tout de suite aux adversaires.
      if (!top.ability) return !canRespond();
      // Sa propre capacité : on laisse les adversaires répondre… sauf si on peut la copier
      // (Lithoform Engine, Peter Parker's Camera) ou si elle vient d'un permanent dégagé qui produit
      // du mana : on garde la main pour l'engager en réponse (boucle Basalt Monolith + Rings).
      return !canCopyAbility(db, s, player) && !canTapSourceInResponse(db, s, player, top.source, top.ability);
    }
    return !canRespond();
  }
  const attacking = !!s.combat?.attacks.length;
  if (active) {
    if (s.step === "main1" || s.step === "main2") return false;
    if (s.step === "declareBlockers" || (s.step === "declareAttackers" && attacking)) return !canRespond();
    return true;
  }
  if (s.step === "beginCombat" || s.step === "declareBlockers" || s.step === "end") return !canRespond();
  if (s.step === "declareAttackers" && attacking) return !canRespond();
  return true;
}

/** Ce joueur a-t-il choisi de tout passer jusqu'à son prochain tour ? */
export function passesUntilTurn(s: GameState, player: number): boolean {
  return !!s.passUntilTurn?.includes(player);
}

/**
 * Signature d'une passe sur une capacité de la pile (déclenchée ou activée) contrôlée par un autre joueur :
 * la capacité (carte, effet, cibles) et tout ce qui permettrait au joueur d'y répondre (main, permanents dégagés,
 * réserve de mana). Quand le joueur a déjà passé sur une capacité identique pendant cette étape, sans que ses
 * ressources aient changé, on passe aussitôt pour les suivantes (dix déclenchements de Mesmeric Orb à la suite…).
 * Null s'il n'y a pas de capacité adverse au-dessus de la pile (un sort se juge toujours un par un).
 */
export function passKey(s: GameState, player: number): string | null {
  if (s.pending || s.winner !== null || !s.stack.length) return null;
  const top = s.stack[s.stack.length - 1];
  if (!top.ability || top.controller === player) return null;
  const p = s.players[player];
  if (!p) return null;
  const targets = top.targets.map((t) => targetKey(t)).join(",");
  const untapped = s.battlefield.filter((iid) => s.cards[iid]?.controller === player && !s.cards[iid].tapped).sort().join(",");
  const pool = Object.values(p.manaPool).join(",");
  return [s.turn, s.step, player, top.controller, top.name, top.ability, top.label, targets, p.hand.join(","), p.command.join(","), untapped, pool].join("|");
}

/**
 * Action à jouer automatiquement à la place d'un joueur, ou null s'il doit agir lui-même.
 * - « Passer jusqu'à mon prochain tour » : on passe toutes ses priorités, et s'il est le joueur actif
 *   (option prise pendant son propre tour) il n'attaque pas. Il garde la main pour les choix
 *   obligatoires : bloqueurs quand on l'attaque, sacrifices, défausses, cibles de ses déclenchements…
 * - Arrêts automatiques (`autoStops`) : voir shouldAutoPass.
 * - « Répondre à la prochaine occasion » (`stopNext`) : le joueur garde la main à sa prochaine priorité.
 * - `passed` : signatures des passes déjà faites (passKey), pour enchaîner les capacités identiques.
 */
export function autoAction(
  db: CardDb,
  s: GameState,
  autoStops: boolean,
  isAi: (player: number) => boolean = () => false,
  passed?: ReadonlySet<string>,
): Action | null {
  if (s.winner !== null) return null;
  // Un ordinateur dont le sort ou la capacité est au-dessus de la pile décide lui-même
  // (boucle Basalt Monolith + Rings : engager le Monolith en réponse à son propre dégagement).
  if (!s.pending && s.stack.length && s.stack[s.stack.length - 1].controller === s.priority && isAi(s.priority)) return null;
  if (s.pending) {
    const p = s.pending;
    if (p.kind === "declareAttackers" && passesUntilTurn(s, p.player)) return { type: "declareAttackers", player: p.player, attacks: [] };
    return null;
  }
  // « Répondre à la prochaine occasion » : il garde la main, même s'il passait tout jusqu'à son tour.
  if (s.stopNext?.includes(s.priority) && !isAi(s.priority)) return null;
  if (passesUntilTurn(s, s.priority)) return { type: "pass", player: s.priority };
  // Capacité identique à une autre sur laquelle ce joueur vient de passer (voir passKey) :
  // toujours pour l'ordinateur, avec les arrêts automatiques pour un humain.
  if (passed?.size && (autoStops || isAi(s.priority))) {
    const key = passKey(s, s.priority);
    if (key && passed.has(key)) return { type: "pass", player: s.priority };
  }
  return autoStops && shouldAutoPass(db, s) ? { type: "pass", player: s.priority } : null;
}
