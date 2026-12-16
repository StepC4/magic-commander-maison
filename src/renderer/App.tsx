import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "./db.ts";
import { loadDecks, saveDecks } from "./storage.ts";
import { starterDecks } from "../shared/starterDecks.ts";
import { canonicalizeDeck, newDeckId, type Deck } from "../shared/deckValidation.ts";
import { DeckEditor } from "./DeckEditor.tsx";
import { ImportDialog } from "./ImportDialog.tsx";
import { lookupCard } from "../shared/cards.ts";
import { GameSetup } from "./game/GameSetup.tsx";
import { GameBoard } from "./game/GameBoard.tsx";
import { createGame } from "../engine/game.ts";
import type { GameState, PlayerSetup } from "../engine/types.ts";
import type { Format } from "../shared/deckValidation.ts";
import type { NetSession } from "./net/session.ts";

export function App() {
  const [decks, setDecks] = useState<Deck[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [tab, setTab] = useState<"decks" | "play">("decks");
  const [game, setGame] = useState<{ state: GameState; net?: NetSession; replay?: { setups: PlayerSetup[]; format: Format } } | null>(null);
  const loaded = useRef(false);

  useEffect(() => {
    loadDecks().then((saved) => {
      const initial = saved && saved.length ? saved.map((d) => canonicalizeDeck(db, d)) : starterDecks(db);
      setDecks(initial);
      setSelectedId(initial[0]?.id ?? null);
      loaded.current = true;
    });
  }, []);

  // Sauvegarde automatique à chaque modification.
  useEffect(() => {
    if (loaded.current && decks) saveDecks(decks);
  }, [decks]);

  const selected = useMemo(() => decks?.find((d) => d.id === selectedId) ?? null, [decks, selectedId]);

  if (!decks) return <div className="loading">Chargement…</div>;

  const updateDeck = (deck: Deck) =>
    setDecks((all) => all!.map((d) => (d.id === deck.id ? { ...deck, updatedAt: new Date().toISOString() } : d)));

  const addDeck = (deck: Deck) => {
    setDecks((all) => [...all!, deck]);
    setSelectedId(deck.id);
  };

  const newDeck = () =>
    addDeck({ id: newDeckId(), name: "Nouveau deck", format: "duel", commanders: [], cards: [], updatedAt: new Date().toISOString() });

  const deleteDeck = (id: string) => {
    const rest = decks.filter((d) => d.id !== id);
    setDecks(rest);
    setSelectedId(rest[0]?.id ?? null);
  };

  const duplicateDeck = (deck: Deck) => addDeck({ ...deck, id: newDeckId(), name: `${deck.name} (copie)` });

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Magic Commander Maison</div>
        <nav>
          <button className={`tab ${tab === "decks" ? "active" : ""}`} onClick={() => setTab("decks")}>
            Mes decks
          </button>
          <button className={`tab ${tab === "play" ? "active" : ""}`} onClick={() => setTab("play")}>
            Jouer
          </button>
        </nav>
      </header>
      {tab === "play" && (
        <div className="main">
          {game ? (
            <GameBoard
              key={game.state.seed}
              initial={game.state}
              net={game.net}
              decks={decks}
              deckNames={game.replay?.setups.map((s) => s.deck.name)}
              onReplay={
                game.replay && game.net?.role !== "guest"
                  ? (picks) => {
                      const { format } = game.replay!;
                      const host = game.net?.role === "host" ? game.net : null;
                      // Nouveaux decks : l'hôte garde les decks des invités (envoyés par eux), le reste vient des choix.
                      const setups = game.replay!.setups.map((s, i) => {
                        const deck = (host ? host.seatDecks()[i] : undefined) ?? picks?.[i] ?? s.deck;
                        return { ...s, deck: picks?.[i] && !host ? picks[i]! : deck };
                      });
                      setGame({ ...game, state: createGame(db, setups, format), replay: { setups, format } });
                    }
                  : undefined
              }
              onQuit={() => {
                game.net?.close();
                setGame(null);
              }}
            />
          ) : (
            <GameSetup
              decks={decks}
              onStart={(setups, format) => setGame({ state: createGame(db, setups, format), replay: { setups, format } })}
              onNetStart={(state, net, replay) => setGame({ state, net, replay })}
            />
          )}
        </div>
      )}
      <div className="main" style={tab === "play" ? { display: "none" } : undefined}>
        <aside className="sidebar">
          <div className="sidebar-actions">
            <button className="primary" onClick={newDeck}>
              + Nouveau deck
            </button>
            <button onClick={() => setImporting(true)}>Importer une liste</button>
          </div>
          <ul className="deck-list">
            {decks.map((d) => {
              const cmd = d.commanders[0] ? lookupCard(db, d.commanders[0]) : undefined;
              return (
                <li key={d.id} className={d.id === selectedId ? "active" : ""} onClick={() => setSelectedId(d.id)}>
                  {cmd?.imageSmall ? <img src={cmd.imageSmall.replace("/small/", "/art_crop/")} alt="" /> : <div className="noart" />}
                  <div>
                    <div className="deck-name">{d.name}</div>
                    <div className="deck-meta">{d.format === "duel" ? "Duel" : "Multijoueur"}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>
        <section className="content">
          {selected ? (
            <DeckEditor
              key={selected.id}
              deck={selected}
              onChange={updateDeck}
              onDelete={() => deleteDeck(selected.id)}
              onDuplicate={() => duplicateDeck(selected)}
            />
          ) : (
            <div className="empty">Crée ou importe un deck pour commencer.</div>
          )}
        </section>
      </div>
      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onImport={(deck) => {
            addDeck(deck);
            setImporting(false);
          }}
        />
      )}
    </div>
  );
}
