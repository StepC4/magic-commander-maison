// Table de jeu : fenêtres de recherche, de carte révélée, de cimetière, de choix de cartes et de zone.
import { slotsFeasible } from "../../../engine/effects.ts";
import { useState, type ReactNode } from "react";
import { db } from "../../db.ts";
import { cardData } from "../../../engine/characteristics.ts";
import { availableModal, modalCastKey, scriptFor } from "../../../engine/cardScripts.ts";
import { possibleTargets } from "../../../engine/targets.ts";
import { altModes, autoAssignDamage, lethalFor, assignmentError } from "../../../engine/game.ts";
import type { GameState } from "../../../engine/types.ts";
import { CardView } from "../CardView.tsx";
import type { Board } from "./useBoard.tsx";

/**
 * Fenêtre de choix qu'on peut réduire pour regarder la table (cartes, PV, pile) avant de répondre.
 * Réduite, il reste un bandeau en bas de l'écran pour la rouvrir. `id` change à chaque nouveau choix : la fenêtre se rouvre.
 */
function ChoiceModal({ id, title, className, children }: { id: string; title: string; className: string; children: ReactNode }) {
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  if (hiddenFor === id) {
    return (
      <button className="modal-restore primary" onClick={() => setHiddenFor(null)}>
        ⤴ Choix en attente : {title}
      </button>
    );
  }
  return (
    <div className="modal-backdrop">
      <div className={`modal ${className}`}>
        <button className="modal-peek" title="Réduire pour regarder la table" onClick={() => setHiddenFor(id)}>
          👁 Voir la table
        </button>
        {children}
      </div>
    </div>
  );
}

/** Rendu « searchModal » de la table de jeu. */
export function makeSearchModal(b: Board) {
  const { state, setPreview, curtainFor, viewer, selection, dispatch, pending, toggleSelect } = b;
  const searchModal = () => {
    if (pending?.kind !== "search" || pending.player !== viewer || (curtainFor !== null || b.spectator)) return null;
    return (
      <ChoiceModal id={`search:${pending.prompt}:${pending.options.join()}`} title={pending.prompt} className="wide">
        <h2>{pending.prompt}</h2>
        <p className="hint">
          Clique sur {pending.max > 1 ? `jusqu'à ${pending.max} cartes` : "une carte"} ({selection.length}/{pending.max}).
        </p>
        <div className="zone-grid">
          {pending.options.map((iid) => (
            <CardView
              key={iid}
              state={state}
              inst={state.cards[iid]}
              highlight={selection.includes(iid) ? "selected" : null}
              onClick={() => toggleSelect(iid, pending.max)}
              onHover={() => setPreview(cardData(db, state.cards[iid]))}
            />
          ))}
        </div>
        <div className="row">
          <button className="primary" disabled={selection.length < pending.min || !slotsFeasible(pending.slots, selection)} onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}>
            {selection.length ? "Prendre" : "Ne rien prendre"}
          </button>
        </div>
      </ChoiceModal>
    );
  };
  return searchModal;
}

/** Rendu « shownCardModal » de la table de jeu. */
export function makeShownCardModal(b: Board) {
  const { state, setPreview, curtainFor, viewer, dispatch, pending } = b;
  /** Choix oui/non sur une carte qu'on ne voit pas sur la table (cascade, regard…) : on la montre en grand. */
  const shownCardModal = () => {
    if (pending?.kind !== "yesNo" || (curtainFor !== null || b.spectator)) return null;
    const iid = pending.data.iid as string | undefined;
    const inst = iid ? state.cards[iid] : undefined;
    if (!inst || inst.zone === "battlefield") return null;
    const card = cardData(db, inst);
    const rest = ((pending.data.rest as string[] | undefined) ?? []).filter((i) => state.cards[i]);
    return (
      <ChoiceModal id={`shown:${pending.prompt}:${iid}`} title={pending.prompt} className="shown-card">
        <h2>{pending.prompt}</h2>
        <div className="shown-row">
          {card.image ? <img className="big-card" src={card.image} alt={card.name} /> : <div className="card-back big-card">{card.name}</div>}
          {rest.length > 0 && (
            <div className="shown-rest">
              <p className="hint">Autres cartes exilées (elles iront sous la bibliothèque) :</p>
              <div className="zone-grid">
                {rest.map((r) => (
                  <CardView key={r} state={state} inst={state.cards[r]} onHover={() => setPreview(cardData(db, state.cards[r]))} />
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="row">
          <button className="primary" onClick={() => dispatch({ type: "choose", player: viewer, yes: true })}>
            Oui
          </button>
          <button onClick={() => dispatch({ type: "choose", player: viewer, yes: false })}>Non</button>
        </div>
      </ChoiceModal>
    );
  };
  return shownCardModal;
}

/** Rendu « graveTargetModal » de la table de jeu. */
export function makeGraveTargetModal(b: Board) {
  const { state, mode, setMode, setPreview, curtainFor, viewer, chooseTarget } = b;
  /** Cible dans un cimetière : on montre les cartes possibles. */
  const graveTargetModal = () => {
    if (mode.kind !== "target" || (curtainFor !== null || b.spectator)) return null;
    const spec = mode.specs[mode.chosen.length];
    if (spec?.kind !== "graveyardCard" && spec?.kind !== "yourGraveyardCard" && spec?.kind !== "yourGraveyardOrExileCard") return null;
    const options = possibleTargets(state, db, spec, viewer, mode.iid || undefined).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
    return (
      <ChoiceModal id={`grave:${mode.iid}:${mode.chosen.length}:${spec.label}`} title={spec.label} className="wide">
        <h2>{spec.label}</h2>
        <div className="zone-grid">
          {options.map((iid) => (
            <CardView key={iid} state={state} inst={state.cards[iid]} highlight="target" onClick={() => chooseTarget({ kind: "card", iid })} onHover={() => setPreview(cardData(db, state.cards[iid]))} />
          ))}
        </div>
        {!options.length && <p className="hint">Aucune carte possible.</p>}
        {mode.purpose.what !== "trigger" && <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>}
      </ChoiceModal>
    );
  };
  return graveTargetModal;
}

/** Rendu « chooseCardsModal » de la table de jeu. */
export function makeChooseCardsModal(b: Board) {
  const { state, setPreview, curtainFor, viewer, selection, dispatch, pending, toggleSelect } = b;
  /** Choix de cartes qui ne sont pas sur la table (main adverse, bibliothèque, cimetières). */
  const chooseCardsModal = () => {
    if (pending?.kind !== "choosePermanents" || (curtainFor !== null || b.spectator)) return null;
    const offTable = pending.options.filter((i) => state.cards[i] && state.cards[i].zone !== "battlefield" && !(state.cards[i].zone === "hand" && state.cards[i].owner === viewer));
    if (!offTable.length) return null;
    return (
      <ChoiceModal id={`choose:${pending.prompt}:${pending.options.join()}`} title={pending.prompt} className="wide">
        <h2>{pending.prompt}</h2>
        <p className="hint">
          {pending.min === 0 ? "Jusqu'à" : "Choisis"} {pending.max} carte(s) ({selection.length}/{pending.max}).
        </p>
        <div className="zone-grid">
          {pending.options.map((iid) => (
            <CardView
              key={iid}
              state={state}
              inst={state.cards[iid]}
              highlight={selection.includes(iid) ? "selected" : null}
              onClick={() => toggleSelect(iid, pending.max)}
              onHover={() => setPreview(cardData(db, state.cards[iid]))}
            />
          ))}
        </div>
        <div className="row">
          <button className="primary" disabled={selection.length < pending.min} onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}>
            Valider
          </button>
          {!!pending.data.precast && <button onClick={() => dispatch({ type: "cancelCast", player: viewer })}>Annuler le lancement</button>}
        </div>
      </ChoiceModal>
    );
  };
  return chooseCardsModal;
}

type AssignPending = Extract<GameState["pending"], { kind: "assignDamage" }>;

/** Répartition des blessures d'un attaquant bloqué par plusieurs créatures (règles de Foundations : répartition libre). */
function AssignDamageBody({ b, pending }: { b: Board; pending: AssignPending }) {
  const { state, setPreview, viewer, dispatch } = b;
  const [assign, setAssign] = useState<Record<string, number>>(() => autoAssignDamage(db, state, pending.source, pending.recipients, pending.amount, pending.trample, pending.deathtouch));
  const source = state.cards[pending.source];
  const used = Object.values(assign).reduce((a, n) => a + n, 0);
  const left = pending.amount - used;
  const error = left === 0 ? assignmentError(db, state, pending, assign) : null;
  const bump = (key: string, d: number) => setAssign((a) => ({ ...a, [key]: Math.max(0, (a[key] ?? 0) + d) }));
  const counter = (key: string) => (
    <div className="row" style={{ justifyContent: "center", gap: 6 }}>
      <button disabled={(assign[key] ?? 0) <= 0} onClick={() => bump(key, -1)}>
        −
      </button>
      <strong style={{ minWidth: 24, textAlign: "center" }}>{assign[key] ?? 0}</strong>
      <button disabled={left <= 0} onClick={() => bump(key, 1)}>
        +
      </button>
    </div>
  );
  return (
    <>
      <h2>
        Répartis les {pending.amount} blessures de {source?.name} entre {pending.blocking ? "les attaquants qu'il bloque" : "ses bloqueurs"}
      </h2>
      <p className="hint">
        Il reste {left} blessure(s) à répartir.{pending.deathtouch ? " Contact mortel : 1 blessure suffit pour tuer." : ""}
        {pending.trample ? " Piétinement : le joueur ne reçoit l'excédent qu'une fois chaque bloqueur couvert de blessures mortelles." : ""}
      </p>
      <div className="zone-grid">
        {pending.recipients.map((iid) => {
          const inst = state.cards[iid];
          if (!inst) return null;
          const lethal = lethalFor(db, state, inst, pending.deathtouch);
          return (
            <div key={iid} style={{ textAlign: "center" }}>
              <CardView state={state} inst={inst} highlight={(assign[iid] ?? 0) >= lethal ? "target" : null} onHover={() => setPreview(cardData(db, inst))} />
              <div className="hint">mortelles : {lethal}</div>
              {counter(iid)}
            </div>
          );
        })}
        {pending.trample && (
          <div style={{ textAlign: "center", alignSelf: "center" }}>
            <div>🧑 Joueur défenseur</div>
            {counter("defender")}
          </div>
        )}
      </div>
      {error && <p className="hint">{error}</p>}
      <div className="row">
        <button className="primary" disabled={left !== 0 || !!error} onClick={() => dispatch({ type: "assignDamage", player: viewer, assign })}>
          Valider
        </button>
        <button onClick={() => setAssign(autoAssignDamage(db, state, pending.source, pending.recipients, pending.amount, pending.trample, pending.deathtouch))}>Proposition par défaut</button>
      </div>
    </>
  );
}

/** Rendu « assignDamageModal » de la table de jeu. */
export function makeAssignDamageModal(b: Board) {
  const { curtainFor, viewer, pending } = b;
  const assignDamageModal = () => {
    if (pending?.kind !== "assignDamage" || pending.player !== viewer || (curtainFor !== null || b.spectator)) return null;
    const id = `assign:${pending.source}:${pending.firstStrike}:${pending.recipients.join()}`;
    return (
      <ChoiceModal id={id} title={`Blessures de ${b.state.cards[pending.source]?.name ?? "la créature"}`} className="wide">
        <AssignDamageBody key={id} b={b} pending={pending} />
      </ChoiceModal>
    );
  };
  return assignDamageModal;
}

type OrderPending = Extract<GameState["pending"], { kind: "orderTriggers" }>;

/** Ranger ses déclenchements simultanés (603.3b) : le premier de la liste résout en premier. */
function OrderTriggersBody({ b, pending }: { b: Board; pending: OrderPending }) {
  const { state, setPreview, viewer, dispatch } = b;
  const [order, setOrder] = useState<string[]>(() => [...pending.items].reverse().map((t) => t.id));
  const byId = new Map(pending.items.map((t) => [t.id, t]));
  const move = (i: number, d: number) =>
    setOrder((o) => {
      const n = [...o];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });
  return (
    <>
      <h2>Ordre de tes déclenchements</h2>
      <p className="hint">Ils vont sur la pile en même temps. Le premier de la liste se résout en premier (il est mis sur la pile en dernier).</p>
      <ol className="trigger-order">
        {order.map((id, i) => {
          const t = byId.get(id)!;
          const src = t.source ? state.cards[t.source] : undefined;
          return (
            <li key={id} onMouseEnter={() => (src ? setPreview(cardData(db, src)) : undefined)}>
              <span className="label">
                {i + 1}. {t.label}
              </span>
              <button disabled={i === 0} title="Résoudre plus tôt" onClick={() => move(i, -1)}>
                ▲
              </button>
              <button disabled={i === order.length - 1} title="Résoudre plus tard" onClick={() => move(i, 1)}>
                ▼
              </button>
            </li>
          );
        })}
      </ol>
      <div className="row">
        <button className="primary" onClick={() => dispatch({ type: "choose", player: viewer, order })}>
          Valider l'ordre
        </button>
      </div>
    </>
  );
}

/** Rendu « orderTriggersModal » de la table de jeu. */
export function makeOrderTriggersModal(b: Board) {
  const { curtainFor, viewer, pending } = b;
  const orderTriggersModal = () => {
    if (pending?.kind !== "orderTriggers" || pending.player !== viewer || (curtainFor !== null || b.spectator)) return null;
    const id = `order:${pending.items.map((t) => t.id).join()}`;
    return (
      <ChoiceModal id={id} title="Ordre de tes déclenchements" className="wide">
        <OrderTriggersBody key={id} b={b} pending={pending} />
      </ChoiceModal>
    );
  };
  return orderTriggersModal;
}

/** Rendu « zoneModal » de la table de jeu. */
export function makeZoneModal(b: Board) {
  const { state, setPreview, setMenu, setRepeat, viewer, zoneView, setZoneView, actor, teamPriority, hiddenAway, usesOf, openManual, contextFor } = b;
  const zoneModal = () => {
    if (!zoneView) return null;
    const p = state.players[zoneView.player];
    const ids = p[zoneView.zone];
    const title = { graveyard: "Cimetière", exile: "Exil", library: "Bibliothèque (recherche manuelle)" }[zoneView.zone];
    return (
      <div className="modal-backdrop" onClick={() => setZoneView(null)}>
        <div className="modal wide" onClick={(e) => e.stopPropagation()}>
          <h2>
            {title} de {p.name} ({ids.length})
          </h2>
          {zoneView.zone === "library" && <p className="hint">Clic droit sur une carte pour la déplacer, puis pense à mélanger (clic droit sur ton nom).</p>}
          <div className="zone-grid">
            {ids.map((iid) => {
              const inst = state.cards[iid];
              // The Great Work : on peut aussi lancer depuis le cimetière des autres joueurs.
              const yours = zoneView.player === viewer || state.players[viewer]?.anyGraveyardTurn === state.turn;
              const uses = yours && zoneView.zone === "graveyard" && (actor === viewer || teamPriority) && !state.pending ? usesOf(inst) : [];
              return (
                <CardView
                  key={iid}
                  state={state}
                  inst={inst}
                  faceDown={hiddenAway(iid)}
                  highlight={uses.length ? "playable" : null}
                  onClick={() => {
                    setZoneView(null);
                    if (uses.length) (setRepeat(1), setMenu({ x: 0, y: 0, iid: `use:${iid}` }));
                    else openManual(iid);
                  }}
                  onHover={() => (hiddenAway(iid) ? undefined : setPreview(cardData(db, inst)))}
                  onContextMenu={contextFor(inst)}
                />
              );
            })}
          </div>
          <button onClick={() => setZoneView(null)}>Fermer</button>
        </div>
      </div>
    );
  };
  return zoneModal;
}

/** Sort à modes : liste de modes à cocher (nombre min/max, répétables si la carte le permet), puis « Lancer ». */
function ModalPickBody({ b, iid }: { b: Board; iid: string }) {
  const { state, modalPick, setModalPick, startCast } = b;
  const inst = state.cards[iid];
  const printed = inst ? scriptFor(db, cardData(db, inst)).spell?.modal : undefined;
  if (!inst || !printed || !modalPick) return null;
  const modal = availableModal(printed, altModes(db, state, b.viewer, inst).map((a) => a.key));
  const sel = modalPick.selected;
  const count = (i: number) => sel.filter((x) => x === i).length;
  const set = (i: number, n: number) => setModalPick({ iid, selected: [...sel.filter((x) => x !== i), ...Array(n).fill(i)] });
  const full = sel.length >= modal.max;
  const found = modalCastKey(modal, sel);
  const wanted = modal.min === modal.max ? `Choisis ${modal.min} mode${modal.min > 1 ? "s" : ""}` : `Choisis de ${modal.min} à ${modal.max} modes`;
  return (
    <>
      <h2>{inst.name} : choisis les modes</h2>
      <p className="hint">
        {wanted}
        {modal.repeat ? " (un même mode peut être choisi plusieurs fois)" : ""} — {sel.length}/{modal.max}.
      </p>
      <ul className="modal-modes">
        {modal.modes.map((name, i) => {
          const n = count(i);
          return (
            <li key={i}>
              {modal.repeat ? (
                <>
                  <button disabled={n === 0} onClick={() => set(i, n - 1)}>−</button>
                  <span className="count">{n}</span>
                  <button disabled={full} onClick={() => set(i, n + 1)}>+</button>
                  <span className="label">{name}</span>
                </>
              ) : (
                <label>
                  <input type="checkbox" checked={n > 0} disabled={n === 0 && full} onChange={(e) => set(i, e.target.checked ? 1 : 0)} />
                  <span className="label">{name}</span>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {sel.length >= modal.min && !found && <p className="hint">Cette combinaison n'est pas permise.</p>}
      <div className="row">
        <button
          className="primary"
          disabled={!found}
          onClick={() => {
            setModalPick(null);
            startCast(inst, undefined, found!.key);
          }}
        >
          Lancer
        </button>
        <button onClick={() => setModalPick(null)}>Annuler</button>
      </div>
    </>
  );
}

/** Rendu « modalPickModal » de la table de jeu. */
export function makeModalPickModal(b: Board) {
  const modalPickModal = () => {
    if (!b.modalPick || (b.curtainFor !== null || b.spectator)) return null;
    return (
      <ChoiceModal id={`modes:${b.modalPick.iid}`} title="Choisir les modes" className="">
        <ModalPickBody b={b} iid={b.modalPick.iid} />
      </ChoiceModal>
    );
  };
  return modalPickModal;
}
