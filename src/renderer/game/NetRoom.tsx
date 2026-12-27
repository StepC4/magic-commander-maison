// Salon de fin de partie en réseau : tout le monde reste connecté, chacun rechoisit son deck, l'hôte relance.
import { useEffect, useState } from "react";
import { FORMAT_LABELS, type Deck, type Format } from "../../shared/deckValidation.ts";
import type { DeckInput, GameState, PlayerSetup } from "../../engine/types.ts";
import type { NetSession } from "../net/session.ts";
import type { LobbyPlayer } from "../net/protocol.ts";
import { DeckChoice, PlayerCommander } from "./DeckChoice.tsx";

const toInput = (d: Deck): DeckInput => ({ name: d.name, commanders: d.commanders, cards: d.cards });

export function NetRoom({ net, decks, setups, format: initialFormat, onLaunch, onGame, onQuit }: {
  net: NetSession;
  decks: Deck[];
  /** Joueurs de la partie qui vient de finir (hôte seulement). */
  setups?: PlayerSetup[];
  format?: Format;
  onLaunch(setups: PlayerSetup[], format: Format): void;
  /** Invité : l'hôte a relancé une partie. */
  onGame(state: GameState): void;
  onQuit(): void;
}) {
  const playable = decks.filter((d) => d.commanders.length > 0);
  const host = net.role === "host" ? net : null;
  const [players, setPlayers] = useState<LobbyPlayer[]>(() => (host ? host.players() : (net.role === "guest" ? net.lastLobby : null) ?? []));
  const [format, setFormat] = useState<Format>(initialFormat ?? "multi");
  useEffect(() => {
    const offs = [net.lobby.on(setPlayers)];
    if (net.role === "guest") offs.push(net.state.on(onGame));
    return () => offs.forEach((off) => off?.());
  }, [net]); // eslint-disable-line react-hooks/exhaustive-deps

  const idOf = (deckName: string) => playable.find((d) => d.name === deckName)?.id ?? "";
  const pick = (seat: number, id: string) => {
    const d = playable.find((x) => x.id === id);
    if (!d) return;
    if (host) host.setSeatDeck(seat, toInput(d));
    else if (net.role === "guest") net.sendDeck(toInput(d));
  };
  const canPick = (i: number) => (host ? i === 0 || !!players[i]?.ai : i === net.seat);

  const launch = () => {
    if (!host || !setups) return;
    const decksNow = host.seatDecks();
    onLaunch(setups.map((s, i) => ({ ...s, deck: decksNow[i] ?? s.deck })), format);
  };

  return (
    <div className="setup">
      <h2>Salon — choisis ton deck</h2>
      <p className="hint">
        {net.role === "guest" && net.spectator ? "Tu regardes la partie : la suivante démarrera quand l'hôte la lancera." : host ? "Les joueurs restent connectés. Chacun choisit son deck pour la prochaine partie, puis lance quand tout le monde est prêt." : "Choisis ton deck pour la prochaine partie : l'hôte la lancera quand tout le monde est prêt."}
      </p>
      <div className="setup-players">
        {players.map((p, i) =>
          canPick(i) ? (
            <DeckChoice key={i} decks={playable} deckId={idOf(p.deckName)} onChange={(id) => pick(i, id)}>
              <b>
                {p.ai && "🤖 "}
                {p.name} {i === net.seat && <span className="muted">(toi)</span>}
              </b>
              {!p.connected && !p.ai && <span className="warn">déconnecté</span>}
            </DeckChoice>
          ) : (
            <div key={i} className="setup-player">
              <PlayerCommander name={p.commander} />
              <b>
                {p.ai && "🤖 "}
                {p.name}
              </b>
              <span className="muted">{p.deckName}</span>
              {!p.connected && !p.ai ? <span className="warn">déconnecté</span> : <span className="ready">✓ connecté</span>}
            </div>
          ),
        )}
      </div>
      <div className="row">
        {host && (
          <>
            <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button className="primary big" disabled={!setups} onClick={launch}>
              Lancer la partie
            </button>
          </>
        )}
        {!host && <span className="muted">En attente du lancement par l'hôte…</span>}
        <button onClick={onQuit}>Quitter</button>
      </div>
    </div>
  );
}
