// Nouveau look : « Ce qu'a fait l'ordinateur ». À la fin du tour d'une IA, ses actions de ce tour
// (extraites du journal) s'affichent dans un encart sur la table, jusqu'à ce qu'on le ferme.
import { useEffect, useRef, useState } from "react";
import type { GameState } from "../../../engine/types.ts";

interface Section {
  turn: number;
  player: number;
  lines: string[];
}

const MAX_SECTIONS = 3;
const MAX_LINES = 14;
/** Lignes sans intérêt pour comprendre le tour (le sort a déjà été annoncé quand il a été lancé). */
const BORING = /se résout\.?$|^—/;

/** Lignes du journal du tour `turn` (entre son en-tête « — Tour N : … — » et le suivant). */
function turnLines(state: GameState, turn: number): string[] {
  const log = state.log;
  let start = -1;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].text.startsWith(`— Tour ${turn} `)) {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < log.length && !log[i].text.startsWith("— Tour "); i++) if (!BORING.test(log[i].text)) out.push(log[i].text);
  return out;
}

export function AiRecap({ state, isAi, watcher }: { state: GameState; isAi(p: number): boolean; watcher: boolean }) {
  const [sections, setSections] = useState<Section[]>([]);
  const [open, setOpen] = useState(true);
  const last = useRef({ turn: state.turn, player: state.activePlayer });
  useEffect(() => {
    const prev = last.current;
    if (state.turn === prev.turn) return;
    last.current = { turn: state.turn, player: state.activePlayer };
    if (state.turn < prev.turn) return setSections([]); // retour en arrière
    if (!isAi(prev.player)) {
      // Le tour d'un humain : on repart de zéro pour la prochaine série de tours d'IA.
      setSections([]);
      return;
    }
    const lines = turnLines(state, prev.turn);
    if (!lines.length) return;
    setSections((s) => [...s, { turn: prev.turn, player: prev.player, lines }].slice(-MAX_SECTIONS));
    setOpen(true);
  }, [state.turn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Partie entre IA seulement : le journal suffit.
  if (!watcher || !sections.length) return null;
  if (!open)
    return (
      <button className="ai-recap-pill" onClick={() => setOpen(true)} title="Ce qu'a fait l'ordinateur pendant son tour">
        📜 Tour de l'IA
      </button>
    );
  return (
    <section className="ai-recap" aria-label="Ce qu'a fait l'ordinateur">
      <div className="ai-recap-head">
        <b>Pendant ce temps…</b>
        <button onClick={() => setOpen(false)} title="Réduire">
          Réduire
        </button>
        <button onClick={() => setSections([])} title="Fermer">
          ✕
        </button>
      </div>
      {sections.map((s) => (
        <div key={s.turn} className="ai-recap-turn">
          <div className="ai-recap-title">
            <span className={`seat-dot s${s.player}`} /> Tour {s.turn} · {state.players[s.player]?.name}
          </div>
          <ul>
            {s.lines.slice(0, MAX_LINES).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
            {s.lines.length > MAX_LINES && <li className="muted">… et {s.lines.length - MAX_LINES} autres lignes (voir le journal)</li>}
          </ul>
        </div>
      ))}
    </section>
  );
}
