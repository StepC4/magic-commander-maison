// Écran des statistiques : victoires par deck, face à face entre decks, durée des parties.
import { useEffect, useState } from "react";
import { loadStats, saveStats } from "./storage.ts";
import { deckStats, matchups, overview, playerStats, winRate, type GameRecord } from "../shared/stats.ts";

const pct = (s: { wins: number; games: number }) => `${Math.round(winRate(s) * 100)} %`;
const fmtMin = (m: number) => (m < 1 ? "< 1 min" : m >= 60 ? `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")}` : `${Math.round(m)} min`);

export function StatsScreen() {
  const [records, setRecords] = useState<GameRecord[] | null>(null);
  const [deck, setDeck] = useState("");
  useEffect(() => {
    loadStats().then(setRecords);
  }, []);
  if (!records) return <div className="loading">Chargement…</div>;

  const ov = overview(records);
  const decks = deckStats(records);
  const players = playerStats(records);
  const vs = matchups(records).filter((m) => m.deck === deck);

  return (
    <div className="stats-screen">
      <h2>Statistiques</h2>
      {!records.length ? (
        <p className="hint">Aucune partie enregistrée pour l'instant. Les résultats s'ajoutent à la fin de chaque partie jouée sur cet ordinateur.</p>
      ) : (
        <>
          <div className="stats-summary">
            <div><b>{ov.games}</b> parties</div>
            <div><b>{fmtMin(ov.avgMinutes)}</b> en moyenne</div>
            <div><b>{Math.round(ov.avgTurns)}</b> tours en moyenne</div>
            <div>la plus longue : <b>{fmtMin(ov.longestMinutes)}</b></div>
          </div>

          <h3>Par deck</h3>
          <table className="stats-table">
            <thead>
              <tr><th>Deck</th><th>Parties</th><th>Victoires</th><th>Taux</th><th>Durée moy.</th><th>Tours moy.</th></tr>
            </thead>
            <tbody>
              {decks.map((d) => (
                <tr key={d.deck} className={d.deck === deck ? "sel" : ""} onClick={() => setDeck(d.deck)}>
                  <td>{d.deck}</td><td>{d.games}</td><td>{d.wins}</td><td>{pct(d)}</td><td>{fmtMin(d.avgMinutes)}</td><td>{Math.round(d.avgTurns)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>Face à face</h3>
          <label className="stats-pick">
            Deck :{" "}
            <select value={deck} onChange={(e) => setDeck(e.target.value)}>
              <option value="">— choisir —</option>
              {decks.map((d) => (
                <option key={d.deck} value={d.deck}>{d.deck}</option>
              ))}
            </select>
          </label>
          {deck && (
            <table className="stats-table">
              <thead>
                <tr><th>Contre</th><th>Parties</th><th>Victoires de {deck}</th><th>Taux</th></tr>
              </thead>
              <tbody>
                {vs.map((m) => (
                  <tr key={m.versus}><td>{m.versus}</td><td>{m.games}</td><td>{m.wins}</td><td>{pct(m)}</td></tr>
                ))}
                {!vs.length && <tr><td colSpan={4}>Pas encore de face à face.</td></tr>}
              </tbody>
            </table>
          )}

          <h3>Par joueur</h3>
          <table className="stats-table">
            <thead>
              <tr><th>Joueur</th><th>Parties</th><th>Victoires</th><th>Taux</th></tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr key={p.name}><td>{p.name}</td><td>{p.games}</td><td>{p.wins}</td><td>{pct(p)}</td></tr>
              ))}
            </tbody>
          </table>

          <h3>Dernières parties</h3>
          <ul className="stats-recent">
            {records.slice(-10).reverse().map((r) => (
              <li key={r.at}>
                {new Date(r.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} · {fmtMin(r.durationMs / 60000)} · {r.turns} tours ·{" "}
                {r.draw ? "partie nulle" : `gagnant : ${r.players.filter((p) => p.won).map((p) => `${p.name} (${p.deck})`).join(", ")}`}
              </li>
            ))}
          </ul>
          <button
            className="danger"
            onClick={() => {
              if (!confirm("Effacer toutes les statistiques de cet ordinateur ?")) return;
              saveStats([]);
              setRecords([]);
            }}
          >
            Effacer les statistiques
          </button>
        </>
      )}
    </div>
  );
}
