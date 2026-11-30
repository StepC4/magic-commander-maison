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
