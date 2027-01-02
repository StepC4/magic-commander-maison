// Nouveau look : fenêtre de la pile posée sur la table. Le haut de la pile en grand, une flèche vers sa cible,
// les sorts/capacités en dessous, puis qui a passé et qui a la priorité.
// Pour les grosses piles de déclenchements : on n'affiche que les premiers éléments (rendu léger).
import { stackTarget } from "../../../engine/targets.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { db } from "../../db.ts";
import { lookupCard, type Card } from "../../../shared/cards.ts";
import { cardData } from "../../../engine/characteristics.ts";
import { describeTarget } from "../../../engine/ops.ts";
import type { GameState, StackItem, Target } from "../../../engine/types.ts";
import type { Board } from "./useBoard.tsx";

const SHOWN = 5;

function itemCard(state: GameState, s: StackItem): Card | null {
  const inst = (s.iid && state.cards[s.iid]) || (s.source && state.cards[s.source]) || null;
  return (inst ? cardData(db, inst) : null) ?? lookupCard(db, s.name) ?? null;
}

/** Joueurs vivants dans l'ordre du tour, en partant de `from`. */
function seatsFrom(state: GameState, from: number): number[] {
  const n = state.players.length;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const p = (from + k) % n;
    if (!state.players[p].lost) out.push(p);
  }
  return out;
}

/** Élément de la table qui représente une cible (carte ou panneau de joueur). */
function targetElement(t: Target): Element | null {
  if (t.kind === "ability") return null;
  return t.kind === "card" ? document.querySelector(`[data-iid="${CSS.escape(t.iid)}"]`) : document.querySelector(`[data-pid="${t.player}"]`);
}

export function StackWindow({ b }: { b: Board }) {
  const { state, viewer, isAi, dispatch, setPreview, setHoverStack, stackTargetable, chooseTarget, pending } = b;
  const stack = state.stack;
  const [open, setOpen] = useState(true);
  const boxRef = useRef<HTMLElement>(null);
  const [arrow, setArrow] = useState<string | null>(null);
  // Une nouvelle pile (vide → non vide) rouvre la fenêtre.
  const wasEmpty = useRef(stack.length === 0);
  useEffect(() => {
    if (stack.length && wasEmpty.current) setOpen(true);
    wasEmpty.current = stack.length === 0;
  }, [stack.length]);

  const top = stack[stack.length - 1];
  const topTarget = top?.targets[0];
  // Flèche du haut de la pile vers sa première cible (si elle est visible à l'écran).
  useLayoutEffect(() => {
    if (!open || !topTarget || !boxRef.current) return setArrow(null);
    const el = targetElement(topTarget);
    if (!el) return setArrow(null);
    const a = boxRef.current.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    const tx = t.left + t.width / 2;
    const ty = t.top + t.height / 2;
    // Départ : le bord de la fenêtre le plus proche de la cible.
    const sx = tx < a.left ? a.left : tx > a.right ? a.right : a.left + a.width / 2;
    const sy = tx >= a.left && tx <= a.right ? (ty < a.top ? a.top : a.bottom) : a.top + 60;
    const mx = (sx + tx) / 2;
    setArrow(`M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`);
  }, [open, top?.id, topTarget, state]);

  if (!top) return null;
  if (!open)
    return (
      <button className="stack-pill" onClick={() => setOpen(true)}>
        Pile · {stack.length} · ouvrir
      </button>
    );

  const card = itemCard(state, top);
  const rest = [...stack].reverse().slice(1, SHOWN);
  const more = stack.length - 1 - rest.length;
  // Priorité : les `passes` joueurs avant celui qui a la priorité ont passé.
  const order = seatsFrom(state, state.activePlayer);
  const passedSet = new Set(seatsFrom(state, state.priority).reverse().slice(0, state.passes));
  const canPass = !pending && state.priority === viewer && !isAi(viewer) && state.winner === null;
  const enter = (s: StackItem) => () => {
    setPreview(itemCard(state, s));
    setHoverStack(s.id);
  };
  const targetsText = (s: StackItem) => s.targets.map((t) => describeTarget(state, t)).join(", ");
  const click = (s: StackItem) => () => stackTargetable(s) && chooseTarget(stackTarget(s));

  return (
    <>
      {arrow && (
        <svg className="stack-arrow" aria-hidden="true">
          <defs>
            <marker id="stack-arrow-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill="#FF8A66" />
            </marker>
          </defs>
          <path d={arrow} fill="none" stroke="#FF8A66" strokeWidth="2.5" strokeDasharray="6 4" markerEnd="url(#stack-arrow-head)" />
        </svg>
      )}
      <section className="stack-window" ref={boxRef} aria-label="Pile">
        <div className="sw-head">
          <div className="sw-title">Pile · {stack.length}</div>
          <button onClick={() => setOpen(false)} title="Réduire la fenêtre pour voir la table">
            Réduire
          </button>
        </div>
        <div key={top.id} className={`sw-top ${stackTargetable(top) ? "hl-target" : ""}`} onMouseEnter={enter(top)} onMouseLeave={() => setHoverStack(null)} onClick={click(top)}>
          {card?.image ? <img src={card.image} alt={top.name} draggable={false} /> : <div className="sw-noimg">{top.name}</div>}
          <div className="sw-top-info">
            <div className="sw-eyebrow">SE RÉSOUT EN PREMIER</div>
            <div className="sw-label">{top.label}</div>
            <div className="sw-who">
              <span className={`seat-dot s${top.controller}`} />
              {state.players[top.controller].name}
            </div>
            {top.targets.length > 0 && <div className="sw-target">Cible : {targetsText(top)}</div>}
          </div>
        </div>
        {rest.map((s) => {
          const c = itemCard(state, s);
          return (
            <div key={s.id} className={`sw-row ${stackTargetable(s) ? "hl-target" : ""}`} onMouseEnter={enter(s)} onMouseLeave={() => setHoverStack(null)} onClick={click(s)}>
              {c?.imageSmall || c?.image ? <img src={c.imageSmall ?? c.image} alt="" draggable={false} /> : <div className="sw-noimg small" />}
              <div className="sw-row-info">
                <div className="sw-row-label">{s.label}</div>
                <div className="sw-who small">
                  <span className={`seat-dot s${s.controller}`} />
                  {state.players[s.controller].name}
                </div>
                {s.targets.length > 0 && <div className="sw-target small">Cible : {targetsText(s)}</div>}
              </div>
            </div>
          );
        })}
        {more > 0 && <div className="sw-more">… et {more} de plus en dessous</div>}
        <div className="sw-prio" aria-label="Priorité">
          {order.map((p) => {
            const has = p === state.priority;
            return (
              <div key={p} className={`sw-seat ${has ? "has" : ""}`} title={state.players[p].name}>
                <b>{state.players[p].name.length > 9 ? state.players[p].name.slice(0, 8) + "…" : state.players[p].name}</b>
                <span>{has ? "● priorité" : passedSet.has(p) ? "✓ a passé" : "· en attente"}</span>
              </div>
            );
          })}
        </div>
        <div className="sw-live">
          <span className="sw-dot" />
          {state.players[state.priority].name} a la priorité
        </div>
        {canPass && (
          <div className="sw-actions">
            <button onClick={() => setOpen(false)} title="Réduit la fenêtre : joue ta réponse sur la table">
              Répondre
            </button>
            <button className="primary" onClick={() => dispatch({ type: "pass", player: viewer })}>
              Laisser résoudre
            </button>
          </div>
        )}
      </section>
    </>
  );
}
