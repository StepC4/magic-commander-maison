// Cœur du moteur : création de la partie et application des actions des joueurs.
// applyAction ne modifie jamais l'état reçu : il renvoie un nouvel état.
import "./compile.ts";
import "./cards/index.ts";
// Le code est réparti dans src/engine/game/ ; ce fichier rassemble ses exports pour le reste du programme.
export { RuleError, newInstance, createGame } from "./game/setup.ts";
export { updatePainter, landBack, landFaces, cantBeCountered, counterItem, applyAction } from "./game/actions.ts";
export { decider, livingMetal, keepsRedMana } from "./game/turns.ts";
export { isSorcerySpeed, applyEtbRules, creatureTypesFor, askCreatureType, askYesNo, landLimit, commanderIdentity, manaOptions, manaQualifies, revoked, karnLocked, landManaDoublers, landManaBonus, askLandManaBonus } from "./game/lands.ts";
export { commanderTax, costReduction, coloredReduction, findAlt, foretellAlt, spellManaCost, genericAdjustment, trinisphere, castableFromTop, canSeeTop, playableBy, citadelTop, altModes, graveyardCastAlt, canCastNow, barracudaLocked, autoPay, additionalCost } from "./game/costs.ts";
export { emitTargeted, castWithoutPaying, copySpell, stackItemSpecs, freeCastSpecs, finishPermanentSpell } from "./game/stack.ts";
export { abilityList, activatedAbilities, cannotActivate, hasAnyCounter } from "./game/abilities.ts";
export { capAttacks, vowed, alreadyRazed, canAttack, attackBanned, cantBeAttacked, attackTaxFor, cantAttackOwner, publicEnemies, requiredDefenders, autoAssignDamage, lethalFor, assignmentError, maxBlocks } from "./game/combat.ts";
export { checkStateBased } from "./game/stateBased.ts";
export { whoMustAct, playableLands, playableExile, manaSources, blockersFor, planManaPayment, planAutoTap, planTapAll } from "./game/queries.ts";
export { type CopyHint, targetChoiceLabel, offerNewTargets } from "./game/copies.ts";

export { isCreature, isLand } from "./characteristics.ts";
