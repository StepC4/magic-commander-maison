import { useState } from "react";
import { AI_NAMES, isAiName, pickAiName } from "../../shared/aiNames.ts";
import { db } from "../db.ts";
import { validateDeck, FORMAT_LABELS, type Deck, type Format } from "../../shared/deckValidation.ts";
import type { GameState, PlayerSetup } from "../../engine/types.ts";
import type { NetSession } from "../net/session.ts";
import type { SavedGame } from "../../shared/savedGame.ts";
import { ResumeGame } from "./ResumeGame.tsx";
import { NetHost, NetJoin } from "./NetLobby.tsx";
import { DeckOptions, DeckPicker, SetupCommander, randomDeckId } from "./DeckChoice.tsx";
import { useLook } from "../look.ts";

interface Props {
  decks: Deck[];
  /** Deck choisi avec « Jouer ce deck » (nouveau look) : donné au joueur 1. */
  firstDeckId?: string | null;
  onStart(setups: PlayerSetup[], format: Format): void;
  /** Partie interrompue à reprendre (proposée en haut de l'écran). */
  saved?: SavedGame | null;
  onDiscardSaved?(): void;
  onResume?(save: SavedGame, net?: NetSession): void;
  onNetStart(state: GameState, session: NetSession, replay?: { setups: PlayerSetup[]; format: Format }): void;
}

type SetupMode = "local" | "host" | "join";

const DEFAULT_NAMES = ["Joueur 1", "Joueur 2", "Joueur 3", "Joueur 4"];

export { randomDeckId };

export function GameSetup({ decks, firstDeckId, saved, onDiscardSaved, onResume, onStart, onNetStart }: Props) {
  const playable = decks.filter((d) => d.commanders.length > 0);
  const nouveau = useLook().look === "nouveau";
  const [picking, setPicking] = useState<number | null>(null);
  const [setupMode, setSetupMode] = useState<SetupMode>("local");
  const [count, setCount] = useState(2);
  const [names, setNames] = useState(DEFAULT_NAMES);
  const [deckIds, setDeckIds] = useState(() =>
    [0, 1, 2, 3].map((i) => (i === 0 && firstDeckId && playable.some((d) => d.id === firstDeckId) ? firstDeckId : (playable[i % Math.max(1, playable.length)]?.id ?? ""))),
  );
  const [format, setFormat] = useState<Format>("duel");
  /** Troll à deux têtes (4 joueurs) : équipe de chaque siège. */
  const [twoHeaded, setTwoHeaded] = useState(false);
  const [teams, setTeams] = useState([0, 0, 1, 1]);
  /** Joueurs tenus par l'ordinateur. */
  const [ai, setAi] = useState([false, false, false, false]);
  const toggleAi = (i: number) => {
    const on = !ai[i];
    setAi((a) => a.map((x, j) => (j === i ? on : x)));
    // Nom par défaut adapté (nom d'ordinateur libre / « Joueur 2 ») si le joueur ne l'a pas changé.
    setNames((n) => n.map((x, j) => (j === i && (x === DEFAULT_NAMES[i] || isAiName(x)) ? (on ? pickAiName(n.filter((_, k) => k !== i)) : DEFAULT_NAMES[i]) : x)));
  };

  const changeCount = (n: number) => {
    setCount(n);
    setFormat(n === 2 ? "duel" : "multi");
  };

  const chosen = deckIds.slice(0, count).map((id) => playable.find((d) => d.id === id));
  const problems = chosen.map((d) => (d ? validateDeck(db, d).filter((p) => p.level === "error") : []));
  const thg = twoHeaded && count === 4;
  const teamsOk = !thg || [0, 1].every((t) => teams.filter((x) => x === t).length === 2);
  const ready = chosen.every(Boolean) && teamsOk;

  const start = () => {
    onStart(
      chosen.map((d, i) => ({
        name: names[i].trim() || DEFAULT_NAMES[i],
        deck: { name: d!.name, commanders: d!.commanders, cards: d!.cards },
        ai: ai[i],
        ...(thg ? { team: teams[i] } : {}),
      })),
      format,
    );
  };

  return (
    <div className="setup">
      {saved && onResume && onDiscardSaved && <ResumeGame saved={saved} onResume={onResume} onDiscard={onDiscardSaved} />}
      <h2>Nouvelle partie</h2>
      <div className="setup-modes">
        {(
          [
            ["local", "Sur cet ordinateur", "Seul contre l'ordinateur, ou à plusieurs sur le même écran"],
            ["host", "Héberger une partie en réseau", "Tes amis se connectent chez toi"],
            ["join", "Rejoindre une partie", "Tu te connectes chez un ami"],
          ] as const
        ).map(([m, label, sub]) => (
          <button key={m} className={setupMode === m ? "primary" : ""} onClick={() => setSetupMode(m)}>
            {label}
            <small className="mode-sub">{sub}</small>
          </button>
        ))}
      </div>
      {setupMode === "host" && (
        <>
          <p className="hint">
            Ton ordinateur accueille la partie : tes amis s'y connectent avec ton adresse, chacun depuis chez lui avec son propre deck.
          </p>
          <NetHost decks={playable} onStart={onNetStart} />
        </>
      )}
      {setupMode === "join" && (
        <>
          <p className="hint">Demande à l'ami qui héberge l'adresse affichée sur son écran, puis connecte-toi.</p>
          <NetJoin decks={playable} onStart={onNetStart} />
        </>
      )}
      {setupMode === "local" && (
        <>
          <p className="hint">
            Tout le monde joue sur le même ordinateur, chacun son tour. Un rideau cache la main du joueur précédent quand on change de joueur.
            Coche « Ordinateur » pour qu'une IA joue ce siège : tu peux jouer seul, hors ligne, contre une à trois IA.
          </p>
          <div className="row">
            <span>Nombre de joueurs :</span>
            {[2, 3, 4].map((n) => (
              <button key={n} className={count === n ? "primary" : ""} onClick={() => changeCount(n)}>
                {n}
              </button>
            ))}
          </div>
          <details className="setup-advanced" key={String(nouveau)} open={!nouveau}>
            <summary>Réglages avancés <small>({FORMAT_LABELS[format]}{thg ? ", Troll à deux têtes" : ""})</small></summary>
            <div className="row">
              <span>Format :</span>
              <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            </div>
          {count === 4 && (
            <div className="row">
              <label title="Deux équipes de deux : 60 points de vie partagés par équipe, les coéquipiers jouent leur tour ensemble.">
                <input type="checkbox" checked={twoHeaded} onChange={(e) => (setTwoHeaded(e.target.checked), e.target.checked && setFormat("multi"))} /> 🤝 Troll à deux
                têtes (2 contre 2)
              </label>
            </div>
          )}
          </details>
          {thg && <p className="hint">Choisis l'équipe de chaque joueur : deux joueurs par équipe. Chaque équipe a 60 points de vie partagés.</p>}
          <div className="setup-players">
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className="setup-player">
                {/* Nouveau look seulement (caché en classique) : le commandant du deck choisi. */}
                <SetupCommander deck={playable.find((d) => d.id === deckIds[i])} onClick={nouveau ? () => setPicking(i) : undefined} />
                <input value={names[i]} onChange={(e) => setNames((n) => n.map((x, j) => (j === i ? e.target.value : x)))} />
                {thg && (
                  <select value={teams[i]} onChange={(e) => setTeams((t) => t.map((x, j) => (j === i ? Number(e.target.value) : x)))} title="Équipe">
                    <option value={0}>Équipe A</option>
                    <option value={1}>Équipe B</option>
                  </select>
                )}
                {ai[i] && (
                  <select
                    value=""
                    title="Choisir un nom d'ordinateur"
                    onChange={(e) => e.target.value && setNames((n) => n.map((x, j) => (j === i ? e.target.value : x)))}
                  >
                    <option value="">Choisir un nom…</option>
                    {AI_NAMES.filter((a) => !names.some((x, j) => j !== i && j < count && x.trim().toLowerCase() === a.toLowerCase())).map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                )}
                <label className="setup-ai" title="Ce joueur est joué par l'ordinateur">
                  <input type="checkbox" checked={ai[i]} onChange={() => toggleAi(i)} /> 🤖 Ordinateur
                </label>
                <select value={deckIds[i]} onChange={(e) => setDeckIds((d) => d.map((x, j) => (j === i ? e.target.value : x)))}>
                  <DeckOptions decks={playable} />
                </select>
                <button type="button" title="Deck au hasard" onClick={() => setDeckIds((d) => d.map((x, j) => (j === i ? randomDeckId(playable) : x)))}>
                  🎲
                </button>
                {problems[i].length > 0 && <div className="warn">Attention : ce deck a {problems[i].length} problème(s) de construction.</div>}
              </div>
            ))}
          </div>
          {!teamsOk && <div className="warn">Il faut deux joueurs dans chaque équipe.</div>}
          {ai.slice(0, count).every(Boolean) && <div className="warn">Tous les joueurs sont des IA : tu regarderas la partie sans jouer.</div>}
          <button type="button" onClick={() => setDeckIds((d) => d.map((x, j) => (j < count ? randomDeckId(playable) : x)))}>
            🎲 Tous les decks au hasard
          </button>
          <div className="setup-launch">
            <button className="primary big" disabled={!ready} onClick={start}>
              Lancer la partie
            </button>
            <span className="setup-summary">
              {count} joueurs · {ai.slice(0, count).filter(Boolean).length} ordinateur{ai.slice(0, count).filter(Boolean).length > 1 ? "s" : ""}
              {problems.slice(0, count).some((p) => p.length) ? " · ⚠ un deck a un problème de construction" : ""}
            </span>
          </div>
          {picking !== null && (
            <DeckPicker decks={playable} current={deckIds[picking]} onClose={() => setPicking(null)} onPick={(id) => setDeckIds((d) => d.map((x, j) => (j === picking ? id : x)))} />
          )}
        </>
      )}
    </div>
  );
}
