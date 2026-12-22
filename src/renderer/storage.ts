// Enregistrement des decks : fichier sur le disque dans l'app, localStorage dans un navigateur.
import type { Deck } from "../shared/deckValidation.ts";

interface Api {
  loadDecks(): Promise<Deck[] | null>;
  saveDecks(decks: Deck[]): Promise<boolean>;
}
const api = (window as unknown as { api?: Api }).api;
const KEY = "mcm-decks";

export async function loadDecks(): Promise<Deck[] | null> {
  if (api) return api.loadDecks();
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function saveDecks(decks: Deck[]): Promise<void> {
  if (api) {
    await api.saveDecks(decks);
    return;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(decks));
  } catch {
    /* stockage indisponible : on garde en mémoire */
  }
}

// Statistiques de parties : stats.json dans l'app, localStorage dans un navigateur.
import { sanitizeRecords, addRecord, type GameRecord } from "../shared/stats.ts";

interface StatsApi {
  loadStats?(): Promise<unknown>;
  saveStats?(records: GameRecord[]): Promise<boolean>;
}
const statsApi = (window as unknown as { api?: StatsApi }).api;
const STATS_KEY = "mcm-stats";

export async function loadStats(): Promise<GameRecord[]> {
  try {
    if (statsApi?.loadStats) return sanitizeRecords(await statsApi.loadStats());
    const raw = localStorage.getItem(STATS_KEY);
    return raw ? sanitizeRecords(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export async function saveStats(records: GameRecord[]): Promise<void> {
  try {
    if (statsApi?.saveStats) await statsApi.saveStats(records);
    else localStorage.setItem(STATS_KEY, JSON.stringify(records));
  } catch {
    /* stockage indisponible : les statistiques de cette partie sont perdues */
  }
}

export async function recordGame(rec: GameRecord): Promise<void> {
  await saveStats(addRecord(await loadStats(), rec));
}

// Partie interrompue (voir shared/savedGame.ts) : fichier dans l'app, localStorage dans un navigateur.
import { isSavedGame, type SavedGame } from "../shared/savedGame.ts";

interface GameApi {
  loadGame(): Promise<unknown>;
  saveGame(save: SavedGame): Promise<boolean>;
  clearGame(): Promise<boolean>;
}
const gameApi = (window as unknown as { api?: Partial<GameApi> }).api;
const GAME_KEY = "mcm-saved-game";

export async function loadSavedGame(): Promise<SavedGame | null> {
  try {
    const raw = gameApi?.loadGame ? await gameApi.loadGame() : JSON.parse(localStorage.getItem(GAME_KEY) ?? "null");
    return isSavedGame(raw) ? raw : null;
  } catch {
    return null;
  }
}

export async function saveSavedGame(save: SavedGame): Promise<void> {
  try {
    if (gameApi?.saveGame) await gameApi.saveGame(save);
    else localStorage.setItem(GAME_KEY, JSON.stringify(save));
  } catch {
    /* disque plein ou stockage indisponible : la partie continue sans sauvegarde */
  }
}

export async function clearSavedGame(): Promise<void> {
  try {
    if (gameApi?.clearGame) await gameApi.clearGame();
    else localStorage.removeItem(GAME_KEY);
  } catch {
    /* rien à effacer */
  }
}
