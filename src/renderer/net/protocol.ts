// Messages échangés entre l'ordinateur qui héberge et les autres joueurs (en JSON).
import type { Action, DeckInput, GameState } from "../../engine/types.ts";
import pkg from "../../../package.json";

export const APP_VERSION: string = pkg.version;
export const DEFAULT_PORT = 47800;
export const MAX_PLAYERS = 4;
export const MAX_SPECTATORS = 8;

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
  | { t: "join"; name: string; deck?: DeckInput; version: string; /** Regarde seulement : ni deck, ni place, ni information cachée. */ spectator?: boolean }
  | { t: "actions"; actions: Action[] }
  /** Un invité change son deck pour la partie suivante. */
  | { t: "deck"; deck: DeckInput };

export type ToGuest =
  | { t: "lobby"; players: LobbyPlayer[]; you: number; spectator?: boolean }
  | { t: "state"; state: GameState; seat: number; spectator?: boolean }
  | { t: "error"; message: string }
  | { t: "notice"; message: string }
  | { t: "refused"; message: string }
  | { t: "closed" };
