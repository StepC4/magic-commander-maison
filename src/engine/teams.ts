// Troll à deux têtes (Two-Headed Giant, règles 810) : deux équipes de deux joueurs.
// Ces aides ne dépendent que de l'état : sans équipes, chaque joueur est seul dans la sienne.

import type { GameState } from "./types.ts";

/** Points de vie de départ d'une équipe en Commander Troll à deux têtes. */
export const TWO_HEADED_LIFE = 60;
/** Marqueurs poison qui font perdre une équipe (810.8d). */
export const TWO_HEADED_POISON = 15;

export function isTwoHeaded(state: GameState): boolean {
  return !!state.teams?.length;
}

/** Les joueurs de l'équipe de `player` (lui compris), dans l'ordre des sièges. */
export function teamOf(state: GameState, player: number): number[] {
  return state.teams?.find((t) => t.includes(player)) ?? [player];
}

/** Numéro de l'équipe de `player` (son siège s'il n'y a pas d'équipes). */
export function teamIndex(state: GameState, player: number): number {
  const i = state.teams?.findIndex((t) => t.includes(player)) ?? -1;
  return i >= 0 ? i : player;
}

export function sameTeam(state: GameState, a: number, b: number): boolean {
  return a === b || teamOf(state, a).includes(b);
}

/** `b` est-il un adversaire de `a` ? (Un coéquipier n'est pas un adversaire.) */
export function isOpponent(state: GameState, a: number, b: number): boolean {
  return !sameTeam(state, a, b);
}

/** Le coéquipier de `player`, s'il en a un. */
export function teammateOf(state: GameState, player: number): number | undefined {
  return teamOf(state, player).find((p) => p !== player);
}

/** `player` est-il un joueur actif ? En Troll à deux têtes, les deux joueurs de l'équipe active le sont (810.4). */
export function isActive(state: GameState, player: number): boolean {
  return player === state.activePlayer || (isTwoHeaded(state) && sameTeam(state, player, state.activePlayer));
}

/** Les joueurs actifs encore en jeu (le joueur actif « principal » d'abord). */
export function activeTeam(state: GameState): number[] {
  const team = teamOf(state, state.activePlayer).filter((p) => !state.players[p]?.lost);
  return [state.activePlayer, ...team.filter((p) => p !== state.activePlayer)];
}

/** Nom d'une équipe pour le journal et l'écran (« Alice et Bob »). */
export function teamName(state: GameState, player: number): string {
  return teamOf(state, player).map((p) => state.players[p]?.name ?? "?").join(" et ");
}

/**
 * Numéro du prochain tour de `player` (le tour en cours compte si `includeCurrent`), en sautant les joueurs éliminés.
 * En Troll à deux têtes, les équipes jouent chacune leur tour : le prochain tour d'un joueur est celui de son équipe.
 */
export function nextTurnNumberOf(state: GameState, player: number, includeCurrent = false): number {
  if (includeCurrent && isActive(state, player)) return state.turn;
  if (isTwoHeaded(state)) return state.turn + (isActive(state, player) ? 2 : 1);
  const n = state.players.length;
  let turn = state.turn;
  let seat = state.activePlayer;
  for (let k = 0; k < n * 2; k++) {
    seat = (seat + 1) % n;
    if (state.players[seat].lost) continue;
    turn++;
    if (seat === player) return turn;
  }
  return state.turn + n;
}

/**
 * `player` peut-il agir avec la priorité ? En Troll à deux têtes, l'équipe reçoit la priorité ensemble (810.5) :
 * le coéquipier de celui qui l'a peut aussi lancer un sort ou activer une capacité.
 */
export function hasPriority(state: GameState, player: number): boolean {
  return state.priority === player || (isTwoHeaded(state) && sameTeam(state, state.priority, player) && !state.players[player]?.lost);
}
