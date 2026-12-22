// Reprendre une partie interrompue (l'appli a été fermée ou a planté) : solo, ou en réseau avec les invités qui reviennent.
import { useEffect, useRef, useState } from "react";
import { describeSaved, type SavedGame } from "../../shared/savedGame.ts";
import { HostSession, type NetSession } from "../net/session.ts";
import { DEFAULT_PORT, type LobbyPlayer } from "../net/protocol.ts";
import { canHost } from "../net/transport.ts";

interface Props {
  saved: SavedGame;
  onResume(save: SavedGame, net?: NetSession): void;
  onDiscard(): void;
}

export function ResumeGame({ saved, onResume, onDiscard }: Props) {
  const [session, setSession] = useState<HostSession | null>(null);
  const [players, setPlayers] = useState<LobbyPlayer[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const launched = useRef(false);
  // Salon rouvert mais abandonné : on referme le port.
  useEffect(() => () => void (!launched.current && session?.close()), [session]);

  const date = new Date(saved.savedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });

  const open = async () => {
    const s = new HostSession(saved.setups[0].name, saved.setups[0].deck);
    s.lobby.on(setPlayers);
    s.notice.on(setNotice);
    try {
      await s.open(DEFAULT_PORT);
      s.resume(saved.setups, saved.state);
      setSession(s);
      setPlayers(s.players());
      setError(null);
    } catch (e) {
      s.close();
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const go = () => {
    launched.current = true;
    onResume(saved, session ?? undefined);
  };

  return (
    <div className="net-box resume-game">
      <div>
        <b>↩ Partie interrompue</b> <span className="muted">({date})</span>
      </div>
      <div className="muted">{describeSaved(saved)}</div>
      {!session ? (
        <div className="row">
          {saved.net ? (
            <button className="primary" disabled={!canHost()} onClick={open}>
              Reprendre et rouvrir la partie
            </button>
          ) : (
            <button className="primary" onClick={go}>
              Reprendre la partie
            </button>
          )}
          <button onClick={onDiscard}>Abandonner cette partie</button>
        </div>
      ) : (
        <>
          <div>
            <b>Partie rouverte</b> (port {session.info?.port}). Les invités se reconnectent avec « Rejoindre une partie », la même adresse et exactement le même nom.
          </div>
          <ul className="net-addresses">
            {session.info?.addresses.map((a) => (
              <li key={a.address}>
                <code>{a.address}</code>
              </li>
            ))}
          </ul>
          <ul className="net-players">
            {players.map((p, i) => (
              <li key={i}>
                <b>{p.ai && "🤖 "}{p.name}</b> <span className="muted">{p.deckName}</span> {i > 0 && !p.ai && (p.connected ? "✅ de retour" : <span className="warn">en attente…</span>)}
              </li>
            ))}
          </ul>
          {notice && <div className="muted small-text">{notice}</div>}
          <div className="row">
            <button className="primary" onClick={go}>
              Reprendre maintenant
            </button>
            <button
              onClick={() => {
                session.close();
                setSession(null);
              }}
            >
              Annuler
            </button>
          </div>
        </>
      )}
      {error && <div className="warn">{error}</div>}
    </div>
  );
}
