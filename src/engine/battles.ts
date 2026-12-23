// Batailles (310) : protecteur, marqueurs défense, attaque. Toutes les batailles imprimées sont des Sièges (310.11) :
// un adversaire de son contrôleur la protège ; une fois vaincue (dernier marqueur défense retiré), elle est exilée
// et son contrôleur peut la lancer transformée sans payer son coût (capacité « @siegeDefeated », cards/battles.ts).
import type { CardDb } from "../shared/cards.ts";
import { battlefieldOf, cardData, isBattle, isCreature, isSiege, power, toughness } from "./characteristics.ts";
import { isOpponent } from "./teams.ts";
import type { CardInstance, GameState } from "./types.ts";

/** Joueurs qui peuvent protéger ce Siège : les adversaires encore en jeu de son contrôleur (310.11a). */
export function protectorOptions(state: GameState, controller: number): number[] {
  return state.players.filter((q) => !q.lost && q.id !== controller && isOpponent(state, controller, q.id)).map((q) => q.id);
}

/** Le protecteur de la bataille est-il encore valable (en jeu, et adversaire de son contrôleur pour un Siège) ? */
export function hasValidProtector(db: CardDb, state: GameState, inst: CardInstance): boolean {
  const p = inst.protector;
  if (p === undefined || !state.players[p] || state.players[p].lost) return false;
  if (isSiege(cardData(db, inst))) return protectorOptions(state, inst.controller).includes(p);
  return true;
}

/**
 * Protecteur choisi par défaut (et par l'IA) : l'adversaire qui défend le moins bien (le moins de force et d'endurance
 * en créatures dégagées), pour que la bataille tombe vite. À égalité, le suivant dans l'ordre du tour.
 */
export function defaultProtector(db: CardDb, state: GameState, controller: number): number | undefined {
  const opts = protectorOptions(state, controller);
  if (!opts.length) return undefined;
  const n = state.players.length;
  const defense = (q: number) =>
    battlefieldOf(state, q)
      .filter((i) => !i.tapped && isCreature(cardData(db, i)))
      .reduce((a, i) => a + Math.max(0, power(db, state, i)) + Math.max(0, toughness(db, state, i) - i.damage), 0);
  return [...opts].sort((a, b) => defense(a) - defense(b) || ((a - controller + n) % n) - ((b - controller + n) % n))[0];
}

/** Batailles que ce joueur peut attaquer : toutes celles dont le protecteur est un de ses adversaires (même les siennes, 310.8b). */
export function attackableBattles(db: CardDb, state: GameState, player: number): CardInstance[] {
  return state.battlefield
    .map((i) => state.cards[i])
    .filter((i): i is CardInstance => !!i && isBattle(cardData(db, i)) && i.protector !== undefined && i.protector !== player && !state.players[i.protector]?.lost && isOpponent(state, player, i.protector));
}
