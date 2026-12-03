import type { CardDb } from "../shared/cards.ts";
import { cardData, isLand } from "./characteristics.ts";
import { activatedAbilities, canCastNow, cannotActivate, planAutoTap, playableExile } from "./game.ts";
import type { GameState } from "./types.ts";

/** Le joueur qui a la priorité peut-il lancer un sort maintenant (mana compris) ? */
export function hasPlayableSpell(db: CardDb, s: GameState, player: number, instantOnly: boolean): boolean {
  const p = s.players[player];
  return [...p.hand, ...p.command, ...playableExile(s, player)].some((iid) => {
    const inst = s.cards[iid];
    if (!canCastNow(db, s, player, inst)) return false;
    const card = cardData(db, inst);
    if (instantOnly && !(card.typeLine.includes("Instant") || card.keywords.includes("Flash"))) return false;
    return planAutoTap(db, s, player, iid) !== null;
  }) || hasInstantAbility(db, s, player);
}

/** Une capacité activable maintenant, hors mana et hors terrains (pour ne pas s'arrêter à chaque fetchland). */
export function hasInstantAbility(db: CardDb, s: GameState, player: number): boolean {
  return s.battlefield.some((iid) => {
    const inst = s.cards[iid];
    if (inst.controller !== player || isLand(cardData(db, inst))) return false;
    return activatedAbilities(db, s, inst).some((ab, i) => !ab.isMana && !ab.sorcery && cannotActivate(db, s, player, inst, i) === null);
  });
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
  const active = player === s.activePlayer;
  const canRespond = () => hasPlayableSpell(db, s, player, true);
  if (s.stack.length) {
    const top = s.stack[s.stack.length - 1];
    if (top.controller === player) return true; // on laisse les adversaires répondre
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
