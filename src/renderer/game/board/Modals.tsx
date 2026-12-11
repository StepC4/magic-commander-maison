// Table de jeu : fenêtres de recherche, de carte révélée, de cimetière, de choix de cartes et de zone.
import { useState, type ReactNode } from "react";
import { db } from "../../db.ts";
import { cardData } from "../../../engine/characteristics.ts";
import { possibleTargets } from "../../../engine/targets.ts";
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
    if (pending?.kind !== "search" || pending.player !== viewer || curtainFor !== null) return null;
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
          <button className="primary" disabled={selection.length < pending.min} onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}>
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
    if (pending?.kind !== "yesNo" || curtainFor !== null) return null;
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
    if (mode.kind !== "target" || curtainFor !== null) return null;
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
    if (pending?.kind !== "choosePermanents" || curtainFor !== null) return null;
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
        </div>
      </ChoiceModal>
    );
  };
  return chooseCardsModal;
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
