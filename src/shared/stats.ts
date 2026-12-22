// Statistiques de parties : un enregistrement par partie terminée, gardé sur l'ordinateur du joueur.

import type { GameState } from "../engine/types.ts";
import { teamOf, teamIndex, isTwoHeaded } from "../engine/teams.ts";

export interface GameRecordPlayer {
  name: string;
  deck: string;
  ai: boolean;
  won: boolean;
}

export interface GameRecord {
  /** Date de fin (ISO). */
  at: string;
  durationMs: number;
  turns: number;
  format: string;
  /** Aucun gagnant (partie nulle). */
  draw?: boolean;
  players: GameRecordPlayer[];
  /** Équipes (Troll à deux têtes) : numéro d'équipe de chaque siège. */
  teams?: number[];
}

export interface DeckStat {
  deck: string;
  games: number;
  wins: number;
  avgTurns: number;
  avgMinutes: number;
}

export interface MatchupStat {
  deck: string;
  versus: string;
  games: number;
  wins: number;
}

/** Enregistrement d'une partie terminée. `deckNames` : deck de chaque siège. */
export function buildRecord(state: GameState, deckNames: string[], startedAt: number, now = Date.now()): GameRecord {
  const winners = state.winner !== null && state.winner >= 0 ? teamOf(state, state.winner) : [];
  const rec: GameRecord = {
    at: new Date(now).toISOString(),
    durationMs: Math.max(0, now - startedAt),
    turns: state.turn,
    format: state.format,
    players: state.players.map((p, i) => ({ name: p.name, deck: deckNames[i] ?? "?", ai: !!state.ai?.includes(p.id), won: winners.includes(p.id) })),
  };
  if (!winners.length) rec.draw = true;
  if (isTwoHeaded(state)) rec.teams = state.players.map((p) => teamIndex(state, p.id));
  return rec;
}

const MAX_RECORDS = 5000;

export function addRecord(records: GameRecord[], rec: GameRecord): GameRecord[] {
  return [...records, rec].slice(-MAX_RECORDS);
}

const rate = (wins: number, games: number) => (games ? wins / games : 0);
export const winRate = (s: { wins: number; games: number }) => rate(s.wins, s.games);

/** Résultats par deck (un siège = une partie jouée par ce deck). */
export function deckStats(records: GameRecord[]): DeckStat[] {
  const m = new Map<string, { games: number; wins: number; turns: number; ms: number }>();
  for (const r of records) {
    for (const p of r.players) {
      const s = m.get(p.deck) ?? { games: 0, wins: 0, turns: 0, ms: 0 };
      s.games++;
      if (p.won) s.wins++;
      s.turns += r.turns;
      s.ms += r.durationMs;
      m.set(p.deck, s);
    }
  }
  return [...m.entries()]
    .map(([deck, s]) => ({ deck, games: s.games, wins: s.wins, avgTurns: s.turns / s.games, avgMinutes: s.ms / s.games / 60000 }))
    .sort((a, b) => b.games - a.games || winRate(b) - winRate(a) || a.deck.localeCompare(b.deck));
}

/** Résultats d'un deck contre chaque deck adverse (les coéquipiers ne comptent pas). */
export function matchups(records: GameRecord[]): MatchupStat[] {
  const m = new Map<string, MatchupStat>();
  for (const r of records) {
    r.players.forEach((a, i) => {
      r.players.forEach((b, j) => {
        if (i === j || (r.teams && r.teams[i] === r.teams[j])) return;
        const key = `${a.deck}\u0000${b.deck}`;
        const s = m.get(key) ?? { deck: a.deck, versus: b.deck, games: 0, wins: 0 };
        s.games++;
        if (a.won) s.wins++;
        m.set(key, s);
      });
    });
  }
  return [...m.values()].sort((x, y) => x.deck.localeCompare(y.deck) || y.games - x.games || x.versus.localeCompare(y.versus));
}

/** Résultats par joueur humain (nom saisi), l'ordinateur étant regroupé à part. */
export function playerStats(records: GameRecord[]): { name: string; games: number; wins: number }[] {
  const m = new Map<string, { name: string; games: number; wins: number }>();
  for (const r of records) {
    for (const p of r.players) {
      if (p.ai) continue;
      const s = m.get(p.name) ?? { name: p.name, games: 0, wins: 0 };
      s.games++;
      if (p.won) s.wins++;
      m.set(p.name, s);
    }
  }
  return [...m.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
}

export function overview(records: GameRecord[]): { games: number; avgMinutes: number; avgTurns: number; longestMinutes: number } {
  const games = records.length;
  if (!games) return { games: 0, avgMinutes: 0, avgTurns: 0, longestMinutes: 0 };
  return {
    games,
    avgMinutes: records.reduce((a, r) => a + r.durationMs, 0) / games / 60000,
    avgTurns: records.reduce((a, r) => a + r.turns, 0) / games,
    longestMinutes: Math.max(...records.map((r) => r.durationMs)) / 60000,
  };
}

/** Vérifie qu'une donnée lue sur le disque ressemble à des enregistrements. */
export function sanitizeRecords(raw: unknown): GameRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is GameRecord =>
      !!r && typeof r.at === "string" && typeof r.durationMs === "number" && typeof r.turns === "number" && Array.isArray(r.players) &&
      r.players.every((p: unknown) => !!p && typeof (p as GameRecordPlayer).deck === "string" && typeof (p as GameRecordPlayer).won === "boolean"),
  );
}
