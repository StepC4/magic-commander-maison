// Table de jeu : menu d'une carte (sorts, capacités, outils manuels).
import { db } from "../../db.ts";
import { getLook } from "../../look.ts";
import { activatedAbilities, cannotActivate, manaOptions } from "../../../engine/game.ts";
import { cardData, isPlaneswalker, isCreature } from "../../../engine/characteristics.ts";
import { knownTokens, tokensForCard } from "../../../engine/ops.ts";
import type { ManaColor, ManualZone } from "../../../engine/types.ts";
import { COLOR_LABEL, COMMON_COUNTERS, COUNTER_LABEL } from "./types.ts";
import type { Board } from "./useBoard.tsx";

/** Rendu « menuContent » de la table de jeu. */
export function makeMenuContent(b: Board) {
  const {
    state, menu, setMenu, repeat, setRepeat, mix, setMix, tokenQuery, setTokenQuery, tokenCount, setTokenCount, otherCounter, setOtherCounter,
    counterQty, setCounterQty, manaQty, setManaQty, viewer, dispatch, sources, usesOf, openManual,
  } = b;
  // ───── Menus contextuels (outils manuels) ─────
  const menuContent = () => {
    if (!menu) return null;
    const close = () => setMenu(null);
    if (menu.iid?.startsWith("use:")) {
      const inst = state.cards[menu.iid.slice(4)];
      return (
        <div className="menu centered">
          <div className="menu-title">{inst.name} : que veux-tu faire ?</div>
          {inst.zone === "battlefield" && activatedAbilities(db, state, inst).some((ab, i) => !ab.isMana && cannotActivate(db, state, viewer, inst, i) === null) && (
            <div className="row repeat-row">
              <span>Activer</span>
              <button onClick={() => setRepeat(Math.max(1, repeat - 1))}>−</button>
              <input type="number" min={1} value={repeat} style={{ width: 50 }} onChange={(e) => setRepeat(Math.max(1, parseInt(e.target.value, 10) || 1))} />
              <button onClick={() => setRepeat(repeat + 1)}>+</button>
              <span>fois de suite</span>
            </div>
          )}
          {usesOf(inst).map((u, i) => (
            <button key={i} onClick={() => (close(), u.run())}>
              {u.label}
            </button>
          ))}
          <button onClick={() => (setRepeat(1), openManual(inst.iid))}>🛠 Outils manuels…</button>
          <button onClick={() => (setRepeat(1), close())}>Annuler</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("mix:")) {
      const iid = menu.iid.slice(4);
      const combo = state.cards[iid] ? manaOptions(db, state, state.cards[iid]).find((a) => a.combo) : undefined;
      if (!combo) return null;
      const total = Object.values(mix).reduce((n, k) => n + (k ?? 0), 0);
      const bump = (c: ManaColor, d: number) => setMix((m) => ({ ...m, [c]: Math.max(0, (m[c] ?? 0) + d) }));
      return (
        <div className="menu centered">
          <div className="menu-title">
            {state.cards[iid].name} : répartis {combo.amount} mana ({total}/{combo.amount})
          </div>
          {combo.colors.map((c) => (
            <div key={c} className="row">
              <span className={`pip pip-${c}`} /> <span style={{ minWidth: 70 }}>{COLOR_LABEL[c]}</span>
              <button onClick={() => bump(c, -1)}>−</button>
              <span style={{ minWidth: 20, textAlign: "center" }}>{mix[c] ?? 0}</span>
              <button disabled={total >= combo.amount} onClick={() => bump(c, 1)}>+</button>
            </div>
          ))}
          <button className="primary" disabled={total !== combo.amount} onClick={() => (dispatch({ type: "tapForMana", player: viewer, iid, color: combo.colors[0], mix }), close())}>
            Engager
          </button>
          <button onClick={close}>Annuler</button>
        </div>
      );
    }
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
          <button onClick={() => (setManaQty(1), setMenu({ x: 0, y: 0, iid: `addmana:${pid}`, centered: true }))}>Ajouter du mana à la réserve de {state.players[pid].name}…</button>
          <button onClick={() => (setTokenQuery(""), setTokenCount(1), setMenu({ x: 0, y: 0, iid: `tokens:${pid}`, centered: true }))}>Créer un jeton pour {state.players[pid].name}…</button>
          <button onClick={() => dispatch({ type: "concede", player: pid }) && close()}>Abandonner pour {state.players[pid].name}</button>
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("addmana:")) {
      const pid = parseInt(menu.iid.slice(8), 10);
      const pool = state.players[pid].manaPool;
      return (
        <div className="menu centered manual-menu">
          <div className="menu-title">Ajouter du mana à la réserve de {state.players[pid].name}</div>
          <div className="row">
            <span>Quantité</span>
            <button onClick={() => setManaQty(Math.max(1, manaQty - 1))}>−</button>
            <input autoFocus type="number" min={1} value={manaQty} style={{ width: 60 }} onChange={(e) => setManaQty(Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)))} />
            <button onClick={() => setManaQty(manaQty + 1)}>+</button>
          </div>
          {(Object.keys(COLOR_LABEL) as ManaColor[]).map((c) => (
            <button key={c} onClick={() => dispatch({ type: "manualMana", player: viewer, target: pid, color: c, amount: manaQty })}>
              <span className={`pip pip-${c}`} /> +{manaQty} {COLOR_LABEL[c]} <span className="muted">(réserve : {pool[c]})</span>
            </button>
          ))}
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    if (menu.iid?.startsWith("tokens:")) {
      const owner = parseInt(menu.iid.slice(7), 10);
      const q = tokenQuery.trim().toLowerCase();
      const list = knownTokens(state).filter((t) => !q || t.label.toLowerCase().includes(q));
      return (
        <div className="menu centered manual-menu">
          <div className="menu-title">Créer un jeton pour {state.players[owner].name}</div>
          <div className="row">
            <input autoFocus placeholder="Chercher (Treasure, Sliver, 1/1…)" value={tokenQuery} onChange={(e) => setTokenQuery(e.target.value)} style={{ flex: 1 }} />
            <span>×</span>
            <input type="number" min={1} max={20} value={tokenCount} style={{ width: 50 }} onChange={(e) => setTokenCount(Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))} />
          </div>
          <div className="token-list">
            {list.map((t) => (
              <button key={t.key} onClick={() => (dispatch({ type: "manualToken", player: viewer, key: t.key, controller: owner, count: tokenCount }), close())}>
                {t.label}
              </button>
            ))}
            {!list.length && <span className="hint">Aucun jeton connu ne correspond.</span>}
          </div>
          <button onClick={close}>Fermer</button>
        </div>
      );
    }
    const inst = state.cards[menu.iid!];
    if (!inst) return null;
    const move = (to: ManualZone) => (dispatch({ type: "manualMove", player: viewer, iid: inst.iid, to }), close());
    const counter = (c: string, d: number) => dispatch({ type: "manualCounter", player: viewer, iid: inst.iid, counter: c, delta: d * counterQty });
    const onField = inst.zone === "battlefield";
    const card = cardData(db, inst);
    const counterKinds = [...new Set([...Object.keys(inst.counters).filter((k) => inst.counters[k] > 0), ...COMMON_COUNTERS.filter((c) => c !== "loyalty" || isPlaneswalker(card)).filter((c) => (c !== "+1/+1" && c !== "-1/-1") || isCreature(card))])];
    const related = tokensForCard(card, state);
    const others = state.players.filter((q) => !q.lost && q.id !== inst.controller);
    const style = menu.centered ? undefined : { left: menu.x, top: Math.min(menu.y, window.innerHeight - 520) };
    // Nouveau look : les sections rares sont repliées (la carte garde en haut Engager / Déplacer), classique : tout déplié comme avant.
    const open = getLook() === "classique";
    return (
      <div className={`menu manual-menu ${menu.centered ? "centered" : ""}`} style={style}>
        <div className="menu-title">{inst.name} (outils manuels)</div>
        {onField && <button onClick={() => (dispatch({ type: "manualTap", player: viewer, iid: inst.iid }), close())}>{inst.tapped ? "Dégager" : "Engager"}</button>}
        {onField && inst.damage > 0 && <button onClick={() => (dispatch({ type: "manualHeal", player: viewer, iid: inst.iid }), close())}>Retirer les blessures ({inst.damage})</button>}
        <details key="move" className="menu-fold">
          <summary>Déplacer la carte</summary>
          {inst.zone !== "battlefield" && <button onClick={() => move("battlefield")}>Mettre sur le champ de bataille</button>}
          {inst.zone !== "hand" && <button onClick={() => move("hand")}>Renvoyer en main</button>}
          {inst.zone !== "graveyard" && <button onClick={() => move("graveyard")}>Mettre au cimetière</button>}
          {inst.zone !== "exile" && <button onClick={() => move("exile")}>Exiler</button>}
          <button onClick={() => move("library-top")}>Dessus de la bibliothèque</button>
          <button onClick={() => move("library-bottom")}>Dessous de la bibliothèque</button>
          {inst.isCommander && inst.zone !== "command" && <button onClick={() => move("command")}>Zone de commandement</button>}
        </details>
        {onField && (
          <details className="counter-grid menu-fold" key={`c${open}`} open={open}>
            <summary className="menu-sub">Marqueurs</summary>
            <div className="row">
              <span style={{ minWidth: 110 }}>Par clic</span>
              {[1, 5, 10].map((n) => (
                <button key={n} className={counterQty === n ? "primary" : ""} onClick={() => setCounterQty(n)}>
                  {n}
                </button>
              ))}
              <input type="number" min={1} value={counterQty} style={{ width: 55 }} onChange={(e) => setCounterQty(Math.max(1, Math.min(999, parseInt(e.target.value, 10) || 1)))} />
            </div>
            {counterKinds.map((c) => (
              <div key={c} className="row">
                <span style={{ minWidth: 110 }}>{COUNTER_LABEL[c] ?? c}</span>
                <button onClick={() => counter(c, -1)} disabled={!(inst.counters[c] > 0)}>−{counterQty > 1 ? counterQty : ""}</button>
                <span style={{ minWidth: 20, textAlign: "center" }}>{inst.counters[c] ?? 0}</span>
                <button onClick={() => counter(c, 1)}>+{counterQty > 1 ? counterQty : ""}</button>
              </div>
            ))}
            <div className="row">
              <input placeholder="Autre marqueur (ex. poison, oil)" value={otherCounter} onChange={(e) => setOtherCounter(e.target.value)} style={{ width: 150 }} />
              <button disabled={!otherCounter.trim()} onClick={() => (counter(otherCounter.trim(), 1), setOtherCounter(""))}>Ajouter {counterQty > 1 ? `×${counterQty}` : ""}</button>
            </div>
          </details>
        )}
        <details className="menu-fold" key={`m${open}`} open={open}>
        <summary className="menu-sub">Mana</summary>
        <button onClick={() => (setManaQty(1), setMenu({ x: 0, y: 0, iid: `addmana:${viewer}`, centered: true }))}>Ajouter du mana à ma réserve…</button>
        </details>
        <details className="menu-fold" key={`j${open}`} open={open}>
        <summary className="menu-sub">Jetons</summary>
        <div className="row">
          <span>Quantité</span>
          <button onClick={() => setTokenCount(Math.max(1, tokenCount - 1))}>−</button>
          <input type="number" min={1} max={20} value={tokenCount} style={{ width: 50 }} onChange={(e) => setTokenCount(Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))} />
          <button onClick={() => setTokenCount(Math.min(20, tokenCount + 1))}>+</button>
        </div>
        <button onClick={() => (dispatch({ type: "manualCopy", player: viewer, iid: inst.iid, controller: viewer, count: tokenCount }), close())}>Créer {tokenCount > 1 ? `${tokenCount} jetons copies` : "un jeton copie"} de {inst.name}</button>
        {related.map((t) => (
          <button key={t.key} onClick={() => (dispatch({ type: "manualToken", player: viewer, key: t.key, controller: viewer, count: tokenCount }), close())}>
            Créer {tokenCount > 1 ? `${tokenCount} jetons` : "un jeton"} {t.label}
          </button>
        ))}
        <button onClick={() => (setTokenQuery(""), setTokenCount(1), setMenu({ x: 0, y: 0, iid: `tokens:${viewer}`, centered: true }))}>Autre jeton…</button>
        </details>
        {onField && others.length > 0 && (
          <details className="menu-fold" key={`k${open}`} open={open}>
            <summary className="menu-sub">Contrôle</summary>
            {others.map((q) => (
              <button key={q.id} onClick={() => (dispatch({ type: "manualControl", player: viewer, iid: inst.iid, to: q.id }), close())}>
                Donner le contrôle à {q.name}
              </button>
            ))}
          </details>
        )}
        <button onClick={close}>Fermer</button>
      </div>
    );
  };
  return menuContent;
}
