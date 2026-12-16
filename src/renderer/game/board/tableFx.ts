// Nouveau look : petites animations de la table, calculées en comparant l'état d'avant et l'état d'après.
// Tout se passe dans une couche à part (position fixe, sans clic) et par classes CSS posées puis retirées :
// pas de nouveau rendu React, rien n'attend l'animation. Le moteur et l'IA ne sont jamais ralentis.
// Coupées par Options → Animations, et absentes du look classique.
import { useLayoutEffect, useRef } from "react";
import type { GameState } from "../../../engine/types.ts";
import { animationsOn } from "../../look.ts";

/** Au-delà, on n'anime plus (grosse vague de jetons, plateau balayé) : ça resterait illisible. */
const MAX_FX = 16;

function layer(): HTMLElement {
  let el = document.getElementById("fx-layer");
  if (!el) {
    el = document.createElement("div");
    el.id = "fx-layer";
    document.body.appendChild(el);
  }
  return el;
}

function flash(el: Element | null, cls: string, ms: number) {
  if (!el) return;
  el.classList.remove(cls);
  // Relance l'animation si elle tournait déjà.
  void (el as HTMLElement).offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

/** Chiffre qui monte au-dessus d'un élément (−3 rouge, +5 vert). */
function floatNumber(el: Element | null, text: string, kind: "loss" | "gain") {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (!r.width) return;
  const n = document.createElement("div");
  n.className = `fx-num ${kind}`;
  n.textContent = text;
  n.style.left = `${r.left + r.width / 2}px`;
  n.style.top = `${r.top + Math.min(r.height / 2, 40)}px`;
  layer().appendChild(n);
  setTimeout(() => n.remove(), 950);
}

/** Fantôme d'une carte qui quitte le champ de bataille (meurt, est exilée…) : grise, floue, tombe. */
function ghost(rect: DOMRect, src: string | null) {
  if (!src || !rect.width) return;
  const g = document.createElement("img");
  g.className = "fx-ghost";
  g.src = src;
  Object.assign(g.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  layer().appendChild(g);
  setTimeout(() => g.remove(), 750);
}

const cardEl = (iid: string) => document.querySelector(`.board [data-iid="${CSS.escape(iid)}"]`);

/**
 * Animations de la table : carte qui arrive (sort lancé, jeton créé), blessures (secousse + chiffre),
 * points de vie gagnés ou perdus, carte qui quitte le champ de bataille.
 */
export function useTableFx(state: GameState, enabled: boolean) {
  const prev = useRef<GameState | null>(null);
  // Positions des cartes qui vont disparaître : à lire AVANT que React ne mette la table à jour.
  const leaving = useRef<{ rect: DOMRect; src: string | null }[]>([]);
  const before = prev.current;
  if (enabled && before && before !== state && animationsOn()) {
    const now = new Set(state.battlefield);
    const gone = before.battlefield.filter((iid) => !now.has(iid));
    leaving.current = gone.length > MAX_FX ? [] : gone.flatMap((iid) => {
      const el = cardEl(iid);
      if (!el) return [];
      return [{ rect: el.getBoundingClientRect(), src: el.querySelector("img")?.getAttribute("src") ?? null }];
    });
  }

  useLayoutEffect(() => {
    const old = prev.current;
    prev.current = state;
    if (!enabled || !old || old === state || !animationsOn()) return;
    // Partie rechargée (Revenir en arrière) : rien à animer.
    if (state.log.length < old.log.length) return;

    for (const g of leaving.current) ghost(g.rect, g.src);
    leaving.current = [];

    const was = new Set(old.battlefield);
    const entered = state.battlefield.filter((iid) => !was.has(iid));
    if (entered.length <= MAX_FX) for (const iid of entered) flash(cardEl(iid), "fx-enter", 700);

    let hits = 0;
    for (const iid of state.battlefield) {
      const a = old.cards[iid];
      const b = state.cards[iid];
      if (!a || !b || b.damage <= a.damage || hits++ > MAX_FX) continue;
      const el = cardEl(iid);
      flash(el, "fx-hit", 450);
      floatNumber(el, `−${b.damage - a.damage}`, "loss");
    }

    state.players.forEach((p, i) => {
      const d = p.life - (old.players[i]?.life ?? p.life);
      if (!d) return;
      const panel = document.querySelector(`.board [data-pid="${i}"]`);
      flash(panel?.querySelector(".life") ?? null, d > 0 ? "fx-life-gain" : "fx-life-loss", 600);
      floatNumber(panel?.querySelector(".life") ?? null, d > 0 ? `+${d}` : `−${-d}`, d > 0 ? "gain" : "loss");
    });
  }, [state, enabled]);
}
