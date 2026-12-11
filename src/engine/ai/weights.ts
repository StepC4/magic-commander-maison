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
// Réglage du 2026-12-11 sur les decks de départ (aggro plan 0,78…) : +8 % contre l'ancienne IA avec ces decks,
// mais −16 % avec les decks enregistrés de Stéphane. Annulé ; refait avec ses decks (77 étapes) :
// 65 contre 72 victoires, classement 50,7 % ± 2,2 sur 181 parties = aucun gain, non appliqué.
export const TUNED: Partial<Record<PlanStyle, Partial<Weights>>> = {};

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
