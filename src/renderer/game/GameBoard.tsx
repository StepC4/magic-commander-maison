import { stackTarget } from "../../engine/targets.ts";
import { useEffect, useLayoutEffect, useRef } from "react";
import { db } from "../db.ts";
import { lookupCard } from "../../shared/cards.ts";
import { canSeeTop, castableFromTop, canCastNow, playableExile } from "../../engine/game.ts";
import { cardData } from "../../engine/characteristics.ts";
import { describeTarget } from "../../engine/ops.ts";
import { STEP_LABELS } from "../../engine/types.ts";
import { CardView } from "./CardView.tsx";
import { passesUntilTurn } from "../../engine/autoPass.ts";
import { isTwoHeaded, teamName } from "../../engine/teams.ts";
import type { Props } from "./board/types.ts";
import { useBoard } from "./board/useBoard.tsx";
import { makeBattlefield, makePlayerPanel, makeOppArea } from "./board/Battlefield.tsx";
import { makeActionBar, makeLoopBar } from "./board/ActionBar.tsx";
import { makeMenuContent } from "./board/CardMenu.tsx";
import { StackWindow } from "./board/StackWindow.tsx";
import { useLook } from "../look.ts";
import { useTableFx } from "./board/tableFx.ts";
import { BugReportButton } from "./board/BugReport.tsx";
import { ShortcutHelp } from "./board/ShortcutHelp.tsx";
import { Chat } from "./board/Chat.tsx";
import { AiRecap } from "./board/AiRecap.tsx";
import { makeSearchModal, makeShownCardModal, makeGraveTargetModal, makeChooseCardsModal, makeZoneModal, makeAssignDamageModal, makeOrderTriggersModal, makeModalPickModal } from "./board/Modals.tsx";

export function GameBoard(props: Props) {
  const board = useBoard(props);
  // Statistiques : une seule fois par partie, à l'apparition du gagnant.
  const startedAt = useRef(Date.now());
  const reported = useRef(false);
  const finished = board.state.winner !== null;
  useEffect(() => {
    if (finished && !reported.current) {
      reported.current = true;
      props.onFinished?.(board.state, startedAt.current);
    }
  }, [finished]);
  // Nouveau look : table en zones, pile dans une fenêtre posée sur la table (au lieu de la colonne de droite).
  const { isNewLook } = useLook();
  useTableFx(board.state, isNewLook);
  // Menus ouverts au clic (outils manuels, joueur) : toujours entièrement à l'écran, même sur un petit écran.
  useLayoutEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>(".board .menu:not(.centered)")) {
      const margin = 8;
      el.style.maxHeight = `${window.innerHeight - 2 * margin}px`;
      el.style.overflowY = "auto";
      const r = el.getBoundingClientRect();
      if (r.bottom > window.innerHeight - margin) el.style.top = `${Math.max(margin, window.innerHeight - margin - r.height)}px`;
      if (r.right > window.innerWidth - margin) el.style.left = `${Math.max(margin, window.innerWidth - margin - r.width)}px`;
    }
  });
  const {
    net, onQuit, history, state, error, setError, preview, setPreview, menu, setMenu, curtainFor, setCurtainFor, useCurtain, setUseCurtain,
    autoPass, setAutoPass, autoMana, setAutoMana, setOrderTriggers, isAi, humans, seatView, setViewer, viewer, notice, guest, spectator, setHoverStack, logRef, actor,
    stopsNext, dispatch, undo, me, opponents, chooseTarget, clickHand, stackTargetable, highlightFor, contextFor,
  } = board;
  const battlefield = makeBattlefield(board);
  const playerPanel = makePlayerPanel(board);
  const oppArea = makeOppArea(board);
  const actionBar = makeActionBar(board);
  const loopBar = makeLoopBar(board);
  const menuContent = makeMenuContent(board);
  const searchModal = makeSearchModal(board);
  const shownCardModal = makeShownCardModal(board);
  const graveTargetModal = makeGraveTargetModal(board);
  const chooseCardsModal = makeChooseCardsModal(board);
  const zoneModal = makeZoneModal(board);
  const assignDamageModal = makeAssignDamageModal(board);
  const orderTriggersModal = makeOrderTriggersModal(board);
  const modalPickModal = makeModalPickModal(board);

  const topOpponents = opponents.length === 3 ? opponents.slice(0, 2) : opponents;
  const bottomOpponent = opponents.length === 3 ? opponents[2] : null;

  return (
    <div
      className={`board ${isNewLook ? "board-new" : ""} players-${state.players.length}`}
      onClick={(e) => {
        // Un clic dans un menu (ex. « Ajouter du mana… » qui ouvre un autre menu) ne doit pas le refermer.
        if ((e.target as HTMLElement).closest?.(".menu")) return;
        if (menu && !menu.centered && !menu.iid?.startsWith("mana:") && !menu.iid?.startsWith("use:") && !menu.iid?.startsWith("mix:")) setMenu(null);
      }}
    >
      <div className="board-main">
        <div className={`opponents ${opponents.length >= 2 ? "side-by-side" : ""}`}>{topOpponents.map(oppArea)}</div>
        <div className={`bottom-row ${bottomOpponent ? "with-opp" : ""}`}>
        <div className="my-area">
          {playerPanel(viewer)}
          <div className="my-right">
            {battlefield(viewer, true)}
            <div
              className="hand"
              onWheel={(e) => {
                // Molette de la souris : fait défiler la main horizontalement.
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
              }}
            >
              {canSeeTop(db, state, viewer) && me.library[0] && (
                <div className="top-of-library" title="Dessus de ta bibliothèque (Realmwalker)">
                  <CardView
                    state={state}
                    inst={state.cards[me.library[0]]}
                    size="normal"
                    badge="dessus"
                    highlight={castableFromTop(db, state, viewer, state.cards[me.library[0]]) && canCastNow(db, state, viewer, state.cards[me.library[0]]) ? "playable" : null}
                    onClick={() => clickHand(state.cards[me.library[0]])}
                    onHover={() => setPreview(cardData(db, state.cards[me.library[0]]))}
                  />
                </div>
              )}
              {playableExile(state, viewer, db).map((iid) => (
                <CardView
                  state={state}
                  key={iid}
                  inst={state.cards[iid]}
                  size="normal"
                  badge={state.cards[iid].foretoldTurn !== undefined ? "présage" : state.cards[iid].playable?.fromTurn !== undefined && state.turn < state.cards[iid].playable!.fromTurn! ? "complot" : state.cards[iid].zone === "graveyard" ? "cimetière" : "exil"}
                  highlight={highlightFor(state.cards[iid])}
                  onClick={() => clickHand(state.cards[iid])}
                  onHover={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))}
              {!spectator && me.hand.map((iid) => (
                <CardView
                state={state}
                  key={iid}
                  inst={state.cards[iid]}
                  size="normal"
                  highlight={highlightFor(state.cards[iid])}
                  onClick={() => clickHand(state.cards[iid])}
                  onContextMenu={contextFor(state.cards[iid])}
                  onHover={() => setPreview(cardData(db, state.cards[iid]))}
                />
              ))}
            </div>
          </div>
        </div>
        {bottomOpponent && oppArea(bottomOpponent)}
        </div>
        {isNewLook && <StackWindow b={board} />}
        {isNewLook && <AiRecap state={state} isAi={isAi} watcher={!isAi(seatView)} />}
        {loopBar()}
        {actionBar()}
        {error && (
          <div className="error-toast" onClick={() => setError(null)}>
            {error}
          </div>
        )}
      </div>
      <aside className="board-side">
        <div className="turn-info">
          Tour {state.turn} · {isTwoHeaded(state) ? teamName(state, state.activePlayer) : state.players[state.activePlayer].name}
          <div className="steps">
            {(["upkeep", "draw", "main1", "beginCombat", "declareAttackers", "declareBlockers", "combatDamage", "endCombat", "main2", "end"] as const).map((s) => (
              <span key={s} className={state.step === s || (s === "combatDamage" && state.step === "firstStrikeDamage") ? "on" : ""}>
                {STEP_LABELS[s]}
              </span>
            ))}
          </div>
        </div>
        <div className="side-preview">{preview?.image ? <img src={preview.image} alt={preview.name} className={preview.typeLine.startsWith("Battle") ? "battle" : undefined} /> : null}</div>
        {!isNewLook && state.stack.length > 0 && (
          <div className="stack">
            <h4>Pile</h4>
            {[...state.stack].reverse().map((s, i) => {
              const card = (s.iid && state.cards[s.iid] ? cardData(db, state.cards[s.iid]) : null) ?? lookupCard(db, s.name) ?? null;
              const img = card ? (i === 0 ? card.image : (card.imageSmall ?? card.image)) : undefined;
              return (
                <div
                  key={s.id}
                  className={`stack-item ${i === 0 ? "top" : ""} ${stackTargetable(s) ? "hl-target" : ""}`}
                  onMouseEnter={() => {
                    setPreview(card);
                    setHoverStack(s.id);
                  }}
                  onMouseLeave={() => setHoverStack(null)}
                  onClick={() => stackTargetable(s) && chooseTarget(stackTarget(s))}
                >
                  {img && <img src={img} alt={s.name} />}
                  <div>
                    {i === 0 && <div className="stack-next">Se résout en premier</div>}
                    {s.label} <span className="muted">({state.players[s.controller].name})</span>
                    {s.targets.length > 0 && <div className="stack-targets">🎯 {s.targets.map((t) => describeTarget(state, t)).join(", ")}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="log" ref={logRef}>
          {state.log.slice(-200).map((l, i) => (
            <div key={i} className={l.manual ? "manual" : l.text.startsWith("—") ? "turn" : ""}>
              {l.text}
            </div>
          ))}
        </div>
        <div className="side-actions">
          {((!net && humans.length === 0) || spectator) && state.players.length > 1 && (
            <label title="Choisis de quel ordinateur tu vois le plateau et la main ; tu peux changer à tout moment">
              👁 Point de vue :{" "}
              <select value={seatView} onChange={(e) => setViewer(Number(e.target.value))}>
                {state.players.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!guest && (
            <button
              onClick={undo}
              disabled={history.length <= 1}
              title={net ? "Annule la dernière action, pour tous les joueurs" : "Revenir à l'action précédente"}
            >
              ↶ Revenir en arrière (Ctrl+Z)
            </button>
          )}
          {state.winner === null && !isAi(seatView) && !spectator && !state.players[seatView]?.lost && actor !== seatView && (
            <button
              className={stopsNext ? "primary" : undefined}
              onClick={() => dispatch({ type: "stopAtNext", player: seatView, on: !stopsNext })}
              title={
                stopsNext
                  ? "Annule : les arrêts automatiques reprennent"
                  : "Arrête le défilement automatique (déclenchements identiques, arrêts automatiques, passer jusqu'à mon tour) : tu gardes la main à ta prochaine priorité pour répondre."
              }
            >
              {stopsNext ? "✋ Tu auras la main à ta prochaine priorité" : "✋ Répondre à la prochaine occasion"}
            </button>
          )}
          {state.winner === null && !isAi(seatView) && !spectator && !state.players[seatView]?.lost && (
            <button
              className={passesUntilTurn(state, seatView) ? "primary" : undefined}
              onClick={() => dispatch({ type: "passUntilMyTurn", player: seatView, on: !passesUntilTurn(state, seatView) })}
              title={
                passesUntilTurn(state, seatView)
                  ? "Annule : tu retrouves la priorité dès maintenant"
                  : "Passe toutes tes priorités jusqu'au début de ton prochain tour (tu n'attaques pas si c'est ton tour). Tu choisis encore tes bloqueurs si on t'attaque, et les choix obligatoires."
              }
            >
              {passesUntilTurn(state, seatView) ? "✋ Reprendre la main" : "⏭ Passer jusqu'à mon prochain tour"}
            </button>
          )}
          {state.winner === null && !isAi(seatView) && !spectator && !state.players[seatView]?.lost && (
            <label className="check" title="Règle 603.3b : quand plusieurs de tes capacités se déclenchent en même temps, tu choisis dans quel ordre elles vont sur la pile. Décoché : le logiciel les range lui-même.">
              <input type="checkbox" checked={!!state.orderTriggers?.includes(seatView)} onChange={(e) => setOrderTriggers(e.target.checked)} /> Choisir l'ordre de mes déclenchements
            </label>
          )}
          <label className="check" title="Décoché : engage toi-même tes terrains (clic) avant de lancer le sort">
            <input type="checkbox" checked={autoMana} onChange={(e) => setAutoMana(e.target.checked)} /> Paiement automatique du mana
          </label>
          {!guest && (
            <label className="check" title="Passe automatiquement quand un joueur n'a rien d'utile à faire">
              <input type="checkbox" checked={autoPass} onChange={(e) => setAutoPass(e.target.checked)} /> Arrêts automatiques
            </label>
          )}
          {!net && (
            <label className="check">
              <input type="checkbox" checked={useCurtain} onChange={(e) => setUseCurtain(e.target.checked)} /> Rideau entre joueurs
            </label>
          )}
          {net && <div className="muted small-text">{guest ? (spectator ? "Partie en réseau (spectateur)" : "Partie en réseau (invité)") : "Partie en réseau : tu héberges"}</div>}
          <BugReportButton state={state} history={history} net={net?.role} />
          <button
            onClick={() => {
              if (net?.role === "host" && state.winner === null && !confirm("Quitter fermera la partie pour tous les joueurs. Continuer ?")) return;
              onQuit();
            }}
          >
            Quitter
          </button>
        </div>
      </aside>
      {menuContent()}
      <ShortcutHelp />
      {zoneModal()}
      {searchModal()}
      {chooseCardsModal()}
      {graveTargetModal()}
      {shownCardModal()}
      {assignDamageModal()}
      {orderTriggersModal()}
      {modalPickModal()}
      {notice && <div className="net-banner">{notice}</div>}
      {net && <Chat net={net} />}
      {curtainFor !== null && (
        <div className="curtain">
          <div>
            <h2>Au tour de {state.players[curtainFor].name}</h2>
            <p>Passe l'ordinateur à {state.players[curtainFor].name}.</p>
            <button className="primary big" onClick={() => setCurtainFor(null)}>
              Je suis {state.players[curtainFor].name}, afficher ma main
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
