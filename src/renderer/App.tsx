import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "./db.ts";
import { loadDecks, saveDecks, loadSavedGame, saveSavedGame, clearSavedGame } from "./storage.ts";
import type { SavedGame } from "../shared/savedGame.ts";
import { APP_VERSION } from "./net/protocol.ts";
import { starterDecks } from "../shared/starterDecks.ts";
import { canonicalizeDeck, newDeckId, type Deck } from "../shared/deckValidation.ts";
import { DeckEditor } from "./DeckEditor.tsx";
import { ImportDialog } from "./ImportDialog.tsx";
import { lookupCard } from "../shared/cards.ts";
import { NetRoom } from "./game/NetRoom.tsx";
import { GameSetup } from "./game/GameSetup.tsx";
import { GameBoard } from "./game/GameBoard.tsx";
import { createGame } from "../engine/game.ts";
import type { GameState, PlayerSetup } from "../engine/types.ts";
import type { Format } from "../shared/deckValidation.ts";
import type { NetSession } from "./net/session.ts";
import { useLook } from "./look.ts";
import { toggleFullscreen, useFullscreen } from "./fullscreen.ts";
import { HomeScreen } from "./HomeScreen.tsx";
import { StatsScreen } from "./StatsScreen.tsx";
import { recordGame } from "./storage.ts";
import { buildRecord } from "../shared/stats.ts";
import { OptionsDialog } from "./OptionsDialog.tsx";
import { DeckOverview } from "./DeckOverview.tsx";
import { ColorPips } from "./Mana.tsx";
import { commanderIdentity, deckSize } from "../shared/deckValidation.ts";

const isPre = (d: Deck) => d.id.startsWith("starter-");
const sameContent = (a: Deck, b: Deck) => {
  const key = (d: Deck) => JSON.stringify([d.commanders, [...d.cards].map((c) => `${c.count} ${c.name}`).sort()]);
  return key(a) === key(b);
};

export function App() {
  const [deckTab, setDeckTab] = useState<"pre" | "players">("pre");
  const [decks, setDecks] = useState<Deck[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const { isNewLook } = useLook();
  // Nouveau look : on arrive sur l'écran d'accueil (« home »). Look classique : directement sur Mes decks.
  const [tab, setTab] = useState<"home" | "decks" | "play" | "stats">(() => (isNewLook ? "home" : "decks"));
  const [options, setOptions] = useState(false);
  const fullscreen = useFullscreen();
  /** Nouveau look : fiche du deck d'abord, l'éditeur seulement après « Éditer la liste ». */
  const [editing, setEditing] = useState(false);
  /** Deck choisi avec « Jouer ce deck » : proposé au joueur 1 dans Nouvelle partie. */
  const [playDeckId, setPlayDeckId] = useState<string | null>(null);
  const [deckFilter, setDeckFilter] = useState("");
  const [game, setGame] = useState<{ state: GameState; net?: NetSession; replay?: { setups: PlayerSetup[]; format: Format }; room?: boolean } | null>(null);
  const loaded = useRef(false);
  // Partie interrompue : dernier instantané enregistré, proposé dans « Jouer ».
  const [saved, setSaved] = useState<SavedGame | null>(null);
  useEffect(() => void loadSavedGame().then(setSaved), []);
  const gameRef = useRef(game);
  gameRef.current = game;
  const pendingSave = useRef<{ timer: ReturnType<typeof setTimeout> | null; state: GameState | null }>({ timer: null, state: null });
  /** Enregistre la partie au plus toutes les 1,5 s ; l'efface quand elle est terminée. */
  const onProgress = (state: GameState) => {
    const p = pendingSave.current;
    if (state.winner !== null || state.step === "gameOver") {
      if (p.timer) clearTimeout(p.timer);
      p.timer = null;
      p.state = null;
      setSaved(null);
      void clearSavedGame();
      return;
    }
    p.state = state;
    if (p.timer) return;
    p.timer = setTimeout(() => {
      p.timer = null;
      const g = gameRef.current;
      if (!g?.replay || !p.state || g.net?.role === "guest") return;
      void saveSavedGame({ v: 1, savedAt: new Date().toISOString(), appVersion: APP_VERSION, net: !!g.net, format: g.replay.format, setups: g.replay.setups, state: p.state });
    }, 1500);
  };

  useEffect(() => {
    loadDecks().then((saved) => {
      // Les préconstruits viennent toujours du logiciel (jamais enregistrés) : les nouveaux decks arrivent à chaque version.
      const pre = starterDecks(db);
      const players: Deck[] = [];
      for (const d0 of saved ?? []) {
        const d = canonicalizeDeck(db, d0);
        if (!d.id.startsWith("starter-")) {
          players.push(d);
          continue;
        }
        // Ancienne version : un préconstruit enregistré. Identique à l'original → on l'abandonne ; modifié → il devient un deck de joueur.
        const orig = pre.find((p) => p.id === d.id);
        if (orig && sameContent(orig, canonicalizeDeck(db, d))) continue;
        if (d.name || d.cards.length) players.push({ ...d, id: newDeckId() });
      }
      const initial = [...pre, ...players];
      setDecks(initial);
      setSelectedId((saved?.length ? players[0] : pre[0])?.id ?? pre[0]?.id ?? null);
      setDeckTab(saved?.length && players.length ? "players" : "pre");
      loaded.current = true;
    });
  }, []);

  // Sauvegarde automatique à chaque modification.
  useEffect(() => {
    if (loaded.current && decks) saveDecks(decks.filter((d) => !isPre(d)));
  }, [decks]);

  // Échap : retour au menu d'accueil (nouveau look), sauf pendant une partie.
  useEffect(() => {
    if (!isNewLook) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || options || importing || (tab === "play" && game)) return;
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select")) return;
      setTab("home");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isNewLook, options, importing, tab, game]);
  // Passage au look classique : il n'a pas d'accueil.
  const shownTab = !isNewLook && tab === "home" ? "decks" : tab;

  const selectTab = (t: "pre" | "players") => {
    setDeckTab(t);
    setEditing(false);
    const first = decks?.find((d) => isPre(d) === (t === "pre"));
    setSelectedId(first?.id ?? null);
  };
  const selected = useMemo(() => decks?.find((d) => d.id === selectedId) ?? null, [decks, selectedId]);

  if (!decks) return <div className="loading">Chargement…</div>;

  const updateDeck = (deck: Deck) => {
    // Un préconstruit ne change pas : la première modification en crée une copie dans « Mes decks ».
    if (isPre(deck)) {
      const copy = { ...deck, id: newDeckId(), updatedAt: new Date().toISOString() };
      setDecks((all) => [...all!, copy]);
      setSelectedId(copy.id);
      setDeckTab("players");
      return;
    }
    setDecks((all) => all!.map((d) => (d.id === deck.id ? { ...deck, updatedAt: new Date().toISOString() } : d)));
  };

  const addDeck = (deck: Deck) => {
    setDecks((all) => [...all!, deck]);
    setSelectedId(deck.id);
    setDeckTab("players");
    setEditing(true);
  };

  const newDeck = () =>
    addDeck({ id: newDeckId(), name: "Nouveau deck", format: "duel", commanders: [], cards: [], updatedAt: new Date().toISOString() });

  const deleteDeck = (id: string) => {
    if (id.startsWith("starter-")) return;
    const rest = decks.filter((d) => d.id !== id);
    setDecks(rest);
    setSelectedId(rest[0]?.id ?? null);
  };

  const duplicateDeck = (deck: Deck) => addDeck({ ...deck, id: newDeckId(), name: `${deck.name} (copie)` });

  const fsButton = (
    <button className="topbar-fs" onClick={toggleFullscreen} title="Plein écran : cache la barre de titre et la barre des tâches (F11)">
      {fullscreen ? "⤡ Quitter le plein écran" : "⛶ Plein écran"}
    </button>
  );
  const optionsDialog = options && <OptionsDialog onClose={() => setOptions(false)} />;
  if (shownTab === "home")
    return (
      <div className="app">
        <HomeScreen decks={decks} onPlay={() => setTab("play")} onDecks={() => setTab("decks")} onStats={() => setTab("stats")} onOptions={() => setOptions(true)} />
        <div className="home-fs">{fsButton}</div>
        {optionsDialog}
      </div>
    );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" onClick={isNewLook ? () => setTab("home") : undefined} title={isNewLook ? "Menu d'accueil (Échap)" : undefined}>
          Magic Commander Maison
        </div>
        {isNewLook && (
          <button className="topbar-home" onClick={() => setTab("home")} title="Retour au menu d'accueil (Échap)">
            ← Accueil
          </button>
        )}
        <nav>
          <button className={`tab ${shownTab === "decks" ? "active" : ""}`} onClick={() => setTab("decks")}>
            Mes decks
          </button>
          <button className={`tab ${shownTab === "play" ? "active" : ""}`} onClick={() => setTab("play")}>
            Jouer
          </button>
          <button className={`tab ${shownTab === "stats" ? "active" : ""}`} onClick={() => setTab("stats")}>
            Statistiques
          </button>
        </nav>
        <span style={{ marginLeft: "auto" }}>{fsButton}</span>
        <button className="topbar-options" style={{ marginLeft: 8 }} onClick={() => setOptions(true)} title="Look, animations">
          ⚙ Options
        </button>
        {isNewLook && (
          <button className="topbar-quit" onClick={() => window.close()} title="Fermer le logiciel">
            Quitter
          </button>
        )}
      </header>
      {shownTab === "stats" && (
        <div className="main">
          <StatsScreen />
        </div>
      )}
      {shownTab === "play" && (
        <div className="main">
          {game?.room && game.net ? (
            <NetRoom
              net={game.net}
              decks={decks}
              setups={game.replay?.setups}
              format={game.replay?.format}
              onLaunch={(setups, format) => setGame({ net: game.net, state: createGame(db, setups, format), replay: { setups, format } })}
              onGame={(state) => setGame({ net: game.net, state, replay: game.replay })}
              onQuit={() => {
                game.net?.close();
                setGame(null);
              }}
            />
          ) : game ? (
            <GameBoard
              key={game.state.seed}
              initial={game.state}
              net={game.net}
              onProgress={game.net?.role === "guest" ? undefined : onProgress}
              decks={decks}
              deckNames={game.replay?.setups.map((s) => s.deck.name)}
              onFinished={
                game.net?.role === "guest" || !game.replay
                  ? undefined
                  : (state, startedAt) => {
                      const host = game.net?.role === "host" ? game.net : null;
                      const names = game.replay!.setups.map((s, i) => (host ? host.seatDecks()[i]?.name : undefined) ?? s.deck.name);
                      recordGame(buildRecord(state, names, startedAt));
                    }
              }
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
              onRoom={game.net ? () => setGame({ ...game, room: true }) : undefined}
              onQuit={() => {
                game.net?.close();
                setGame(null);
              }}
            />
          ) : (
            <GameSetup
              decks={decks}
              firstDeckId={playDeckId}
              saved={saved}
              onDiscardSaved={() => (setSaved(null), void clearSavedGame())}
              onResume={(save, net) => setGame({ state: save.state, net, replay: { setups: save.setups, format: save.format } })}
              onStart={(setups, format) => setGame({ state: createGame(db, setups, format), replay: { setups, format } })}
              onNetStart={(state, net, replay) => setGame({ state, net, replay })}
            />
          )}
        </div>
      )}
      <div className="main" style={shownTab === "play" ? { display: "none" } : undefined}>
        <aside className="sidebar">
          <div className="sidebar-actions">
            <button className="primary" onClick={newDeck}>
              + Nouveau deck
            </button>
            <button onClick={() => setImporting(true)}>Importer une liste</button>
          </div>
          {isNewLook && (
            <input className="deck-filter" type="search" placeholder="Rechercher un deck ou un commandant" value={deckFilter} onChange={(e) => setDeckFilter(e.target.value)} />
          )}
          <div className="deck-tabs" style={{ display: "flex", gap: 6, margin: "6px 0" }}>
            <button className={deckTab === "pre" ? "primary" : ""} style={{ flex: 1 }} onClick={() => selectTab("pre")}>
              Préconstruits ({decks.filter(isPre).length})
            </button>
            <button className={deckTab === "players" ? "primary" : ""} style={{ flex: 1 }} onClick={() => selectTab("players")}>
              Mes decks ({decks.filter((d) => !isPre(d)).length})
            </button>
          </div>
          <ul className="deck-list">
            {decks.filter((d) => isPre(d) === (deckTab === "pre")).filter((d) => !isNewLook || !deckFilter.trim() || [d.name, ...d.commanders].some((n) => n.toLowerCase().includes(deckFilter.trim().toLowerCase()))).map((d) => {
              const cmd = d.commanders[0] ? lookupCard(db, d.commanders[0]) : undefined;
              return (
                <li key={d.id} className={d.id === selectedId ? "active" : ""} onClick={() => (setSelectedId(d.id), setEditing(false))}>
                  {isNewLook ? (
                    cmd?.imageSmall ? <img className="deck-thumb" src={cmd.imageSmall} alt="" /> : <div className="noart deck-thumb" />
                  ) : cmd?.imageSmall ? (
                    <img src={cmd.imageSmall.replace("/small/", "/art_crop/")} alt="" />
                  ) : (
                    <div className="noart" />
                  )}
                  <div>
                    <div className="deck-name">{d.name}</div>
                    {isNewLook ? (
                      <div className="deck-meta">
                        <ColorPips colors={[...commanderIdentity(db, d.commanders)]} /> {deckSize(d)} cartes · {d.format === "duel" ? "Duel" : "Multijoueur"}
                      </div>
                    ) : (
                      <div className="deck-meta">{d.format === "duel" ? "Duel" : "Multijoueur"}</div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>
        <section className="content">
          {selected && isPre(selected) && (
            <div className="deck-meta" style={{ padding: "6px 12px" }}>
              Deck préconstruit : il est mis à jour avec le logiciel. Toute modification crée une copie dans « Mes decks ».
            </div>
          )}
          {selected && isNewLook && !editing ? (
            <DeckOverview
              key={selected.id}
              deck={selected}
              onEdit={() => setEditing(true)}
              onPlay={() => {
                setPlayDeckId(selected.id);
                setTab("play");
              }}
            />
          ) : selected ? (
            <div className="editor-wrap">
              {isNewLook && (
                <div className="editor-back">
                  <button onClick={() => setEditing(false)}>← Fiche du deck</button>
                </div>
              )}
              <DeckEditor
              key={selected.id}
              deck={selected}
              onChange={updateDeck}
              onDelete={() => deleteDeck(selected.id)}
              onDuplicate={() => duplicateDeck(selected)}
              />
            </div>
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
      {optionsDialog}
    </div>
  );
}
