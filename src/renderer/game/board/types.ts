// Table de jeu : types et constantes partagés par les morceaux de la table.
import type { TargetSpec } from "../../../engine/targets.ts";
import type { NetSession } from "../../net/session.ts";
import type { Deck } from "../../../shared/deckValidation.ts";
import type { DeckInput, GameState, Target, ManaColor } from "../../../engine/types.ts";

export interface Props {
  initial: GameState;
  /** Partie en réseau : chaque ordinateur ne montre que son joueur. */
  net?: NetSession;
  onQuit(): void;
  /** Appelé à chaque nouvel état de la partie (hôte ou solo) : sert à sauvegarder la partie. */
  onProgress?(state: GameState): void;
  /** Fin de partie : relance une partie avec les mêmes decks, joueurs et options (absent pour un invité). */
  onReplay?(decks?: (DeckInput | undefined)[]): void;
  /** Partie en réseau terminée : retourner au salon pour rechoisir les decks. */
  onRoom?(): void;
  /** Decks enregistrés, pour en changer entre deux parties. */
  decks?: Deck[];
  /** Nom du deck actuel de chaque joueur (local). */
  deckNames?: string[];
  /** Appelé une fois, quand la partie se termine (statistiques). */
  onFinished?(state: GameState, startedAt: number): void;
}

/** Donjons : nom et nombre de salles. */
export const DUNGEON_LABELS: Record<string, [string, number]> = { mine: ["Lost Mine of Phandelver", 7], tomb: ["Tomb of Annihilation", 5], madmage: ["Dungeon of the Mad Mage", 9] };

export type Purpose = { what: "cast"; castMode?: string; costChoices?: string[] } | { what: "ability"; index: number; costChoices: string[] } | { what: "trigger" };

export type Mode =
  | { kind: "idle" }
  /** Mana phyrexian : combien de symboles payer en 2 PV. */
  | { kind: "phy"; iid: string; n: number; castMode?: string }
  | { kind: "x"; iid: string; value: number; purpose: Purpose }
  | { kind: "cost"; iid: string; index: number; n: number; zone: "battlefield" | "hand"; label: string; chosen: string[]; castMode?: string; forCast?: boolean; anyMin?: number; minPower?: number }
  | { kind: "target"; iid: string; x: number; specs: TargetSpec[]; chosen: Target[]; purpose: Purpose }
  /** Convocation / improvisation : un clic sur un permanent dégagé l'engage pour payer le sort, puis « Lancer ». */
  | { kind: "tapPay"; iid: string; targets: Target[]; x: number; castMode?: string; costChoices?: string[]; tapped: string[]; start: GameState; count?: number };

export interface Menu {
  x: number;
  y: number;
  iid?: string;
  player?: number;
  /** Menu ouvert au clic gauche : centré, ne se ferme qu'avec ses boutons. */
  centered?: boolean;
}

/** Marqueurs proposés par l'outil manuel (en plus de ceux déjà posés sur la carte). */
export const COMMON_COUNTERS = ["+1/+1", "-1/-1", "loyalty", "charge", "lore", "shield", "stun", "time"];
export const COUNTER_LABEL: Record<string, string> = { loyalty: "loyauté", charge: "charge", lore: "histoire", shield: "bouclier", stun: "étourdissement", time: "temps" };

export const COLOR_LABEL: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };
/** Pause avant de montrer un coup de l'ordinateur (sort, attaque, choix…), pour qu'on puisse le suivre. */
export const AI_PAUSE_MS = 450;
