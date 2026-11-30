import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "../db.ts";
import { lookupCard, type Card } from "../../shared/cards.ts";
import {
  applyAction,
  blockersFor,
  canAttack,
  canCastNow,
  commanderTax,
  manaSources,
  planAutoTap,
  playableLands,
  RuleError,
  whoMustAct,
} from "../../engine/game.ts";
import { cardData, isCreature, isLand } from "../../engine/characteristics.ts";
import { getScript, isValidTarget, type TargetSpec } from "../../engine/scripts.ts";
import { parseCost } from "../../engine/mana.ts";
import { STEP_LABELS, type Action, type Block, type CardInstance, type GameState, type ManaColor, type ManualZone, type Target } from "../../engine/types.ts";
import { CardView } from "./CardView.tsx";

interface Props {
  initial: GameState;
  onQuit(): void;
}

type Mode =
  | { kind: "idle" }
  | { kind: "x"; iid: string; value: number }
  | { kind: "target"; iid: string; x: number; specs: TargetSpec[]; chosen: Target[] };

interface Menu {
  x: number;
  y: number;
  iid?: string;
  player?: number;
}

const COLOR_LABEL: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };

/** Le joueur qui a la priorité peut-il lancer un sort maintenant (mana compris) ? */
function hasPlayableSpell(s: GameState, player: number, instantOnly: boolean): boolean {
  const p = s.players[player];
  return [...p.hand, ...p.command].some((iid) => {
    const inst = s.cards[iid];
    if (!canCastNow(db, s, player, inst)) return false;
    const card = cardData(db, inst);
    if (instantOnly && !(card.typeLine.includes("Instant") || card.keywords.includes("Flash"))) return false;
    return planAutoTap(db, s, player, iid) !== null;
  });
}

/**
 * Faut-il passer automatiquement pour le joueur qui a la priorité ?
 * Le joueur actif s'arrête en phases principales ; les autres seulement s'ils peuvent répondre.
 */
function shouldAutoPass(s: GameState): boolean {
  if (s.pending || s.winner !== null) return false;
  const player = s.priority;
  const active = player === s.activePlayer;
  if (s.stack.length) {
    const top = s.stack[s.stack.length - 1];
    if (top.controller === player) return true; // on laisse les adversaires répondre
    return !hasPlayableSpell(s, player, true);
  }
  if (active) {
    if (s.step === "main1" || s.step === "main2") return false;
    if (s.step === "declareBlockers" || s.step === "declareAttackers") return !hasPlayableSpell(s, player, true);
    return true;
  }
  if (s.step === "end" || s.step === "declareBlockers") return !hasPlayableSpell(s, player, true);
  return true;
}

export function GameBoard({ initial, onQuit }: Props) {
  const [history, setHistory] = useState<GameState[]>([initial]);
  const state = history[history.length - 1];
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  const [preview, setPreview] = useState<Card | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [curtainFor, setCurtainFor] = useState<number | null>(null);
  const [useCurtain, setUseCurtain] = useState(true);
  const [autoPass, setAutoPass] = useState(true);
  const [viewer, setViewer] = useState<number>(whoMustAct(initial) ?? 0);
  const [attacks, setAttacks] = useState<Record<string, number>>({});
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [selectedBlocker, setSelectedBlocker] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [zoneView, setZoneView] = useState<{ player: number; zone: "graveyard" | "exile" | "library" } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const actor = whoMustAct(state);

  // Changement de joueur : on affiche le rideau pour cacher la main.
  useEffect(() => {
    if (actor === null || actor === viewer) return;
    if (useCurtain) setCurtainFor(actor);
    setViewer(actor);
    setMode({ kind: "idle" });
  }, [actor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setAttacks({});
    setBlocks([]);
    setSelectedBlocker(null);
    setSelection([]);
  }, [state.pending?.kind, state.pending?.player]);

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
  }, [state.log.length]);

  const dispatch = (...actions: Action[]): boolean => {
    try {
      let s = state;
      for (const a of actions) s = applyAction(db, s, a);
      // Arrêts automatiques : on passe à la place des joueurs qui n'ont rien à faire.
      let guard = 200;
      while (autoPass && guard-- > 0 && shouldAutoPass(s)) s = applyAction(db, s, { type: "pass", player: s.priority });
      setHistory((h) => [...h.slice(-50), s]);
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof RuleError ? e.message : String(e));
      return false;
    }
  };

  const undo = () => {
    if (history.length > 1) setHistory((h) => h.slice(0, -1));
    setMode({ kind: "idle" });
  };

  const me = state.players[viewer];
  const opponents = state.players.filter((p) => p.id !== viewer);
  const lands = useMemo(() => new Set(playableLands(db, state, viewer)), [state, viewer]);
  const sources = useMemo(() => new Map(manaSources(db, state, viewer).map((s) => [s.iid, s.colors])), [state, viewer]);
  const pending = state.pending?.player === viewer ? state.pending : null;

  // ───── Lancer un sort ─────
  const tryCast = (iid: string, targets: Target[] = [], x = 0) => {
    const plan = planAutoTap(db, state, viewer, iid, x);
    const taps: Action[] = (plan ?? []).map((t) => ({ type: "tapForMana", player: viewer, iid: t.iid, color: t.color }));
    if (dispatch(...taps, { type: "cast", player: viewer, iid, x, targets })) setMode({ kind: "idle" });
  };

  const startCast = (inst: CardInstance, chosenX?: number) => {
    const card = cardData(db, inst);
    if (parseCost(card.manaCost).x > 0 && chosenX === undefined) {
      setMode({ kind: "x", iid: inst.iid, value: 1 });
      return;
    }
    const x = chosenX ?? 0;
    const script = getScript(card.name);
    if (script?.targets.length) {
      setMode({ kind: "target", iid: inst.iid, x, specs: script.targets, chosen: [] });
      return;
    }
    tryCast(inst.iid, [], x);
  };

  const chooseTarget = (t: Target) => {
    if (mode.kind !== "target") return;
    const spec = mode.specs[mode.chosen.length];
    if (!isValidTarget(state, db, spec, t, viewer)) {
      setError(`Cible invalide : ${spec.label}`);
      return;
    }
    const chosen = [...mode.chosen, t];
    if (chosen.length === mode.specs.length) tryCast(mode.iid, chosen, mode.x);
    else setMode({ ...mode, chosen });
  };

  // ───── Clics sur les cartes ─────
  const clickHand = (inst: CardInstance) => {
    if (pending?.kind === "bottom" || pending?.kind === "discard") {
      setSelection((s) => (s.includes(inst.iid) ? s.filter((i) => i !== inst.iid) : s.length < pending.count ? [...s, inst.iid] : s));
      return;
    }
    if (lands.has(inst.iid)) {
      dispatch({ type: "playLand", player: viewer, iid: inst.iid });
      return;
    }
    if (canCastNow(db, state, viewer, inst)) startCast(inst);
  };

  const clickBattlefield = (inst: CardInstance) => {
    if (mode.kind === "target") {
      chooseTarget({ kind: "card", iid: inst.iid });
      return;
    }
    if (pending?.kind === "declareAttackers" && inst.controller === viewer) {
      if (!canAttack(db, state, inst)) return;
      setAttacks((a) => {
        const next = { ...a };
        if (inst.iid in next) delete next[inst.iid];
        else next[inst.iid] = opponents.find((o) => !o.lost)!.id;
        return next;
      });
      return;
    }
    if (pending?.kind === "declareBlockers") {
      if (inst.controller === viewer) {
        const already = blocks.find((b) => b.blocker === inst.iid);
        if (already) setBlocks((b) => b.filter((x) => x.blocker !== inst.iid));
        else setSelectedBlocker(selectedBlocker === inst.iid ? null : inst.iid);
        return;
      }
      const attack = state.combat?.attacks.find((a) => a.attacker === inst.iid && a.defender === viewer);
      if (attack && selectedBlocker) {
        if (!blockersFor(db, state, viewer, inst.iid).includes(selectedBlocker)) {
          setError(`${state.cards[selectedBlocker].name} ne peut pas bloquer ${inst.name}.`);
          return;
        }
        setBlocks((b) => [...b.filter((x) => x.blocker !== selectedBlocker), { blocker: selectedBlocker, attacker: inst.iid }]);
        setSelectedBlocker(null);
      }
      return;
    }
    if (inst.controller === viewer && sources.has(inst.iid) && actor === viewer && !state.pending) {
      const colors = sources.get(inst.iid)!;
      if (colors.length === 1) dispatch({ type: "tapForMana", player: viewer, iid: inst.iid, color: colors[0] });
      else setMenu({ x: 0, y: 0, iid: `mana:${inst.iid}` });
    }
  };

  const highlightFor = (inst: CardInstance): "playable" | "selected" | "attacking" | "blocking" | "target" | null => {
    if (selection.includes(inst.iid)) return "selected";
    if (inst.iid in attacks) return "attacking";
    if (blocks.some((b) => b.blocker === inst.iid)) return "blocking";
    if (selectedBlocker === inst.iid) return "selected";
    if (state.combat?.attacks.some((a) => a.attacker === inst.iid)) return "attacking";
    if (state.combat?.blocks.some((b) => b.blocker === inst.iid)) return "blocking";
    if (mode.kind === "target") {
      const spec = mode.specs[mode.chosen.length];
      if (isValidTarget(state, db, spec, { kind: "card", iid: inst.iid }, viewer)) return "target";
    }
    if (actor === viewer && !state.pending) {
      if (inst.zone === "hand" && (lands.has(inst.iid) || (canCastNow(db, state, viewer, inst) && planAutoTap(db, state, viewer, inst.iid) !== null))) return "playable";
      if (inst.zone === "command" && canCastNow(db, state, viewer, inst) && planAutoTap(db, state, viewer, inst.iid) !== null) return "playable";
    }
    if (pending?.kind === "declareAttackers" && canAttack(db, state, inst) && inst.controller === viewer) return "playable";
    return null;
  };

  const contextFor = (inst: CardInstance) => (e: React.MouseEvent) => setMenu({ x: e.clientX, y: e.clientY, iid: inst.iid });

  // ───── Rendu d'une zone de jeu ─────
  const battlefield = (player: number) => {
    const perms = state.battlefield.map((i) => state.cards[i]).filter((c) => c.controller === player);
    const landsRow = perms.filter((c) => isLand(cardData(db, c)));
    const creatures = perms.filter((c) => !isLand(cardData(db, c)) && isCreature(cardData(db, c)));
    const others = perms.filter((c) => !isLand(cardData(db, c)) && !isCreature(cardData(db, c)));
    const renderRow = (list: CardInstance[], cls: string) => (
      <div className={`bf-row ${cls}`}>
        {list.map((inst) => {
          const att = state.combat?.attacks.find((a) => a.attacker === inst.iid);
          const blk = state.combat?.blocks.find((b) => b.blocker === inst.iid);
          const badge =
            inst.iid in attacks && state.players.length > 2
              ? `→ ${state.players[attacks[inst.iid]].name}`
              : att && state.players.length > 2
                ? `→ ${state.players[att.defender].name}`
                : blk
                  ? `bloque ${state.cards[blk.attacker]?.name}`
                  : blocks.find((b) => b.blocker === inst.iid)
                    ? `bloque ${state.cards[blocks.find((b) => b.blocker === inst.iid)!.attacker].name}`
                    : undefined;
          return (
            <CardView
              key={inst.iid}
              inst={inst}
              highlight={highlightFor(inst)}
              onClick={() => clickBattlefield(inst)}
              onContextMenu={contextFor(inst)}
              onHover={() => setPreview(lookupCard(db, inst.name) ?? null)}
              badge={badge}
            />
          );
        })}
      </div>
    );
    return (
      <div className="battlefield">
        {renderRow([...creatures, ...others], "nonlands")}
        {renderRow(landsRow, "lands")}
      </div>
    );
  };

  const playerPanel = (pid: number) => {
    const p = state.players[pid];
    const targetable = mode.kind === "target" && isValidTarget(state, db, mode.specs[mode.chosen.length], { kind: "player", player: pid }, viewer);
    const cmdDamage = Object.entries(p.commanderDamage).filter(([, d]) => d > 0);
    return (
      <div
        className={`player-panel ${targetable ? "hl-target clickable" : ""} ${state.activePlayer === pid ? "active" : ""} ${p.lost ? "lost" : ""}`}
        onClick={() => targetable && chooseTarget({ kind: "player", player: pid })}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, player: pid });
        }}
      >
        <div className="pname">
          {p.name} {state.activePlayer === pid && <span className="turn-dot" title="Joueur actif">●</span>}
          {p.lost && " (éliminé)"}
        </div>
        <div className="life">{p.life}</div>
        <div className="pstats">
          <span title="Main">✋ {p.hand.length}</span>
          <span title="Bibliothèque" className="link" onClick={(e) => (e.stopPropagation(), pid === viewer && setZoneView({ player: pid, zone: "library" }))}>
            📚 {p.library.length}
          </span>
          <span title="Cimetière" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "graveyard" }))}>
            🪦 {p.graveyard.length}
          </span>
          <span title="Exil" className="link" onClick={(e) => (e.stopPropagation(), setZoneView({ player: pid, zone: "exile" }))}>
            ⛔ {p.exile.length}
          </span>
          {p.poison > 0 && <span title="Poison">☠ {p.poison}</span>}
        </div>
        {cmdDamage.length > 0 && (
          <div className="cmd-damage">
            {cmdDamage.map(([iid, d]) => (
              <span key={iid} title="Blessures de commandant reçues">
                ⚔ {state.cards[iid]?.name.split(",")[0]} : {d}/21
              </span>
            ))}
          </div>
        )}
        <div className="pool">
          {(Object.entries(p.manaPool) as [ManaColor, number][])
            .filter(([, n]) => n > 0)
            .map(([c, n]) => (
              <span key={c} className={`pip pip-${c}`} title={COLOR_LABEL[c]}>
                {n}
              </span>
            ))}
        </div>
        <div className="command-zone">
          {p.command.map((iid) => {
            const inst = state.cards[iid];
            const tax = commanderTax(state, inst);
            return (
              <CardView
                key={iid}
                inst={inst}
                highlight={pid === viewer ? highlightFor(inst) : null}
                onClick={pid === viewer ? () => canCastNow(db, state, viewer, inst) && startCast(inst) : undefined}
                onHover={() => setPreview(lookupCard(db, inst.name) ?? null)}
                onContextMenu={contextFor(inst)}
                badge={tax ? `taxe +${tax}` : "commandant"}
              />
            );
          })}
        </div>
      </div>
    );
  };

  // ───── Bandeau d'action ─────
  const actionBar = () => {
    if (state.winner !== null) {
      return (
        <div className="action-bar">
          <strong>{state.winner >= 0 ? `${state.players[state.winner].name} gagne la partie !` : "Partie terminée."}</strong>
          <button className="primary" onClick={onQuit}>
            Retour
          </button>
        </div>
      );
    }
    if (actor !== viewer) return <div className="action-bar">En attente de {state.players[actor!].name}…</div>;
    if (mode.kind === "x") {
      return (
        <div className="action-bar">
          <span>Valeur de X pour {state.cards[mode.iid].name} :</span>
          <input type="number" min={0} value={mode.value} style={{ width: 70 }} onChange={(e) => setMode({ ...mode, value: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
          <button className="primary" onClick={() => startCast(state.cards[mode.iid], mode.value)}>
            Lancer
          </button>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (mode.kind === "target") {
      return (
        <div className="action-bar">
          <span>
            {state.cards[mode.iid].name} : {mode.specs[mode.chosen.length].label}
          </span>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (pending?.kind === "mulligan") {
      return (
        <div className="action-bar">
          <span>
            {me.name}, gardes-tu cette main ? {me.mulligans > 0 && `(mulligans : ${me.mulligans}, le premier est gratuit)`}
          </span>
          <button className="primary" onClick={() => dispatch({ type: "keep", player: viewer })}>
            Garder
          </button>
          <button onClick={() => dispatch({ type: "mulligan", player: viewer })}>Mulligan</button>
        </div>
      );
    }
    if (pending?.kind === "bottom" || pending?.kind === "discard") {
      const verb = pending.kind === "bottom" ? "mettre sous la bibliothèque" : "défausser";
      return (
        <div className="action-bar">
          <span>
            Choisis {pending.count} carte(s) à {verb} ({selection.length}/{pending.count})
          </span>
          <button
            className="primary"
            disabled={selection.length !== pending.count}
            onClick={() => dispatch(pending.kind === "bottom" ? { type: "bottom", player: viewer, iids: selection } : { type: "discard", player: viewer, iids: selection })}
          >
            Valider
          </button>
        </div>
      );
    }
    if (pending?.kind === "declareAttackers") {
      const list = Object.entries(attacks);
      const foes = opponents.filter((o) => !o.lost);
      return (
        <div className="action-bar">
          <span>Clique sur tes créatures pour les faire attaquer ({list.length}).</span>
          {foes.length > 1 &&
            list.map(([iid, def]) => (
              <select key={iid} value={def} onChange={(e) => setAttacks((a) => ({ ...a, [iid]: Number(e.target.value) }))}>
                {foes.map((f) => (
                  <option key={f.id} value={f.id}>
                    {state.cards[iid].name} → {f.name}
                  </option>
                ))}
              </select>
            ))}
          <button className="primary" onClick={() => dispatch({ type: "declareAttackers", player: viewer, attacks: list.map(([attacker, defender]) => ({ attacker, defender })) })}>
            {list.length ? "Attaquer" : "Pas d'attaque"}
          </button>
        </div>
      );
    }
    if (pending?.kind === "declareBlockers") {
      return (
        <div className="action-bar">
          <span>{selectedBlocker ? `Clique sur l'attaquant que ${state.cards[selectedBlocker].name} doit bloquer.` : "Clique sur une de tes créatures, puis sur l'attaquant à bloquer."}</span>
          <button className="primary" onClick={() => dispatch({ type: "declareBlockers", player: viewer, blocks })}>
            {blocks.length ? `Valider (${blocks.length} blocage${blocks.length > 1 ? "s" : ""})` : "Pas de blocage"}
          </button>
        </div>
      );
    }
    const top = state.stack[state.stack.length - 1];
    return (
      <div className="action-bar">
        <span>
          {top ? `Sur la pile : ${top.label}. Réponds ou passe.` : `${STEP_LABELS[state.step]} : joue une carte ou passe.`}
        </span>
        <button className="primary" onClick={() => dispatch({ type: "pass", player: viewer })}>
          {top ? "Laisser résoudre" : "Passer"}
        </button>
      </div>
    );
  };

  // ───── Menus contextuels (outils manuels) ─────
  const menuContent = () => {
    if (!menu) return null;
    const close = () => setMenu(null);
    if (menu.iid?.startsWith("mana:")) {
      const iid = menu.iid.slice(5);
      return (
        <div className="menu centered">
          <div className="menu-title">Quel mana produire avec {state.cards[iid].name} ?</div>
          {sources.get(iid)?.map((c) => (
            <button key={c} onClick={() => (dispatch({ type: "tapForMana", player: viewer, iid, color: c }), close())}>
              <span className={`pip pip-${c}`} /> {COLOR_LABEL[c]}
            </button>
          ))}
          <button onClick={close}>Annuler</button>
        </div>
      );
    }
    if (menu.player !== undefined) {
      const pid = menu.player;
      const life = (d: number) => dispatch({ type: "manualLife", player: viewer, target: pid, delta: d });
      return (
        <div className="menu" style={{ left: menu.x, top: menu.y }}>
          <div className="menu-title">{state.players[pid].name} (outil manuel)</div>
          <div className="row">
            <button onClick={() => life(-1)}>-1 PV</button>
            <button onClick={() => life(-5)}>-5 PV</button>
            <button onClick={() => life(1)}>+1 PV</button>
            <button onClick={() => life(5)}>+5 PV</button>
          </div>
          {pid === viewer && (
            <>
              <button onClick={() => (dispatch({ type: "manualDraw", player: viewer }), close())}>Piocher une carte</button>
              <button onClick={() => (dispatch({ type: "manualShuffle", player: viewer }), close())}>Mélanger la bibliothèque</button>
            </>
          )}
          <button onClick={() => dispatch({ type: "concede", player: pid }) && close()}>Abandonner pour {state.players[pid].name}</button>
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    const inst = state.cards[menu.iid!];
    if (!inst) return null;
    const move = (to: ManualZone) => (dispatch({ type: "manualMove", player: viewer, iid: inst.iid, to }), close());
    const counter = (c: string, d: number) => dispatch({ type: "manualCounter", player: viewer, iid: inst.iid, counter: c, delta: d });
    return (
      <div className="menu" style={{ left: menu.x, top: Math.min(menu.y, window.innerHeight - 380) }}>
        <div className="menu-title">{inst.name} (outils manuels)</div>
        {inst.zone === "battlefield" && <button onClick={() => (dispatch({ type: "manualTap", player: viewer, iid: inst.iid }), close())}>{inst.tapped ? "Dégager" : "Engager"}</button>}
        {inst.zone !== "battlefield" && <button onClick={() => move("battlefield")}>Mettre sur le champ de bataille</button>}
        {inst.zone !== "hand" && <button onClick={() => move("hand")}>Renvoyer en main</button>}
        {inst.zone !== "graveyard" && <button onClick={() => move("graveyard")}>Mettre au cimetière</button>}
        {inst.zone !== "exile" && <button onClick={() => move("exile")}>Exiler</button>}
        <button onClick={() => move("library-top")}>Dessus de la bibliothèque</button>
        <button onClick={() => move("library-bottom")}>Dessous de la bibliothèque</button>
        {inst.zone === "battlefield" && (
          <div className="row">
            <button onClick={() => counter("+1/+1", 1)}>+1/+1 ▲</button>
            <button onClick={() => counter("+1/+1", -1)}>+1/+1 ▼</button>
            <button onClick={() => counter("loyalty", 1)}>Loyauté ▲</button>
            <button onClick={() => counter("loyalty", -1)}>Loyauté ▼</button>
          </div>
        )}
        <button onClick={close}>Fermer</button>
      </div>
    );
  };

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
            {ids.map((iid) => (
              <CardView key={iid} inst={state.cards[iid]} onHover={() => setPreview(lookupCard(db, state.cards[iid].name) ?? null)} onContextMenu={contextFor(state.cards[iid])} />
            ))}
          </div>
          <button onClick={() => setZoneView(null)}>Fermer</button>
        </div>
      </div>
    );
  };

  return (
    <div className="board" onClick={() => menu && !menu.iid?.startsWith("mana:") && setMenu(null)}>
      <div className="board-main">
        <div className="opponents">
          {opponents.map((o) => (
            <div key={o.id} className={`opp-area ${o.lost ? "lost" : ""}`}>
              {playerPanel(o.id)}
              <div className="opp-right">
                <div className="opp-hand">
                  {o.hand.map((iid) => (
                    <div key={iid} className="mini-back" />
                  ))}
                </div>
                {battlefield(o.id)}
              </div>
            </div>
          ))}
        </div>
        <div className="my-area">
          {playerPanel(viewer)}
          <div className="my-right">
            {battlefield(viewer)}
            <div className="hand">
              {me.hand.map((iid) => (
                <CardView
                  key={iid}
                  inst={state.cards[iid]}
                  size="normal"
                  highlight={highlightFor(state.cards[iid])}
                  onClick={() => clickHand(state.cards[iid])}
                  onContextMenu={contextFor(state.cards[iid])}
                  onHover={() => setPreview(lookupCard(db, state.cards[iid].name) ?? null)}
                />
              ))}
            </div>
          </div>
        </div>
        {actionBar()}
        {error && (
          <div className="error-toast" onClick={() => setError(null)}>
            {error}
          </div>
        )}
      </div>
      <aside className="board-side">
        <div className="turn-info">
          Tour {state.turn} · {state.players[state.activePlayer].name}
          <div className="steps">
            {(["upkeep", "draw", "main1", "beginCombat", "declareAttackers", "declareBlockers", "combatDamage", "endCombat", "main2", "end"] as const).map((s) => (
              <span key={s} className={state.step === s || (s === "combatDamage" && state.step === "firstStrikeDamage") ? "on" : ""}>
                {STEP_LABELS[s]}
              </span>
            ))}
          </div>
        </div>
        <div className="side-preview">{preview?.image ? <img src={preview.image} alt={preview.name} /> : null}</div>
        {state.stack.length > 0 && (
          <div className="stack">
            <h4>Pile</h4>
            {[...state.stack].reverse().map((s) => (
              <div key={s.id} className="stack-item" onMouseEnter={() => setPreview(lookupCard(db, s.name) ?? null)}>
                {s.label} <span className="muted">({state.players[s.controller].name})</span>
              </div>
            ))}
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
          <button onClick={undo} disabled={history.length <= 1} title="Revenir à l'action précédente">
            ↶ Annuler
          </button>
          <label className="check" title="Passe automatiquement quand un joueur n'a rien d'utile à faire">
            <input type="checkbox" checked={autoPass} onChange={(e) => setAutoPass(e.target.checked)} /> Arrêts automatiques
          </label>
          <label className="check">
            <input type="checkbox" checked={useCurtain} onChange={(e) => setUseCurtain(e.target.checked)} /> Rideau entre joueurs
          </label>
          <button onClick={onQuit}>Quitter</button>
        </div>
      </aside>
      {menuContent()}
      {zoneModal()}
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
