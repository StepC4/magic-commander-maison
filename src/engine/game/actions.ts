// Moteur : application des actions des joueurs (applyAction ne modifie jamais l'état reçu : il renvoie un nouvel état).
import { clonePlain } from "../clone.ts";
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { rememberDb } from "../cards/urdragon.ts";
import { setOpsDb, setResolver } from "../ops.ts";
import { setPainterColor, setContinuousGlobals, isLand, cardData, abilitiesLost, isCreature, isSliverCard } from "../characteristics.ts";
import { trackLoop, MAX_LOOP_REPEAT, shiftIds, isQuiet } from "../loop.ts";
import { processEvents, flushTriggers } from "../events.ts";
import { log, moveCard, playerName, livingPlayers, changeLife, addCounters, drawCards, shuffle, knownTokens, createToken } from "../ops.ts";
import { isTwoHeaded, sameTeam, teamOf } from "../teams.ts";
import type { GameState, CardInstance, StackItem, Action } from "../types.ts";
import { RuleError, MANA_NAMES } from "./setup.ts";
import { handlePending } from "./pending.ts";
import { advanceStep, nextPriority } from "./turns.ts";
import { playLand, tapForMana } from "./lands.ts";
import { setCopyDb, resolveTop, castSpell } from "./stack.ts";
import { findAlt } from "./costs.ts";
import { activatedAbilities, activateAbility } from "./abilities.ts";
import { checkStateBased, removePlayerCards, afterPlayerLeft } from "./stateBased.ts";

// ───────────────────────── Actions ─────────────────────────

/** Painter's Servant : la couleur choisie s'ajoute à toutes les cartes. */
export function updatePainter(state: GameState, db?: CardDb) {
  const painter = state.battlefield.map((i) => state.cards[i]).find((c) => c?.name === "Painter's Servant" && c.chosenColor && !c.suppressed);
  setPainterColor(painter?.chosenColor ?? null);
  // Leyline of the Guildpact : les permanents non-terrains de son contrôleur sont de toutes les couleurs.
  const leylines = new Set(state.battlefield.map((i) => state.cards[i]).filter((c) => c?.name === "Leyline of the Guildpact" && !c.suppressed).map((c) => c.controller));
  // Purphoros : pas une créature tant que la dévotion au rouge de son contrôleur est inférieure à cinq.
  const gods = new Set<string>();
  if (db) {
    for (const iid of state.battlefield) {
      const g = state.cards[iid];
      const iroas = g?.name === "Iroas, God of Victory";
      const phenax = g?.name === "Phenax, God of Deception";
      const thassa = g?.name === "Thassa, Deep-Dwelling";
      const heliod = g?.name === "Heliod, Sun-Crowned";
      const xenagos = g?.name === "Xenagos, God of Revels";
      const athreos = g?.name === "Athreos, God of Passage";
      if (!g || (g.name !== "Purphoros, God of the Forge" && !iroas && !phenax && !thassa && !heliod && !xenagos && !athreos) || g.suppressed) continue;
      // Dévotion : symboles de mana de la couleur dans le coût des permanents (Iroas : rouge et blanc ; Phenax : bleu et noir).
      const symbol = xenagos ? /\{[^}]*[RG][^}]*\}/g : athreos ? /\{[^}]*[WB][^}]*\}/g : iroas ? /\{[^}]*[RW][^}]*\}/g : phenax ? /\{[^}]*[UB][^}]*\}/g : thassa ? /\{[^}]*U[^}]*\}/g : heliod ? /\{[^}]*W[^}]*\}/g : /\{[^}]*R[^}]*\}/g;
      const devotion = state.battlefield
        .map((i) => state.cards[i])
        .filter((c) => c && c.controller === g.controller)
        .reduce((n, c) => n + ((c.copied?.manaCost ?? c.token?.manaCost ?? lookupCard(db, c.name)?.manaCost ?? "").match(symbol)?.length ?? 0), 0);
      if (devotion < (iroas || phenax || xenagos || athreos ? 7 : 5)) gods.add(iid);
    }
  }
  setContinuousGlobals(leylines, gods);
}

/** Carte modale double face dont la face arrière est un terrain (Hydroelectric Laboratory, Boulderloft Pathway). */
export function landBack(db: CardDb, inst: CardInstance): boolean {
  const card = inst.token ?? lookupCard(db, inst.name);
  return !!card && card.layout === "modal_dfc" && !!card.faces?.[1]?.typeLine.includes("Land");
}

/** Faces jouables comme terrain : false = face avant, true = face arrière (les deux pour les Pathways). */
export function landFaces(db: CardDb, inst: CardInstance): boolean[] {
  const out: boolean[] = [];
  if (isLand(cardData(db, inst))) out.push(false);
  if (landBack(db, inst)) out.push(true);
  return out;
}

/** Le sort ou la capacité ne peut pas être contrecarré(e) (Destiny Spinner, Hexing Squelcher, Spider-Punk, Root Sliver). */
export function cantBeCountered(db: CardDb, state: GameState, item: StackItem): boolean {
  const live = (name: string, ctrl?: number) => state.battlefield.some((i) => state.cards[i]?.name === name && (ctrl === undefined || state.cards[i].controller === ctrl) && !abilitiesLost(db, state, state.cards[i]));
  if (item.data?.uncounterable) return true; // Overmaster, Mistrise Village
  if (live("Spider-Punk")) return true;
  if (!item.ability && live("Chimil, the Inner Sun", item.controller)) return true;
  const spell = item.iid && !item.ability ? state.cards[item.iid] : undefined;
  if (!spell) return false;
  const card = cardData(db, spell);
  if (/^This spell can't be countered\./m.test(card.oracleText)) return true;
  if (isCreature(card) && live("Prowling Serpopard", item.controller)) return true;
  if (card.name === "Banefire" && item.x >= 5) return true;
  if (live("Hexing Squelcher", item.controller)) return true;
  if (live("Destiny Spinner", item.controller) && (isCreature(card) || card.typeLine.includes("Enchantment"))) return true;
  if (isSliverCard(card) && live("Root Sliver")) return true;
  if (isCreature(card) && live("Rhythm of the Wild", item.controller)) return true;
  return false;
}

/** Contrecarre un sort ou une capacité de la pile (s'il peut l'être). */
export function counterItem(db: CardDb, state: GameState, item: StackItem): boolean {
  if (!state.stack.includes(item)) return false;
  if (cantBeCountered(db, state, item)) {
    log(state, `${item.label} ne peut pas être contrecarré.`);
    return false;
  }
  state.stack = state.stack.filter((s) => s !== item);
  const spell = item.iid && !item.ability ? state.cards[item.iid] : undefined;
  // Flashback : la carte est exilée même contrecarrée (l'évasion, elle, va au cimetière).
  const alt = spell?.castMode ? findAlt(db, cardData(db, spell), spell.castMode) : undefined;
  if (spell && spell.zone === "stack") moveCard(state, spell.iid, alt?.fromGraveyard && !alt.escape && !alt.retrace ? "exile" : "graveyard");
  log(state, `${item.label} est contrecarré.`);
  return true;
}

export function applyAction(db: CardDb, prev: GameState, action: Action): GameState {
  if (action.type === "repeatLoop") return repeatLoop(db, prev, action.player, action.times);
  const next = applyCore(db, prev, action);
  trackLoop(prev, next, action, (iid) => next.cards[iid]?.name ?? prev.cards[iid]?.name, (iid, ability) => {
    const inst = next.cards[iid];
    return !!inst && !!activatedAbilities(db, next, inst)[ability]?.oncePerTurn;
  });
  return next;
}

/** Rejoue `times` fois la boucle détectée ; s'arrête proprement dès qu'un tour de boucle échoue. */
function repeatLoop(db: CardDb, prev: GameState, player: number, times: number): GameState {
  const offer = prev.loopOffer;
  if (!offer || offer.player !== player) throw new RuleError("Aucune boucle à répéter.");
  const n = Math.max(1, Math.min(MAX_LOOP_REPEAT, Math.floor(times) || 1));
  let s = prev;
  let done = 0;
  let stop: string | undefined;
  for (let k = 0; k < n; k++) {
    const offset = s.nextId - offer.startId;
    try {
      let t = s;
      for (const a of offer.actions) t = applyCore(db, t, shiftIds(a, offer.startId, offset));
      // Le tour de boucle qui fait gagner la partie compte (la partie est finie, rien n'est plus « au calme »).
      if (t.winner === null && (!isQuiet(t) || t.priority !== player)) throw new RuleError("la boucle ne revient plus à la même situation");
      s = t;
      done++;
    } catch (e) {
      stop = e instanceof Error ? e.message : String(e);
      break;
    }
    if (s.winner !== null) break;
  }
  if (!done) throw new RuleError(`Impossible de répéter la boucle : ${stop}`);
  const out = s === prev ? structuredClone(prev) : s;
  // Le journal garde un seul tour de boucle détaillé (le premier joué à la main) et un résumé.
  // Les joueurs éliminés pendant la répétition restent dans le journal.
  const outcome = out.log.slice(prev.log.length).filter((l) => / perd la partie| gagne la partie/.test(l.text));
  out.log = out.log.slice(0, prev.log.length);
  log(out, `${playerName(out, player)} répète la boucle ${done} fois${offer.label ? ` (${offer.label})` : ""}${stop ? ` : arrêt après ${done} fois (${stop})` : ""}.`);
  out.log.push(...outcome);
  // On reste au même point de la boucle : on peut la répéter encore.
  out.loopWatch = undefined;
  out.loopOffer = out.winner === null ? offer : undefined;
  return out;
}

function applyCore(db: CardDb, prev: GameState, action: Action): GameState {
  const state: GameState = clonePlain(prev);
  rememberDb(db);
  setOpsDb(db);
  setCopyDb(db);
  updatePainter(state, db);
  if (state.winner !== null || state.step === "gameOver") throw new RuleError("La partie est terminée.");
  const p = state.players[action.player];
  if (!p || p.lost) throw new RuleError("Ce joueur n'est plus dans la partie.");

  if (manualAction(db, state, action)) {
    settle(db, state);
    return state;
  }

  if (state.pending) {
    if (state.pending.player !== action.player) throw new RuleError(`On attend ${playerName(state, state.pending.player)}.`);
    handlePending(db, state, action);
    if (!state.pending && state.queue.length) state.pending = state.queue.shift()!;
    settle(db, state);
    return state;
  }

  // Troll à deux têtes : une équipe reçoit la priorité ensemble (810.5) ; le coéquipier de celui qui l'a peut agir à sa place.
  if (state.priority !== action.player && isTwoHeaded(state) && sameTeam(state, state.priority, action.player) && action.type !== "pass") state.priority = action.player;
  if (state.priority !== action.player) throw new RuleError(`Ce n'est pas à ${p.name} d'agir.`);
  // Il a repris la main (bouton « Répondre à la prochaine occasion ») : c'est fait.
  if (state.stopNext?.includes(action.player)) {
    state.stopNext = state.stopNext.filter((x) => x !== action.player);
    if (!state.stopNext.length) delete state.stopNext;
  }

  switch (action.type) {
    case "pass":
      state.passes++;
      if (state.passes >= livingPlayers(state).length) {
        state.passes = 0;
        if (state.stack.length) {
          setResolver(state.stack[state.stack.length - 1].controller);
          try {
            resolveTop(db, state);
          } finally {
            setResolver(undefined);
          }
        }
        else advanceStep(db, state);
      } else {
        state.priority = nextPriority(state, state.priority);
      }
      settle(db, state);
      return state;
    case "playLand":
      playLand(db, state, action.player, action.iid, action.back);
      break;
    case "tapForMana":
      tapForMana(db, state, action.player, action.iid, action.color, action.mix);
      settle(db, state);
      return state;
    case "cast":
      state.payingCost = true;
      castSpell(db, state, action.player, action.iid, action.x ?? 0, action.targets ?? [], action.mode, action.costChoices, action.phyLife);
      delete state.payingCost;
      break;
    case "activate":
      state.payingCost = true;
      activateAbility(db, state, action);
      delete state.payingCost;
      break;
    default:
      throw new RuleError("Action impossible maintenant.");
  }
  state.passes = 0;
  settle(db, state);
  return state;
}

/** Après chaque action : actions basées sur l'état, déclenchements, choix en file. */
function settle(db: CardDb, state: GameState) {
  for (let i = 0; i < 50; i++) {
    checkStateBased(db, state);
    processEvents(db, state);
    if (!state.pending && state.queue.length) state.pending = state.queue.shift()!;
    if (state.pending || state.winner !== null) return;
    if (!state.triggers.length && !state.events.length) return;
    flushTriggers(db, state);
  }
}

function manualAction(db: CardDb, state: GameState, action: Action): boolean {
  const p = state.players[action.player];
  switch (action.type) {
    case "passUntilMyTurn": {
      const list = (state.passUntilTurn ?? []).filter((x) => x !== p.id);
      if (action.on) list.push(p.id);
      state.passUntilTurn = list.length ? list : undefined;
      log(state, action.on ? `${p.name} passe tout jusqu'à son prochain tour.` : `${p.name} reprend la main.`);
      return true;
    }
    case "orderTriggersOption": {
      const list = (state.orderTriggers ?? []).filter((x) => x !== p.id);
      if (action.on) list.push(p.id);
      state.orderTriggers = list.length ? list : undefined;
      log(state, action.on ? `${p.name} choisira l'ordre de ses déclenchements.` : `${p.name} laisse le logiciel ordonner ses déclenchements.`);
      return true;
    }
    case "stopAtNext": {
      const list = (state.stopNext ?? []).filter((x) => x !== p.id);
      if (action.on) list.push(p.id);
      state.stopNext = list.length ? list : undefined;
      if (action.on) log(state, `${p.name} demande la main à sa prochaine priorité pour répondre.`);
      return true;
    }
    case "concede":
      log(state, `${p.name} abandonne.`);
      // Troll à deux têtes : si un joueur abandonne, son équipe perd (810.8b).
      for (const id of teamOf(state, p.id)) {
        if (state.players[id].lost) continue;
        state.players[id].lost = true;
        if (id !== p.id) log(state, `${state.players[id].name} perd la partie avec son coéquipier.`);
        removePlayerCards(state, id);
        afterPlayerLeft(db, state, id);
      }
      checkStateBased(db, state);
      return true;
    case "manualLife":
      changeLife(state, action.target, action.delta);
      log(state, `${p.name} ajuste la vie de ${playerName(state, action.target)} (${action.delta > 0 ? "+" : ""}${action.delta}).`, true);
      return true;
    case "manualMove": {
      const inst = getCard(state, action.iid);
      const labels = {
        hand: "dans la main",
        battlefield: "sur le champ de bataille",
        graveyard: "au cimetière",
        exile: "en exil",
        "library-top": "au-dessus de la bibliothèque",
        "library-bottom": "au-dessous de la bibliothèque",
        command: "dans la zone de commandement",
      } as const;
      const from = inst.zone;
      if (from === "stack") {
        state.stack = state.stack.filter((s) => s.iid !== inst.iid);
        inst.zone = "hand";
        state.players[inst.owner].hand.push(inst.iid);
      }
      if (action.to === "library-top" || action.to === "library-bottom") moveCard(state, inst.iid, "library", action.to === "library-top" ? "top" : "bottom");
      else moveCard(state, inst.iid, action.to);
      if (action.to === "battlefield" && state.cards[inst.iid]) state.cards[inst.iid].sick = isCreature(cardData(db, inst));
      const hidden = from === "library" || from === "hand";
      const name = hidden && action.to !== "battlefield" && action.to !== "graveyard" && action.to !== "exile" ? "une carte" : inst.name;
      log(state, `${p.name} met ${name} ${labels[action.to]}.`, true);
      return true;
    }
    case "manualCounter": {
      const inst = getCard(state, action.iid);
      if (!Number.isFinite(action.delta) || action.delta === 0) throw new RuleError("Nombre de marqueurs invalide.");
      const before = inst.counters[action.counter] ?? 0;
      addCounters(state, inst.iid, action.counter, Math.trunc(action.delta), true);
      const moved = Math.abs((state.cards[inst.iid]?.counters[action.counter] ?? 0) - before) || Math.abs(Math.trunc(action.delta));
      log(state, `${p.name} ${action.delta > 0 ? "ajoute" : "retire"} ${moved > 1 ? `${moved} marqueurs` : "un marqueur"} ${action.counter} ${action.delta > 0 ? "sur" : "de"} ${inst.name}.`, true);
      return true;
    }
    case "manualTap": {
      const inst = getCard(state, action.iid);
      inst.tapped = !inst.tapped;
      log(state, `${p.name} ${inst.tapped ? "engage" : "dégage"} ${inst.name}.`, true);
      return true;
    }
    case "manualDraw":
      drawCards(state, p.id, 1);
      log(state, `${p.name} pioche une carte.`, true);
      return true;
    case "manualShuffle":
      shuffle(state, p.library);
      log(state, `${p.name} mélange sa bibliothèque.`, true);
      return true;
    case "manualToken": {
      const tok = knownTokens(state).find((t) => t.key === action.key);
      if (!tok) throw new RuleError("Jeton inconnu.");
      const n = Math.max(1, Math.min(20, action.count ?? 1));
      createToken(state, action.controller, structuredClone(tok.def), n, true);
      log(state, `${p.name} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${tok.label}${action.controller !== p.id ? ` pour ${playerName(state, action.controller)}` : ""}.`, true);
      return true;
    }
    case "manualCopy": {
      const inst = getCard(state, action.iid);
      const card = structuredClone(cardData(db, { ...inst, animated: undefined }));
      // La copie est un jeton : sans coût de mana à payer, mais avec la même valeur de mana.
      const def = { ...card, layout: card.layout === "token" ? "token" : "copy" };
      const n = Math.max(1, Math.min(20, action.count ?? 1));
      for (const tok of createToken(state, action.controller, def, n, true)) {
        if (state.cards[tok]) state.cards[tok].sick = isCreature(cardData(db, state.cards[tok]));
      }
      log(state, `${p.name} crée ${n > 1 ? `${n} jetons copies` : "un jeton copie"} de ${inst.name}${action.controller !== p.id ? ` pour ${playerName(state, action.controller)}` : ""}.`, true);
      return true;
    }
    case "manualControl": {
      const inst = getCard(state, action.iid);
      if (inst.zone !== "battlefield") throw new RuleError("Seul un permanent peut changer de contrôleur.");
      if (!state.players[action.to] || state.players[action.to].lost) throw new RuleError("Joueur introuvable.");
      inst.controller = action.to;
      inst.sick = true;
      log(state, `${p.name} donne le contrôle de ${inst.name} à ${playerName(state, action.to)}.`, true);
      return true;
    }
    case "manualMana": {
      const amount = Math.trunc(action.amount);
      if (!(amount > 0) || amount > 1000) throw new RuleError("Quantité de mana invalide.");
      const target = state.players[action.target];
      if (!target || target.lost) throw new RuleError("Joueur introuvable.");
      target.manaPool[action.color] += amount;
      log(state, `${p.name} ajoute ${amount} mana ${MANA_NAMES[action.color]} à la réserve${action.target !== p.id ? ` de ${target.name}` : ""}.`, true);
      return true;
    }
    case "manualHeal": {
      const inst = getCard(state, action.iid);
      inst.damage = 0;
      inst.deathtouched = false;
      log(state, `${p.name} retire les blessures de ${inst.name}.`, true);
      return true;
    }
  }
  return false;
}

export function getCard(state: GameState, iid: string): CardInstance {
  const inst = state.cards[iid];
  if (!inst) throw new RuleError("Carte introuvable.");
  return inst;
}
