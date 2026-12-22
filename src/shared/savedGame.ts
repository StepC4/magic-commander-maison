// Partie interrompue : instantané enregistré sur le disque de l'hôte (ou de l'ordinateur en solo).
import type { GameState, PlayerSetup } from "../engine/types.ts";
import type { Format } from "./deckValidation.ts";

export interface SavedGame {
  /** Format du fichier, pour ignorer un enregistrement d'une version incompatible. */
  v: 1;
  savedAt: string;
  appVersion: string;
  /** Partie hébergée en réseau (les invités reviennent avec leur nom). */
  net: boolean;
  format: Format;
  setups: PlayerSetup[];
  state: GameState;
}

export function isSavedGame(x: unknown): x is SavedGame {
  const s = x as SavedGame | null;
  return !!s && s.v === 1 && !!s.state && Array.isArray(s.state.players) && Array.isArray(s.setups) && s.setups.length === s.state.players.length;
}

/** Résumé court pour la bannière « Reprendre ». */
export function describeSaved(s: SavedGame): string {
  const names = s.state.players.map((p) => p.name).join(", ");
  return `${names} · tour ${s.state.turn}${s.net ? " · en réseau" : ""}`;
}
