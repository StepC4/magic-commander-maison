// IA : réglages (budget de réflexion, profondeur) et horloge.


// ───────────────────────── Réglages ─────────────────────────

export interface AiOptions {
  /** Temps de réflexion maximal par décision (millisecondes). */
  budgetMs?: number;
}

export const DEFAULT_BUDGET = 1500;
/** Nombre maximal d'actions jouées pendant une simulation (garde-fou contre les boucles). */
export const ROLLOUT_STEPS = 120;
/** Gain minimal pour qu'une capacité activée vaille la peine (évite les activations inutiles). */
export const ABILITY_MIN_GAIN = 0.2;
/** Coût d'une capacité « de dernier moment » jouée trop tôt (bloqueur perdu, souplesse perdue). */
export const LAST_MOMENT_PENALTY = 1.0;
/** Profondeur maximale des coups enchaînés regardés en phase principale (le coup joué + 3 coups suivants). */
export const MAX_FOLLOW_DEPTH = 3;
/** Gain minimal d'un coup suivant pour qu'il compte au-delà du deuxième coup. */
export const DEEP_MIN_GAIN = 1.0;

/** Horloge simple (tests et navigateur). */
const wallClock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
let clock: () => number = wallClock;
export const now = () => clock();
/**
 * Remplace l'horloge du budget de réflexion (millisecondes). Les tests utilisent le temps processeur :
 * quand plusieurs fichiers de test tournent en parallèle, l'IA garde le même temps de calcul
 * au lieu de voir son budget mangé par les autres processus. Sans argument : horloge normale.
 */
export function setAiClock(fn?: () => number): void {
  clock = fn ?? wallClock;
}
