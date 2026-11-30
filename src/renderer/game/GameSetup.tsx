import { useState } from "react";
import { db } from "../db.ts";
import { validateDeck, FORMAT_LABELS, type Deck, type Format } from "../../shared/deckValidation.ts";
import type { PlayerSetup } from "../../engine/types.ts";

interface Props {
  decks: Deck[];
  onStart(setups: PlayerSetup[], format: Format): void;
}

const DEFAULT_NAMES = ["Joueur 1", "Joueur 2", "Joueur 3", "Joueur 4"];

export function GameSetup({ decks, onStart }: Props) {
  const playable = decks.filter((d) => d.commanders.length > 0);
  const [count, setCount] = useState(2);
  const [names, setNames] = useState(DEFAULT_NAMES);
  const [deckIds, setDeckIds] = useState(() => [0, 1, 2, 3].map((i) => playable[i % Math.max(1, playable.length)]?.id ?? ""));
  const [format, setFormat] = useState<Format>("duel");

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
      })),
      format,
    );
  };

  return (
    <div className="setup">
      <h2>Nouvelle partie</h2>
      <p className="hint">
        Pour l'instant, tout le monde joue sur le même ordinateur, chacun son tour. Un rideau cache la main du joueur précédent quand on change de
        joueur. Le jeu en réseau arrive à l'étape 3.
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
      <button className="primary big" disabled={!ready} onClick={start}>
        Lancer la partie
      </button>
    </div>
  );
}
