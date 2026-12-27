// Salons du jeu en réseau : héberger une partie sur cet ordinateur, ou rejoindre celle d'un ami.
import { useEffect, useRef, useState } from "react";
import { db } from "../db.ts";
import { createGame } from "../../engine/game.ts";
import { FORMAT_LABELS, type Deck, type Format } from "../../shared/deckValidation.ts";
import type { DeckInput, GameState, PlayerSetup } from "../../engine/types.ts";
import { GuestSession, HostSession, type NetSession } from "../net/session.ts";
import { freeAiNames } from "../../shared/aiNames.ts";
import { DEFAULT_PORT, MAX_PLAYERS, type LobbyPlayer } from "../net/protocol.ts";
import { canHost } from "../net/transport.ts";
import { DeckChoice, PlayerCommander } from "./DeckChoice.tsx";

interface Props {
  decks: Deck[];
  onStart(state: GameState, session: NetSession, replay?: { setups: PlayerSetup[]; format: Format }): void;
}

const remember = (key: string, fallback: string) => {
  try {
    return localStorage.getItem(`mcm-net-${key}`) ?? fallback;
  } catch {
    return fallback;
  }
};
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(`mcm-net-${key}`, value);
  } catch {
    /* rien */
  }
};

const deckInput = (d: Deck): DeckInput => ({ name: d.name, commanders: d.commanders, cards: d.cards });

/** Nom de l'interface réseau, pour aider à choisir la bonne adresse. */
function addressLabel(address: string, name: string) {
  if (address.startsWith("26.")) return "Radmin VPN";
  if (address.startsWith("100.")) return "Tailscale";
  if (/zerotier|^zt/i.test(name)) return "ZeroTier";
  if (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) return `réseau local (${name})`;
  return name;
}

function PlayerList({ players, onKick }: { players: LobbyPlayer[]; onKick?: (seat: number) => void }) {
  return (
    <ul className="net-players">
      {players.map((p, i) => (
        <li key={i}>
          <PlayerCommander name={p.commander} />
          {p.ai && "🤖 "}
          <b>{p.name}</b> {i === 0 && <span className="muted">(hôte)</span>}
          {p.ai && <span className="muted">(ordinateur)</span>} · {p.deckName}
          {!p.connected && <span className="warn"> déconnecté</span>}
          {onKick && i > 0 && (
            <button className="small" onClick={() => onKick(i)}>
              Retirer
            </button>
          )}
        </li>
      ))}
      {Array.from({ length: MAX_PLAYERS - players.length }, (_, i) => (
        <li key={`free${i}`} className="muted">
          Place libre
        </li>
      ))}
    </ul>
  );
}

export function NetHost({ decks, onStart }: Props) {
  const [name, setName] = useState(() => remember("name", "Joueur 1"));
  const [deckId, setDeckId] = useState(decks[0]?.id ?? "");
  const [session, setSession] = useState<HostSession | null>(null);
  const [players, setPlayers] = useState<LobbyPlayer[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<Format>("duel");
  const [formatTouched, setFormatTouched] = useState(false);
  /** Troll à deux têtes (4 joueurs) : équipe de chaque place. */
  const [twoHeaded, setTwoHeaded] = useState(false);
  const [teams, setTeams] = useState([0, 0, 1, 1]);
  const thg = twoHeaded && players.length === 4;
  const teamsOk = !thg || [0, 1].every((t) => teams.filter((x) => x === t).length === 2);
  /** Deck de la prochaine IA ajoutée à la table. */
  const [aiName, setAiName] = useState("");
  const [aiDeckId, setAiDeckId] = useState(decks[1]?.id ?? decks[0]?.id ?? "");
  const started = useRef(false);
  const deck = decks.find((d) => d.id === deckId);
  const aiDeck = decks.find((d) => d.id === aiDeckId);

  // Fermer le salon si on quitte l'écran sans lancer la partie.
  useEffect(() => () => void (!started.current && session?.close()), [session]);

  useEffect(() => {
    if (!formatTouched) setFormat(players.length > 2 ? "multi" : "duel");
  }, [players.length, formatTouched]);

  useEffect(() => {
    if (session && deck) session.updateHost(name.trim() || "Hôte", deckInput(deck));
  }, [name, deckId]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async () => {
    if (!deck) return;
    store("name", name);
    const s = new HostSession(name.trim() || "Hôte", deckInput(deck));
    s.lobby.on(setPlayers);
    s.notice.on((n) => setNotices((all) => [...all.slice(-4), n]));
    try {
      await s.open(DEFAULT_PORT);
      setSession(s);
      setPlayers(s.players());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const launch = () => {
    if (!session) return;
    started.current = true;
    const setups = session.start().map((x, i) => (thg ? { ...x, team: teams[i] } : x));
    const fmt: Format = thg ? "multi" : format;
    onStart(createGame(db, setups, fmt), session, { setups, format: fmt });
  };

  if (!canHost()) return <p className="warn">Pour héberger une partie, utilise l'application installée sur Windows.</p>;

  return (
    <div className="net-panel">
      <div className="setup-players single">
        <DeckChoice decks={decks} deckId={deckId} onChange={setDeckId}>
          <label>
            Ton nom <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
          </label>
        </DeckChoice>
      </div>
      {!session ? (
        <button className="primary big" disabled={!deck} onClick={open}>
          Ouvrir la partie
        </button>
      ) : (
        <>
          <div className="net-box">
            <div>
              <b>Partie ouverte.</b> Donne à ton ami une de ces adresses (port {session.info?.port}) :
            </div>
            <ul className="net-addresses">
              {session.info?.addresses.map((a) => (
                <li key={a.address}>
                  <code>{a.address}</code> <span className="muted">{addressLabel(a.address, a.name)}</span>{" "}
                  <button type="button" className="copy-address" onClick={(e) => { const b = e.currentTarget; void navigator.clipboard?.writeText(a.address); b.textContent = "✓ Copié"; setTimeout(() => (b.textContent = "📋 Copier"), 1500); }}>
                    📋 Copier
                  </button>
                </li>
              ))}
              {!session.info?.addresses.length && <li className="warn">Aucune adresse réseau trouvée : vérifie ta connexion.</li>}
            </ul>
            <div className="muted small-text">
              Si ton ami n'est pas chez toi, utilisez tous les deux un réseau privé comme Radmin VPN ou Tailscale (adresse en 26.x ou 100.x), ou
              ouvre le port {DEFAULT_PORT} sur ta box. Si Windows demande l'autorisation du pare-feu, accepte.
            </div>
          </div>
          <h3>Joueurs</h3>
          <PlayerList players={players} onKick={(i) => session.kick(i)} />
          {players.length < MAX_PLAYERS && (
            <div className="setup-players single">
              <DeckChoice
                decks={decks}
                deckId={aiDeckId}
                onChange={setAiDeckId}
                after={
                  <>
                    <select value={aiName} onChange={(e) => setAiName(e.target.value)} title="Nom de l'ordinateur">
                      <option value="">Nom au hasard</option>
                      {freeAiNames(players.map((p) => p.name)).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                    <button disabled={!aiDeck} onClick={() => aiDeck && (setError(session.addAi(deckInput(aiDeck), aiName || undefined)), setAiName(""))}>
                      🤖 Ajouter un ordinateur
                    </button>
                    <span className="muted small-text">L'IA joue sur ton ordinateur : garde l'application ouverte pendant la partie.</span>
                  </>
                }
              />
            </div>
          )}
          {notices.length > 0 && <div className="muted small-text">{notices[notices.length - 1]}</div>}
          {players.length === 4 && (
            <div className="net-box">
              <label title="Deux équipes de deux : 60 points de vie partagés par équipe, les coéquipiers jouent leur tour ensemble.">
                <input type="checkbox" checked={twoHeaded} onChange={(e) => setTwoHeaded(e.target.checked)} /> 🤝 Troll à deux têtes (2 contre 2)
              </label>
              {thg && (
                <ul className="net-players">
                  {players.map((p, i) => (
                    <li key={i}>
                      <b>{p.name}</b>{" "}
                      <select value={teams[i]} onChange={(e) => setTeams((t) => t.map((x, j) => (j === i ? Number(e.target.value) : x)))}>
                        <option value={0}>Équipe A</option>
                        <option value={1}>Équipe B</option>
                      </select>
                    </li>
                  ))}
                </ul>
              )}
              {!teamsOk && <div className="warn">Il faut deux joueurs dans chaque équipe.</div>}
            </div>
          )}
          <div className="row">
            <select
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as Format);
                setFormatTouched(true);
              }}
            >
              {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button className="primary big" disabled={players.length < 2 || !teamsOk} onClick={launch}>
              {players.length < 2 ? "En attente d'un autre joueur…" : thg ? "Lancer la partie en Troll à deux têtes" : `Lancer la partie à ${players.length}`}
            </button>
          </div>
        </>
      )}
      {error && <div className="warn">{error}</div>}
    </div>
  );
}

export function NetJoin({ decks, onStart }: Props) {
  const [name, setName] = useState(() => remember("name", "Joueur 2"));
  const [address, setAddress] = useState(() => remember("address", ""));
  const [deckId, setDeckId] = useState(decks[0]?.id ?? "");
  const [spectate, setSpectate] = useState(false);
  const [session, setSession] = useState<GuestSession | null>(null);
  const [players, setPlayers] = useState<LobbyPlayer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const deck = decks.find((d) => d.id === deckId);

  useEffect(() => () => void (!started.current && session?.close()), [session]);

  const connect = () => {
    if ((!deck && !spectate) || !address.trim()) return;
    store("name", name);
    store("address", address.trim());
    const s = new GuestSession();
    s.lobby.on(setPlayers);
    s.state.on((state) => {
      if (started.current) return;
      started.current = true;
      onStart(state, s);
    });
    s.ended.on((reason) => {
      if (started.current) return;
      setError(reason);
      setSession(null);
      setPlayers(null);
    });
    s.connect(address, name.trim() || "Invité", spectate || !deck ? null : deckInput(deck), spectate);
    setSession(s);
    setError(null);
  };

  const cancel = () => {
    session?.close();
    setSession(null);
    setPlayers(null);
  };

  return (
    <div className="net-panel">
      <div className="setup-players single">
        {spectate ? (
          <label>
            Ton nom <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} disabled={!!session} />
          </label>
        ) : (
          <DeckChoice decks={decks} deckId={deckId} onChange={setDeckId} disabled={!!session}>
            <label>
              Ton nom <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} disabled={!!session} />
            </label>
          </DeckChoice>
        )}
      </div>
      <label className="check" title="Tu suis la partie sans jouer : tu ne vois ni les mains ni les bibliothèques. Tu peux rejoindre en cours de partie.">
        <input type="checkbox" checked={spectate} onChange={(e) => setSpectate(e.target.checked)} disabled={!!session} /> 👁 Regarder seulement (spectateur)
      </label>
      <div className="row">
        <label>
          Adresse de l'hôte{" "}
          <input
            value={address}
            placeholder="ex. 26.12.34.56"
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !session && connect()}
            disabled={!!session}
          />
        </label>
        {!session ? (
          <button className="primary" disabled={(!deck && !spectate) || !address.trim()} onClick={connect}>
            Se connecter
          </button>
        ) : (
          <button onClick={cancel}>Annuler</button>
        )}
      </div>
      {session && !players && <div className="muted">Connexion…</div>}
      {players && (
        <>
          <div>
            <b>Connecté.</b> En attente du lancement par l'hôte…
          </div>
          <PlayerList players={players} />
        </>
      )}
      {error && <div className="warn">{error}</div>}
    </div>
  );
}
