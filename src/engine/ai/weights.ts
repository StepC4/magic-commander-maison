// IA : poids de la note d'une position, par style de plan de jeu (agressif, combo, valeur, meule).
//
// Chaque poids multiplie une part de la note (1 = réglage d'origine, écrit à la main).
// Les valeurs de TUNED viennent du réglage automatique (scripts/tune.ts) : des parties à 4 joueurs
// où des IA aux poids légèrement différents s'affrontent, et où l'on garde ce qui gagne.
import type { CardDb } from "../../shared/cards.ts";
import { planOf, type PlanStyle } from "../aiPlan.ts";
import type { GameState } from "../types.ts";

export interface Weights {
  /** Points de vie (les siens et ceux des adversaires). */
  life: number;
  /** Cartes en main. */
  hand: number;
  /** Terrains en jeu (en plus de leur valeur de permanent). */
  land: number;
  /** Permanents en jeu (créatures, artefacts, enchantements…). */
  perm: number;
  /** Plan de jeu du deck (sources de mana tôt, moteur, combo…). */
  plan: number;
  /** Poids de la moyenne des adversaires. */
  oppAvg: number;
  /** Poids de l'adversaire le mieux placé. */
  oppTop: number;
  /** Prudence face à la contre-attaque après un combat. */
  crack: number;
}

export const WEIGHT_KEYS: (keyof Weights)[] = ["life", "hand", "land", "perm", "plan", "oppAvg", "oppTop", "crack"];
export const DEFAULT_WEIGHTS: Weights = { life: 1, hand: 1, land: 1, perm: 1, plan: 1, oppAvg: 1, oppTop: 1, crack: 1 };

/** Poids réglés par style (absents = poids d'origine). */
// Réglage du 2026-12-11 : 91 étapes (728 parties à 4 joueurs), moyenne des 50 dernières.
export const TUNED: Partial<Record<PlanStyle, Partial<Weights>>> = {
  aggro: { life: 1.09, hand: 1.13, land: 1.04, perm: 1.06, plan: 0.78, oppAvg: 0.96, oppTop: 0.81, crack: 1.12 },
  combo: { life: 1.13, hand: 1.0, land: 1.04, perm: 0.98, plan: 0.97, oppAvg: 0.95, oppTop: 1.03, crack: 1.12 },
  value: { life: 1.0, hand: 1.0, land: 1.01, perm: 0.89, plan: 0.85, oppAvg: 1.08, oppTop: 1.02, crack: 0.97 },
  mill: { life: 1.33, hand: 1.03, land: 1.18, perm: 1.07, plan: 0.91, oppAvg: 0.93, oppTop: 1.1, crack: 1.13 },
};

/** Réglage en cours (scripts/tune.ts) : poids imposés par place à la table, par style. */
let seatWeights: Record<number, Partial<Record<PlanStyle, Weights>>> | null = null;
export function setSeatWeights(v: Record<number, Partial<Record<PlanStyle, Weights>>> | null): void {
  seatWeights = v;
}

/** Poids avec lesquels le joueur `me` juge les positions. */
export function weightsFor(db: CardDb, s: GameState, me: number): Weights {
  const style = planOf(s, me, db).style;
  const seat = seatWeights?.[me]?.[style];
  if (seat) return seat;
  const tuned = TUNED[style];
  return tuned ? { ...DEFAULT_WEIGHTS, ...tuned } : DEFAULT_WEIGHTS;
}
