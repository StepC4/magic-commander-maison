// Messages échangés entre l'ordinateur qui héberge et les autres joueurs (en JSON).
import type { Action, DeckInput, GameState } from "../../engine/types.ts";
import pkg from "../../../package.json";

export const APP_VERSION: string = pkg.version;
export const DEFAULT_PORT = 47800;
export const MAX_PLAYERS = 4;

export interface LobbyPlayer {
  name: string;
  deckName: string;
  /** Commandant du deck (pour afficher sa carte). */
  commander?: string;
  connected: boolean;
  /** Place jouée par l'ordinateur de l'hôte. */
  ai?: boolean;
}

export type ToHost =
  | { t: "join"; name: string; deck: DeckInput; version: string }
  | { t: "actions"; actions: Action[] }
  /** Un invité change son deck pour la partie suivante. */
  | { t: "deck"; deck: DeckInput };

export type ToGuest =
  | { t: "lobby"; players: LobbyPlayer[]; you: number }
  | { t: "state"; state: GameState; seat: number }
  | { t: "error"; message: string }
  | { t: "notice"; message: string }
  | { t: "refused"; message: string }
  | { t: "closed" };
