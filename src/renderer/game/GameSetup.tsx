import { useState } from "react";
import { AI_NAMES, isAiName, pickAiName } from "../../shared/aiNames.ts";
import { db } from "../db.ts";
import { validateDeck, FORMAT_LABELS, type Deck, type Format } from "../../shared/deckValidation.ts";
import type { GameState, PlayerSetup } from "../../engine/types.ts";
import type { NetSession } from "../net/session.ts";
import { NetHost, NetJoin } from "./NetLobby.tsx";

interface Props {
  decks: Deck[];
  onStart(setups: PlayerSetup[], format: Format): void;
  onNetStart(state: GameState, session: NetSession): void;
}

type SetupMode = "local" | "host" | "join";

const DEFAULT_NAMES = ["Joueur 1", "Joueur 2", "Joueur 3", "Joueur 4"];

export function GameSetup({ decks, onStart, onNetStart }: Props) {
  const playable = decks.filter((d) => d.commanders.length > 0);
  const [setupMode, setSetupMode] = useState<SetupMode>("local");
  const [count, setCount] = useState(2);
  const [names, setNames] = useState(DEFAULT_NAMES);
  const [deckIds, setDeckIds] = useState(() => [0, 1, 2, 3].map((i) => playable[i % Math.max(1, playable.length)]?.id ?? ""));
  const [format, setFormat] = useState<Format>("duel");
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
  const ready = chosen.every(Boolean);

  const start = () => {
    onStart(
      chosen.map((d, i) => ({
        name: names[i].trim() || DEFAULT_NAMES[i],
        deck: { name: d!.name, commanders: d!.commanders, cards: d!.cards },
        ai: ai[i],
      })),
      format,
    );
  };

  return (
    <div className="setup">
      <h2>Nouvelle partie</h2>
      <div className="setup-modes">
        {(
          [
            ["local", "Sur cet ordinateur"],
            ["host", "Héberger une partie en réseau"],
            ["join", "Rejoindre une partie"],
          ] as const
        ).map(([m, label]) => (
          <button key={m} className={setupMode === m ? "primary" : ""} onClick={() => setSetupMode(m)}>
            {label}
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
            <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="setup-players">
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className="setup-player">
                <input value={names[i]} onChange={(e) => setNames((n) => n.map((x, j) => (j === i ? e.target.value : x)))} />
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
                  {playable.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                {problems[i].length > 0 && <div className="warn">Attention : ce deck a {problems[i].length} problème(s) de construction.</div>}
              </div>
            ))}
          </div>
          {ai.slice(0, count).every(Boolean) && <div className="warn">Tous les joueurs sont des IA : tu regarderas la partie sans jouer.</div>}
          <button className="primary big" disabled={!ready} onClick={start}>
            Lancer la partie
          </button>
        </>
      )}
    </div>
  );
}
