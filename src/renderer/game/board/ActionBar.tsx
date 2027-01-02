// Table de jeu : barre d'actions (priorité, attaques, blocages, choix) et barre des boucles.
import { useState } from "react";
import { db } from "../../db.ts";
import { decider, canAttack, activatedAbilities, spellManaCost } from "../../../engine/game.ts";
import { cardData, power } from "../../../engine/characteristics.ts";
import { scriptFor } from "../../../engine/cardScripts.ts";
import { abilityOf } from "../../../engine/events.ts";
import { MAX_LOOP_REPEAT } from "../../../engine/loop.ts";
import { type Attack, STEP_LABELS } from "../../../engine/types.ts";
import { isTwoHeaded, teamName } from "../../../engine/teams.ts";
import type { Board } from "./useBoard.tsx";

import { EndDecks } from "./EndDecks.tsx";
import { handTapAbility, reservedFor, tapToPayChoices, stillToPay } from "../../../engine/handTapPay.ts";

/** Rendu « actionBar » de la table de jeu. */
export function makeActionBar(b: Board) {
  const {
    net, onQuit, onReplay, onRoom, state, mode, setMode, aiActs, viewer, attacks, setAttacks, setDefaultTarget, attackDetail, setAttackDetail, stackBatch,
    setStackBatch, blocks, selectedBlocker, selection, actor, dispatch, me, teamPriority, attackChoices, attackKey, defaultAttack, attackLabel,
    pending, startCast, choosePhy, confirmCost, startActivate, confirmPay, cancelPay, payTapMany, autoMana,
  } = b;
  // ───── Bandeau d'action ─────
  const actionBar = () => {
    if (state.winner !== null) {
      return (
        <div className="action-bar">
          <strong>{state.winner >= 0 ? (isTwoHeaded(state) ? `${teamName(state, state.winner)} gagnent la partie !` : `${state.players[state.winner].name} gagne la partie !`) : "Partie terminée."}</strong>
          <EndDecks state={state} net={net} decks={b.decks} deckNames={b.deckNames} aiSeats={b.aiSeats} onReplay={onReplay} />
          {onRoom && <button onClick={onRoom} title="Retourner dans le salon pour rechoisir les decks, sans déconnecter personne">↩ Retour au salon</button>}
          {!onReplay && net?.role === "guest" && <span>L'hôte peut relancer une partie.</span>}
          <button className={onReplay ? "" : "primary"} onClick={onQuit}>
            Retour
          </button>
        </div>
      );
    }
    if (b.spectator)
      return (
        <div className="action-bar">
          {aiActs(state, actor) ? `🤖 ${state.players[decider(state, actor!)].name} réfléchit…` : actor !== null ? `👁 Tu regardes la partie. En attente de ${state.players[actor].name}…` : "👁 Tu regardes la partie."}
        </div>
      );
    if (teamPriority && mode.kind === "idle")
      return <div className="action-bar">{`${state.players[actor!].name} (ton coéquipier) a la priorité : tu peux jouer avec lui, ou attendre qu'il passe.`}</div>;
    if ((actor !== viewer && !teamPriority) || aiActs(state, actor))
      return <div className="action-bar">{aiActs(state, actor) ? `🤖 ${state.players[decider(state, actor!)].name} réfléchit…` : `En attente de ${state.players[actor!].name}…`}</div>;
    if (mode.kind === "phy") {
      return (
        <div className="action-bar">
          <span>{state.cards[mode.iid].name} : payer le mana phyrexian avec…</span>
          {Array.from({ length: mode.n + 1 }, (_, k) => (
            <button key={k} className={k === 0 ? "primary" : ""} onClick={() => choosePhy(k)}>
              {k === 0 ? "du mana" : `${k} symbole${k > 1 ? "s" : ""} en ${2 * k} PV`}
            </button>
          ))}
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (mode.kind === "x") {
      return (
        <div className="action-bar">
          <span>
            Valeur de X pour {state.cards[mode.iid].name}
            {mode.purpose.what === "cast" && !mode.purpose.castMode && scriptFor(db, cardData(db, state.cards[mode.iid])).spell?.lifeX ? " (points de vie à payer)" : scriptFor(db, cardData(db, state.cards[mode.iid])).spell?.blightX ? " (blight : marqueurs -1/-1)" : ""} :
          </span>
          <input type="number" min={0} value={mode.value} style={{ width: 70 }} onChange={(e) => setMode({ ...mode, value: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
          <button
            className="primary"
            onClick={() =>
              mode.purpose.what === "ability"
                ? startActivate(state.cards[mode.iid], mode.purpose.index, { costChoices: mode.purpose.costChoices, x: mode.value })
                : startCast(state.cards[mode.iid], mode.value, mode.purpose.what === "cast" ? mode.purpose.castMode : undefined, mode.purpose.what === "cast" ? mode.purpose.costChoices : undefined)
            }
          >
            Valider
          </button>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (mode.kind === "target") {
      return (
        <div className="action-bar">
          <span>
            {state.cards[mode.iid]?.name ?? "Capacité"} : {mode.specs[mode.chosen.length].label}
          </span>
          {mode.purpose.what !== "trigger" && <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>}
          {/* « Jusqu'à une cible » (Tishana's Tidebinder) : on peut n'en choisir aucune. */}
          {mode.purpose.what === "trigger" && pending?.kind === "triggerTargets" && mode.chosen.length === 0 && abilityOf(db, state, pending.item)?.upTo && (
            <button onClick={() => dispatch({ type: "choose", player: viewer, targets: [] })}>Aucune cible</button>
          )}
        </div>
      );
    }
    if (mode.kind === "tapPay") {
      const spell = state.cards[mode.iid];
      const ab = spell && activatedAbilities(db, state, spell)[handTapAbility(db, state, spell)];
      const what = ab?.label.startsWith("Improvisation") ? "tes artefacts dégagés (improvisation)" : "tes créatures dégagées (convocation)";
      const paid = reservedFor(state, viewer, mode.iid);
      const left = tapToPayChoices(db, state, viewer, spell).length;
      const need = stillToPay(db, state, viewer, spell, mode.x);
      const many = Math.min(left, Math.max(1, mode.count ?? Math.min(left, need)));
      const canMany = left > 0 && need > 0;
      return (
        <div className="action-bar">
          <span>
            {spell?.name} {spell ? spellManaCost(db, spell, mode.castMode) : ""}
            {mode.x ? ` (X = ${mode.x})` : ""} : clique sur {what} pour payer. {paid} mana payé{paid > 1 ? "s" : ""}
            {left ? "" : ", plus rien à engager"}.{autoMana ? " Le reste se paie avec ton mana au lancement." : ""}
          </span>
          {canMany && (
            <>
              <input type="number" min={1} max={left} value={many} style={{ width: 56 }} onChange={(e) => setMode({ ...mode, count: Math.max(1, Math.min(left, parseInt(e.target.value, 10) || 1)) })} />
              <button className="primary" onClick={() => payTapMany(many)}>
                Engager {many}
              </button>
            </>
          )}
          <button className={canMany ? "" : "primary"} onClick={confirmPay}>
            Lancer
          </button>
          <button onClick={cancelPay}>Annuler</button>
        </div>
      );
    }
    if (mode.kind === "cost") {
      return (
        <div className="action-bar">
          <span>
            {state.cards[mode.iid].name} : {mode.label} (
            {mode.minPower !== undefined ? `force ${mode.chosen.reduce((n, i) => n + power(db, state, state.cards[i]), 0)}/${mode.minPower}` : `${mode.chosen.length}/${mode.n}`})
          </span>
          <button
            className="primary"
            disabled={mode.anyMin !== undefined ? mode.chosen.length < mode.anyMin : mode.minPower !== undefined ? mode.chosen.length === 0 || mode.chosen.reduce((n, i) => n + power(db, state, state.cards[i]), 0) < mode.minPower : mode.chosen.length !== mode.n}
            onClick={confirmCost}
          >
            Valider
          </button>
          <button onClick={() => setMode({ kind: "idle" })}>Annuler</button>
        </div>
      );
    }
    if (pending?.kind === "search") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
        </div>
      );
    }
    if (pending?.kind === "assignDamage") {
      return (
        <div className="action-bar">
          <span>
            Répartis les blessures de {state.cards[pending.source]?.name} entre {pending.blocking ? "les attaquants qu'il bloque" : "ses bloqueurs"}.
          </span>
        </div>
      );
    }
    if (pending?.kind === "spellTargets") {
      return (
        <div className="action-bar">
          <span>{state.cards[pending.iid].name} : choisis la cible.</span>
        </div>
      );
    }
    if (pending?.kind === "orderTriggers") {
      return (
        <div className="action-bar">
          <span>Choisis l'ordre de tes déclenchements.</span>
        </div>
      );
    }
    if (pending?.kind === "triggerTargets") {
      return (
        <div className="action-bar">
          <span>{pending.item.label} : choisis la cible.</span>
        </div>
      );
    }
    if (pending?.kind === "castNow") {
      // Lancer une carte pendant la résolution (Conduit of Worlds) : lancement habituel (X, cibles, paiement), ou refus.
      const inst = state.cards[pending.iid];
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
          <button className="primary" onClick={() => inst && startCast(inst)}>
            Lancer {inst?.name}
          </button>
          <button onClick={() => dispatch({ type: "choose", player: viewer, yes: false })}>Ne pas lancer</button>
        </div>
      );
    }
    if (pending?.kind === "yesNo") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
          <button className="primary" onClick={() => dispatch({ type: "choose", player: viewer, yes: true })}>
            Oui
          </button>
          <button onClick={() => dispatch({ type: "choose", player: viewer, yes: false })}>Non</button>
        </div>
      );
    }
    if (pending?.kind === "chooseMode" && Array.isArray(pending.data.checks) && Array.isArray(pending.data.masks)) {
      return (
        <ModeChecklist
          key={pending.key + pending.prompt}
          prompt={pending.prompt}
          checks={pending.data.checks as string[]}
          masks={pending.data.masks as number[]}
          onValidate={(mode) => dispatch({ type: "choose", player: viewer, mode })}
        />
      );
    }
    if (pending?.kind === "chooseMode" && pending.data.search === true) {
      return <ModeSearch key={pending.key + pending.prompt} prompt={pending.prompt} modes={pending.modes} onPick={(mode) => dispatch({ type: "choose", player: viewer, mode })} />;
    }
    if (pending?.kind === "chooseMode") {
      return (
        <div className="action-bar">
          <span>{pending.prompt}</span>
          {pending.modes.map((m, i) => (
            <button key={i} className={i === 0 ? "primary" : ""} onClick={() => dispatch({ type: "choose", player: viewer, mode: i })}>
              {m}
            </button>
          ))}
        </div>
      );
    }
    if (pending?.kind === "choosePermanents") {
      return (
        <div className="action-bar">
          <span>
            {pending.prompt} ({selection.length}/{pending.max})
          </span>
          <button
            className="primary"
            disabled={selection.length < pending.min || selection.length > pending.max}
            onClick={() => dispatch({ type: "choose", player: viewer, iids: selection })}
          >
            Valider
          </button>
          {!!pending.data.precast && <button onClick={() => dispatch({ type: "cancelCast", player: viewer })}>Annuler</button>}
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
      const list = Object.values(attacks);
      const choices = attackChoices();
      const keyOf = attackKey;
      const def = defaultAttack();
      const mine = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.controller === viewer && canAttack(db, state, c));
      const applyTo = (c: Attack, iids: string[]) =>
        setAttacks((a) => {
          const next = { ...a };
          for (const iid of iids) next[iid] = { attacker: iid, defender: c.defender, ...(c.planeswalker ? { planeswalker: c.planeswalker } : {}) };
          return next;
        });
      return (
        <div className="action-bar">
          <span>Clique sur tes créatures pour les faire attaquer ({list.length}).</span>
          {choices.length > 1 && (
            <label>
              Cible par défaut :{" "}
              <select
                value={keyOf(def)}
                onChange={(e) => {
                  // Ne change que les créatures cliquées ensuite : celles déjà choisies gardent leur cible.
                  setDefaultTarget(e.target.value);
                }}
              >
                {choices.map((c) => (
                  <option key={keyOf(c)} value={keyOf(c)}>
                    {attackLabel(c)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label title="Un clic sur une pile de jetons identiques (×N) envoie ce nombre de jetons">
            Par clic sur une pile :{" "}
            <input type="number" min={1} value={stackBatch} style={{ width: 56 }} onChange={(e) => setStackBatch(Math.max(1, Math.floor(Number(e.target.value)) || 1))} />
          </label>
          <button onClick={() => applyTo(def, mine.map((c) => c.iid))} disabled={!mine.length}>
            Tout attaquer ({mine.length})
          </button>
          {list.length > 0 && <button onClick={() => setAttacks({})}>Tout retirer</button>}
          {choices.length > 1 && list.length > 0 && (
            <button onClick={() => setAttackDetail((v) => !v)}>{attackDetail ? "Masquer le détail" : "Cible par créature"}</button>
          )}
          {choices.length > 1 &&
            attackDetail &&
            list.map((att) => (
              <select
                key={att.attacker}
                value={keyOf(att)}
                onChange={(e) => {
                  const c = choices.find((x) => keyOf(x) === e.target.value)!;
                  applyTo(c, [att.attacker]);
                }}
              >
                {choices.map((c) => (
                  <option key={keyOf(c)} value={keyOf(c)}>
                    {state.cards[att.attacker].name} → {attackLabel(c)}
                  </option>
                ))}
              </select>
            ))}
          <button className="primary" onClick={() => dispatch({ type: "declareAttackers", player: viewer, attacks: list })}>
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
          {!top ? `${STEP_LABELS[state.step]} : joue une carte ou passe.`
            : top.controller === viewer ? `Sur la pile : ${top.label} (à toi). Tu peux y répondre toi-même (le copier, jouer autre chose par-dessus) ou le laisser résoudre.`
            : `Sur la pile : ${top.label}. Réponds ou passe.`}
        </span>
        <button className="primary" onClick={() => dispatch({ type: "pass", player: viewer })}>
          {top ? "Laisser résoudre" : "Passer"}
        </button>
      </div>
    );
  };
  return actionBar;
}

/** Rendu « loopBar » de la table de jeu. */
export function makeLoopBar(b: Board) {
  const { state, loopTimes, setLoopTimes, loopDismissed, setLoopDismissed, curtainFor, viewer, dispatch } = b;
  // ───── Boucle détectée : proposer de la répéter ─────
  const loopBar = () => {
    const offer = state.loopOffer;
    if (!offer || offer.player !== viewer || curtainFor !== null || b.spectator) return null;
    const key = `${state.turn}:${offer.startId}:${offer.actions.length}`;
    if (loopDismissed === key) return null;
    const run = () => dispatch({ type: "repeatLoop", player: viewer, times: loopTimes });
    return (
      <div className="loop-bar">
        <span>
          🔁 Boucle détectée{offer.label ? ` (${offer.label})` : ""} : tu es revenu à la même situation après {offer.actions.length} action{offer.actions.length > 1 ? "s" : ""}. La répéter
        </span>
        <input
          type="number"
          min={1}
          max={MAX_LOOP_REPEAT}
          value={loopTimes}
          style={{ width: 60 }}
          onChange={(e) => setLoopTimes(Math.max(1, Math.min(MAX_LOOP_REPEAT, parseInt(e.target.value, 10) || 1)))}
          onKeyDown={(e) => e.key === "Enter" && run()}
        />
        <span>fois</span>
        <button className="primary" onClick={run}>
          Répéter
        </button>
        <button onClick={() => setLoopDismissed(key)}>Ignorer</button>
      </div>
    );
  };
  return loopBar;
}

/** Cartes à modes « un ou plusieurs » : une case à cocher par mode (la réponse reste l'index de la combinaison). */
function ModeChecklist({ prompt, checks, masks, onValidate }: { prompt: string; checks: string[]; masks: number[]; onValidate: (mode: number) => void }) {
  const [mask, setMask] = useState<number>(masks[0] ?? 1);
  const idx = masks.indexOf(mask);
  return (
    <div className="action-bar mode-checklist">
      <span>{prompt}</span>
      {checks.map((label, k) => (
        <label key={k} className="mode-check">
          <input type="checkbox" checked={(mask & (1 << k)) !== 0} onChange={() => setMask(mask ^ (1 << k))} /> {label}
        </label>
      ))}
      <button className="primary" disabled={idx < 0} onClick={() => onValidate(idx)}>
        Valider
      </button>
    </div>
  );
}

/** Choix dans une très longue liste (noms de cartes, types de créature) : un champ de recherche filtre les boutons. */
function ModeSearch({ prompt, modes, onPick }: { prompt: string; modes: string[]; onPick: (mode: number) => void }) {
  const [text, setText] = useState("");
  const q = text.trim().toLowerCase();
  const shown = modes.map((m, i) => ({ m, i })).filter(({ m }) => !q || m.toLowerCase().includes(q)).slice(0, 40);
  return (
    <div className="action-bar">
      <span>{prompt}</span>
      <input autoFocus value={text} placeholder="Rechercher…" onChange={(e) => setText(e.target.value)} />
      {shown.map(({ m, i }) => (
        <button key={i} className={i === 0 && !q ? "primary" : ""} onClick={() => onPick(i)}>
          {m}
        </button>
      ))}
      {!shown.length && <span>Aucun résultat.</span>}
    </div>
  );
}
