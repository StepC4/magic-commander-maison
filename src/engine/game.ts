// Cœur du moteur : création de la partie et application des actions des joueurs.
// applyAction ne modifie jamais l'état reçu : il renvoie un nouvel état.
import { lookupCard, type Card, type CardDb } from "../shared/cards.ts";
import { STARTING_LIFE, type Format } from "../shared/deckValidation.ts";
import "./compile.ts";
import "./cards/index.ts";
import { rememberDb } from "./cards/urdragon.ts";
import { laezels, loyaltyGain, setOpsDb, setResolver, vorinclexScale } from "./ops.ts";
import { choiceHandler, costOf, defineChoice, emblemAbility, scriptFor, type ActivatedAbility, type AltCost, type EffectCtx, type TriggeredAbility } from "./cardScripts.ts";
import {
  isRingBearer,
  abilitiesLost,
  battlefieldOf,
  canBlock,
  isMoonLand,
  isForest,
  setPainterColor,
  setContinuousGlobals,
  cardData,
  cardHasType,
  grantsFor,
  isSliverCard,
  subtypes,
  hasFlash,
  hasCreatureType,
  hasKeyword,
  isCreature,
  isInstant,
  isSorcery,
  isArtifact,
  isEnchantment,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  power,
  protectedFrom,
  toughness,
  combatAmount,
  ignoresDefender,
  rhonasHeld,
  addedLandTypes,
  withStaticScope,
} from "./characteristics.ts";
import { ask as askChoice, finishSearch } from "./effects.ts";
import { isQuiet, MAX_LOOP_REPEAT, shiftIds, trackLoop } from "./loop.ts";
import { abilityByKey, abilityOf, emit, flushTriggers, processEvents, pushTrigger } from "./events.ts";
import { emptyPool, manaAbilities, parseCost, payCost, poolTotal, type ManaAbility, type ParsedCost } from "./mana.ts";
import { addCounters, canBeSacrificed, changeLife, createToken, dealDamage, gainLife, knownTokens, lifeLocked, payLife, regenerate, describeTarget, drawCards, livingPlayers, log, moveCard, nextPlayer, playerName, moveSacrificed, random, sacrifice, shuffle } from "./ops.ts";
import { isValidTarget, possibleTargets } from "./targets.ts";
import { activeTeam, hasPriority, isActive, isOpponent, isTwoHeaded, sameTeam, teamName, teamOf, TWO_HEADED_LIFE, TWO_HEADED_POISON } from "./teams.ts";
import type { TargetSpec } from "./targets.ts";
import type { Action, Attack, CardInstance, GameState, ManaColor, Pending, PlayerSetup, RestrictedMana, StackItem, Step, Target } from "./types.ts";

const MANA_NAMES: Record<ManaColor, string> = { W: "blanc", U: "bleu", B: "noir", R: "rouge", G: "vert", C: "incolore" };

export class RuleError extends Error {}

const STEP_ORDER: Step[] = [
  "untap",
  "upkeep",
  "draw",
  "main1",
  "beginCombat",
  "declareAttackers",
  "declareBlockers",
  "firstStrikeDamage",
  "combatDamage",
  "endCombat",
  "main2",
  "end",
  "cleanup",
];

// ───────────────────────── Création ─────────────────────────

export function newInstance(iid: string, name: string, owner: number, zone: CardInstance["zone"], commander: boolean): CardInstance {
  return {
    iid,
    name,
    owner,
    controller: owner,
    zone,
    tapped: false,
    sick: false,
    damage: 0,
    deathtouched: false,
    counters: {},
    boost: [0, 0],
    isCommander: commander,
    isToken: false,
    grants: [],
    activations: {},
  };
}

export function createGame(db: CardDb, setups: PlayerSetup[], format: Format, seed = Date.now()): GameState {
  if (setups.length < 2 || setups.length > 4) throw new RuleError("Une partie se joue de 2 à 4 joueurs.");
  // Troll à deux têtes : deux équipes de deux (champ `team` de chaque siège).
  const twoHeaded = setups.some((x) => x.team !== undefined);
  const teams = [0, 1].map((t) => setups.flatMap((x, id) => (x.team === t ? [id] : [])));
  if (twoHeaded && (setups.length !== 4 || teams.some((t) => t.length !== 2))) throw new RuleError("Le Troll à deux têtes se joue à 4 : deux équipes de deux joueurs.");
  const state: GameState = {
    format,
    seed,
    rng: seed >>> 0,
    players: [],
    cards: {},
    battlefield: [],
    stack: [],
    turn: 0,
    activePlayer: 0,
    step: "mulligan",
    priority: 0,
    passes: 0,
    combat: null,
    pending: null,
    log: [],
    winner: null,
    nextId: 1,
    triggers: [],
    queue: [],
    events: [],
    phased: [],
  };

  setups.forEach((setup, id) => {
    state.players.push({
      id,
      name: setup.name,
      life: twoHeaded ? TWO_HEADED_LIFE : STARTING_LIFE[format],
      poison: 0,
      library: [],
      hand: [],
      graveyard: [],
      exile: [],
      command: [],
      manaPool: emptyPool(),
      lost: false,
      commanderDamage: {},
      commanderCasts: {},
      mulligans: 0,
      kept: false,
      drewFromEmpty: false,
      landsPlayed: 0,
      extraLands: 0,
      spellsCast: 0,
      restricted: [],
    });
    const add = (name: string, commander: boolean) => {
      const card = lookupCard(db, name);
      if (!card) throw new RuleError(`Carte inconnue : ${name}`);
      const iid = `c${state.nextId++}`;
      state.cards[iid] = newInstance(iid, card.name, id, commander ? "command" : "library", commander);
      (commander ? state.players[id].command : state.players[id].library).push(iid);
    };
    for (const c of setup.deck.commanders) add(c, true);
    for (const e of setup.deck.cards) for (let i = 0; i < e.count; i++) add(e.name, false);
  });

  const ai = setups.flatMap((setup, id) => (setup.ai ? [id] : []));
  if (ai.length) state.ai = ai;
  if (twoHeaded) state.teams = teams;
  // Troll à deux têtes : on tire l'équipe qui commence ; son premier joueur est le joueur actif « principal ».
  state.activePlayer = twoHeaded ? teams[random(state) < 0.5 ? 0 : 1][0] : Math.floor(random(state) * state.players.length);
  for (const p of state.players) {
    shuffle(state, p.library);
    drawCards(state, p.id, 7);
  }
  state.events = [];
  if (twoHeaded) log(state, `Troll à deux têtes : ${teamName(state, teams[0][0])} contre ${teamName(state, teams[1][0])} (${TWO_HEADED_LIFE} points de vie par équipe).`);
  log(state, `${twoHeaded ? teamName(state, state.activePlayer) : playerName(state, state.activePlayer)} commence${twoHeaded ? "nt" : ""}.`);
  state.pending = { kind: "mulligan", player: state.activePlayer };
  state.priority = state.activePlayer;
  return state;
}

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
      if (!g || (g.name !== "Purphoros, God of the Forge" && !iroas && !phenax) || g.suppressed) continue;
      // Dévotion : symboles de mana de la couleur dans le coût des permanents (Iroas : rouge et blanc ; Phenax : bleu et noir).
      const symbol = iroas ? /\{[^}]*[RW][^}]*\}/g : phenax ? /\{[^}]*[UB][^}]*\}/g : /\{[^}]*R[^}]*\}/g;
      const devotion = state.battlefield
        .map((i) => state.cards[i])
        .filter((c) => c && c.controller === g.controller)
        .reduce((n, c) => n + ((c.copied?.manaCost ?? c.token?.manaCost ?? lookupCard(db, c.name)?.manaCost ?? "").match(symbol)?.length ?? 0), 0);
      if (devotion < (iroas || phenax ? 7 : 5)) gods.add(iid);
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
  if (live("Spider-Punk")) return true;
  const spell = item.iid && !item.ability ? state.cards[item.iid] : undefined;
  if (!spell) return false;
  const card = cardData(db, spell);
  if (/^This spell can't be countered\./m.test(card.oracleText)) return true;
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
  if (spell && spell.zone === "stack") moveCard(state, spell.iid, "graveyard");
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
  const state: GameState = structuredClone(prev);
  rememberDb(db);
  setOpsDb(db);
  opsDbForCopy = db;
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
      castSpell(db, state, action.player, action.iid, action.x ?? 0, action.targets ?? [], action.mode, action.costChoices);
      break;
    case "activate":
      activateAbility(db, state, action);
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
      const [tok] = createToken(state, action.controller, def, 1, true);
      if (tok && state.cards[tok]) state.cards[tok].sick = isCreature(cardData(db, state.cards[tok]));
      log(state, `${p.name} crée un jeton copie de ${inst.name}${action.controller !== p.id ? ` pour ${playerName(state, action.controller)}` : ""}.`, true);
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

function getCard(state: GameState, iid: string): CardInstance {
  const inst = state.cards[iid];
  if (!inst) throw new RuleError("Carte introuvable.");
  return inst;
}

// ───────────────────────── Choix en attente ─────────────────────────

function handlePending(db: CardDb, state: GameState, action: Action) {
  const pending = state.pending!;
  const p = state.players[action.player];

  switch (pending.kind) {
    case "mulligan":
      if (action.type === "mulligan") {
        for (const iid of [...p.hand]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        drawCards(state, p.id, 7);
        state.events = [];
        p.mulligans++;
        log(state, `${p.name} fait un mulligan.`);
        return;
      }
      if (action.type === "keep") {
        const toBottom = Math.max(0, p.mulligans - 1); // le premier mulligan est gratuit
        if (toBottom > 0) {
          state.pending = { kind: "bottom", player: p.id, count: toBottom };
          return;
        }
        keepHand(db, state, p.id);
        return;
      }
      break;
    case "bottom":
      if (action.type === "bottom") {
        if (action.iids.length !== pending.count || action.iids.some((i) => !p.hand.includes(i))) {
          throw new RuleError(`Choisis ${pending.count} carte(s) de ta main.`);
        }
        for (const iid of action.iids) moveCard(state, iid, "library", "bottom");
        keepHand(db, state, p.id);
        return;
      }
      break;
    case "declareAttackers":
      if (action.type === "declareAttackers") {
        declareAttackers(db, state, p.id, action.attacks);
        return;
      }
      break;
    case "declareBlockers":
      if (action.type === "declareBlockers") {
        declareBlockers(db, state, p.id, action.blocks);
        return;
      }
      break;
    case "discard":
      if (action.type === "discard") {
        if (action.iids.length !== pending.count || action.iids.some((i) => !p.hand.includes(i))) {
          throw new RuleError(`Défausse ${pending.count} carte(s).`);
        }
        for (const iid of action.iids) moveCard(state, iid, "graveyard");
        log(state, `${p.name} se défausse de ${action.iids.map((i) => state.cards[i].name).join(", ")}.`);
        state.pending = null;
        cleanupDiscards(db, state);
        return;
      }
      break;
    case "search":
      if (action.type === "choose") {
        const chosen = action.iids ?? [];
        if (chosen.length < pending.min || chosen.length > pending.max || chosen.some((i) => !pending.options.includes(i))) {
          throw new RuleError(`Choisis entre ${pending.min} et ${pending.max} carte(s).`);
        }
        state.pending = null;
        finishSearch(state, pending, chosen);
        // Les terrains mis sur le champ de bataille suivent leurs règles d'arrivée (shockland, engagé…).
        if (pending.to === "battlefield") for (const iid of chosen) if (state.cards[iid]?.zone === "battlefield") applyEtbRules(db, state, iid, 0, !!pending.tapped);
        return;
      }
      break;
    case "spellTargets":
      if (action.type === "choose") {
        const inst = getCard(state, pending.iid);
        const specs = scriptFor(db, cardData(db, inst)).spell?.targets ?? [];
        const targets = action.targets ?? [];
        if (targets.length !== specs.length) throw new RuleError("Choisis les cibles.");
        specs.forEach((spec, i) => {
          if (!isValidTarget(state, db, spec, targets[i], pending.player, inst.iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
        });
        state.pending = null;
        putOnStack(db, state, pending.player, inst, 0, targets, undefined, " sans payer son coût");
        return;
      }
      break;
    case "triggerTargets":
      if (action.type === "choose") {
        const ability = abilityOf(db, state, pending.item);
        const targets = action.targets ?? [];
        if (!ability?.targets || targets.length !== ability.targets.length) throw new RuleError("Choisis les cibles.");
        ability.targets.forEach((spec, i) => {
          if (!isValidTarget(state, db, spec, targets[i], pending.item.controller, pending.item.source)) throw new RuleError(`Cible invalide : ${spec.label}`);
        });
        state.pending = null;
        pushTrigger(state, { ...pending.item, targets, label: `${pending.item.label} → ${targets.map((t) => describeTarget(state, t)).join(", ")}` });
        flushTriggers(db, state);
        return;
      }
      break;
    case "yesNo":
    case "chooseMode":
    case "choosePermanents":
      if (action.type === "choose") {
        const handler = choiceHandler(pending.key);
        if (!handler) throw new RuleError("Choix inconnu.");
        if (pending.kind === "choosePermanents") {
          const n = action.iids?.length ?? 0;
          if (n < pending.min || n > pending.max || (action.iids ?? []).some((i) => !pending.options.includes(i))) {
            throw new RuleError(`Choisis entre ${pending.min} et ${pending.max} carte(s).`);
          }
        }
        state.pending = null;
        handler(db, state, p.id, { yes: action.yes, mode: action.mode, iids: action.iids }, pending.data);
        return;
      }
      break;
  }
  throw new RuleError("Il faut d'abord terminer le choix en cours.");
}

function keepHand(db: CardDb, state: GameState, player: number) {
  const p = state.players[player];
  p.kept = true;
  log(state, `${p.name} garde sa main (${p.hand.length} cartes).`);
  const n = state.players.length;
  let next: (typeof state.players)[number] | undefined;
  for (let i = 1; i <= n && !next; i++) {
    const q = state.players[(player + i) % n];
    if (!q.kept && !q.lost) next = q;
  }
  if (next) {
    state.pending = { kind: "mulligan", player: next.id };
    return;
  }
  state.pending = null;
  state.events = [];
  state.turn = 1;
  beginTurn(db, state);
  // Gemstone Caverns : un joueur qui ne commence pas peut le mettre en jeu depuis sa main de départ.
  for (const q of state.players) {
    const gem = !isActive(state, q.id) ? q.hand.find((i) => state.cards[i].name === "Gemstone Caverns") : undefined;
    if (gem) askYesNo(state, q.id, "Gemstone Caverns : le mettre sur le champ de bataille avec un marqueur de chance (en exilant une carte de ta main) ?", "gemstone", { iid: gem });
    // Leyline : un joueur peut commencer la partie avec elle sur le champ de bataille.
    for (const ley of q.hand.filter((i) => /^If this card is in your opening hand, you may begin the game with it on the battlefield\./m.test(cardData(db, state.cards[i]).oracleText))) {
      askYesNo(state, q.id, `${state.cards[ley].name} : commencer la partie avec elle sur le champ de bataille ?`, "leylineStart", { iid: ley });
    }
  }
}

// ───────────────────────── Tours et étapes ─────────────────────────

/** Thousand-Year Elixir : les capacités des créatures s'activent comme si elles avaient la célérité. */
function elixir(state: GameState, player: number): boolean {
  return state.battlefield.some((i) => state.cards[i]?.name === "Thousand-Year Elixir" && state.cards[i].controller === player && !state.cards[i].suppressed);
}

/** Le joueur qui prend les décisions de `player` en ce moment (Mindslaver), ou lui-même. */
export function decider(state: GameState, player: number): number {
  const m = state.mindslaver;
  return m && m.turn === state.turn && m.target === player ? m.by : player;
}

/** Métal vivant (Blitzwing) : pendant le tour de son contrôleur, ce véhicule est aussi une créature (jusqu'au nettoyage). */
export function livingMetal(db: CardDb, state: GameState, inst: CardInstance) {
  if (inst.zone !== "battlefield" || !isActive(state, inst.controller) || inst.animated) return;
  const card = cardData(db, inst);
  if (!/^Living metal/m.test(card.oracleText) || !card.typeLine.includes("Vehicle") || abilitiesLost(db, state, inst)) return;
  inst.animated = { power: parseInt(card.power ?? "0", 10) || 0, toughness: parseInt(card.toughness ?? "0", 10) || 0, type: card.typeLine.split(" — ")[1] ?? "", keywords: [], artifact: true };
}

/** Début du tour d'un joueur actif : fin des effets « jusqu'à votre prochain tour », compteurs du tour. */
function beginPlayerTurn(state: GameState, pid: number) {
  const p = state.players[pid];
  // Mindslaver : le tour du joueur visé commence sous le contrôle de l'autre ; il prend fin au tour suivant.
  if (state.mindslaver?.turn !== undefined && state.mindslaver.turn < state.turn) delete state.mindslaver;
  // Cruel Entertainment : contrôle du prochain tour d'un joueur (le plus récent l'emporte, comme Mindslaver).
  const cruel = state.turnControls?.filter((c) => c.target === p.id) ?? [];
  if (cruel.length) {
    if (state.mindslaver && state.mindslaver.turn === undefined && state.mindslaver.target !== p.id) (state.turnControls ??= []).push({ by: state.mindslaver.by, target: state.mindslaver.target });
    state.turnControls = state.turnControls!.filter((c) => c.target !== p.id);
    if (!state.turnControls.length) delete state.turnControls;
    const last = cruel[cruel.length - 1];
    if (!state.players[last.by]?.lost) state.mindslaver = { by: last.by, target: p.id };
  }
  if (state.mindslaver && state.mindslaver.turn === undefined && state.mindslaver.target === p.id) {
    state.mindslaver.turn = state.turn;
    log(state, `${state.players[state.mindslaver.by].name} contrôle ${p.name} pendant ce tour (Mindslaver).`);
  }
  if (p.protectedUntilNextTurn || p.ringProtection) {
    p.protectedUntilNextTurn = false;
    p.ringProtection = false;
    log(state, `La protection de ${p.name} prend fin.`);
  }
  if (state.passUntilTurn?.includes(p.id)) {
    state.passUntilTurn = state.passUntilTurn.filter((x) => x !== p.id);
    if (!state.passUntilTurn.length) delete state.passUntilTurn;
    log(state, `${p.name} reprend la main : c'est son tour.`);
  }
  p.landsPlayed = 0;
  p.extraLands = 0;
  p.attackedLastTurn = [];
  // Fin des effets « jusqu'à votre prochain tour » (provocation, défense talismanique de l'Undercity).
  for (const inst of Object.values(state.cards)) {
    if (inst.goadedBy === p.id && !inst.goadForever) delete inst.goadedBy;
    if (inst.lasting?.until === p.id) delete inst.lasting;
    // Karn, the Great Creator : l'artefact animé « jusqu'à ton prochain tour » redevient normal.
    if (inst.animated?.untilTurnOf === p.id) delete inst.animated;
  }
  for (const q of state.players) if (q.noncreatureLock === p.id) delete q.noncreatureLock;
  // Maximum Carnage : l'effet « jusqu'à votre prochain tour » prend fin.
  if (state.carnage?.includes(p.id)) {
    state.carnage = state.carnage.filter((x) => x !== p.id);
    if (!state.carnage.length) delete state.carnage;
  }
  // Orzhov Advokist : l'interdiction d'attaquer prend fin au prochain tour de son contrôleur.
  if (state.attackBans) {
    state.attackBans = state.attackBans.filter((b) => b.defender !== p.id);
    if (!state.attackBans.length) delete state.attackBans;
  }
}

function beginTurn(db: CardDb, state: GameState) {
  state.diedThisTurn = 0;
  // Troll à deux têtes : les deux joueurs de l'équipe active commencent leur tour ensemble (810.4).
  for (const pid of activeTeam(state)) beginPlayerTurn(state, pid);
  for (const q of state.players) q.spellsCast = 0;
  for (const q of state.players) q.drawnThisTurn = 0;
  for (const inst of Object.values(state.cards)) inst.activations = {};
  log(state, `— Tour ${state.turn} : ${isTwoHeaded(state) ? teamName(state, state.activePlayer) : state.players[state.activePlayer].name} —`);
  // Métal vivant : pendant le tour de son contrôleur, le véhicule est aussi une créature.
  for (const pid of activeTeam(state)) for (const inst of battlefieldOf(state, pid)) livingMetal(db, state, inst);
  enterStep(db, state, "untap");
}

/** Electro, Assaulting Battery ; Ashling, Flame Dancer : « vous ne perdez pas le mana rouge non dépensé ». */
export function keepsRedMana(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => ["Electro, Assaulting Battery", "Ashling, Flame Dancer"].includes(cardData(db, i).name) && !abilitiesLost(db, state, i));
}

function enterStep(db: CardDb, state: GameState, step: Step) {
  state.step = step;
  state.passes = 0;
  state.priority = state.activePlayer;
  const inCombat = ["declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"].includes(step);
  for (const p of state.players) {
    // Electro, Ashling : le mana rouge non dépensé reste dans la réserve. Maîtrise du feu : jusqu'à la fin du combat.
    const keepRed = keepsRedMana(db, state, p.id);
    const red = keepRed ? p.manaPool.R : inCombat ? Math.min(p.manaPool.R, p.combatMana ?? 0) : 0;
    const redRestricted = keepRed ? p.restricted.filter((r) => r.color === "R") : [];
    if (!inCombat) p.combatMana = 0;
    else p.combatMana = Math.min(p.combatMana ?? 0, red);
    p.manaPool = emptyPool();
    p.manaPool.R = red;
    p.snowPool = {};
    p.restricted = redRestricted;
    p.ancestry = 0;
    p.treasureMana = 0;
    p.hasteMana = false;
  }
  const active = state.players[state.activePlayer];

  switch (step) {
    case "untap":
      for (const active of activeTeam(state).map((id) => state.players[id])) {
        // Les permanents hors phase reviennent avant le dégagement.
        for (const iid of [...state.phased]) {
          if (state.cards[iid]?.controller !== active.id) continue;
          state.phased.splice(state.phased.indexOf(iid), 1);
          state.battlefield.push(iid);
        }
        // Winter Orb (dégagé) : un seul terrain se dégage. Static Orb (dégagé) : deux permanents au plus.
        const orb = (name: string) => state.battlefield.some((i) => state.cards[i] && cardData(db, state.cards[i]).name === name && !state.cards[i].tapped && !abilitiesLost(db, state, state.cards[i]));
        const winterOrb = orb("Winter Orb");
        const staticOrb = orb("Static Orb");
        // Back to Basics : les terrains non-base ne se dégagent pas pendant l'étape de dégagement de leur contrôleur.
        const backToBasics = state.battlefield.some((i) => state.cards[i] && cardData(db, state.cards[i]).name === "Back to Basics" && !abilitiesLost(db, state, state.cards[i]));
        const intruderAlarm = state.battlefield.some((i) => state.cards[i]?.name === "Intruder Alarm" && !abilitiesLost(db, state, state.cards[i]));
        /** Permanents engagés qui se dégageraient (le joueur choisit lesquels si un Orb limite le nombre). */
        const toUntap: CardInstance[] = [];
        for (const inst of battlefieldOf(state, active.id)) {
          inst.sick = false;
          if (intruderAlarm && isCreature(cardData(db, inst))) continue; // Intruder Alarm : les créatures ne se dégagent pas
          if (backToBasics && inst.tapped && isLand(cardData(db, inst)) && !cardData(db, inst).typeLine.includes("Basic")) continue;
          if (/doesn't untap during your untap step/i.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst)) continue;
          // Dance of the Dead : la créature enchantée ne se dégage pas.
          if (isCreature(cardData(db, inst)) && state.battlefield.some((i) => state.cards[i]?.name === "Dance of the Dead" && state.cards[i].attachedTo === inst.iid && !state.cards[i].suppressed)) continue;
          if (inst.frozen) {
            delete inst.frozen; // Frostwalk Bastion
            continue;
          }
          // Meekstone : les créatures de force 3 ou plus ne se dégagent pas.
          if (isCreature(cardData(db, inst)) && power(db, state, inst) >= 3 && state.battlefield.some((i) => state.cards[i]?.name === "Meekstone" && !abilitiesLost(db, state, state.cards[i]))) continue;
          // Vedalken Shackles : son contrôleur choisit de le dégager ou non tant qu'il garde une créature.
          if (inst.name === "Vedalken Shackles" && inst.tapped && state.battlefield.some((i) => state.cards[i]?.heldBy === inst.iid)) {
            const held = state.battlefield.filter((i) => state.cards[i]?.heldBy === inst.iid).map((i) => state.cards[i].name);
            askYesNo(state, active.id, `Dégager Vedalken Shackles ? Si oui, tu perds le contrôle de ${held.join(", ")}.`, "shacklesUntap", { iid: inst.iid });
            continue;
          }
          if (inst.exerted) {
            delete inst.exerted; // épuisé : ne se dégage pas cette fois
            continue;
          }
          if (inst.tapped && (inst.counters.stun ?? 0) > 0) {
            inst.counters.stun--; // marqueur d'étourdissement retiré à la place
            continue;
          }
          if (inst.tapped) toUntap.push(inst);
        }
        const lands = toUntap.filter((i) => isLand(cardData(db, i)));
        const max = staticOrb ? 2 : Infinity;
        const maxLands = winterOrb ? 1 : Infinity;
        if (toUntap.length <= max && lands.length <= maxLands) untapNow(state, toUntap.map((i) => i.iid), active.id);
        else if (!staticOrb) {
          // Winter Orb seul : tout se dégage sauf les terrains, dont un seul, choisi par le joueur.
          untapNow(state, toUntap.filter((i) => !lands.includes(i)).map((i) => i.iid), active.id);
          askUntap(state, active.id, lands.map((i) => i.iid), 1, 0, "Winter Orb : quel terrain dégager ?");
        } else {
          const n = Math.min(max, toUntap.length - Math.max(0, lands.length - maxLands));
          const why = winterOrb ? "Static Orb et Winter Orb : choisis deux permanents à dégager (un seul terrain au plus)." : "Static Orb : choisis deux permanents à dégager.";
          askUntap(state, active.id, toUntap.map((i) => i.iid), n, winterOrb ? 1 : n, why);
        }
      }
      // Seedborn Muse : les permanents de son contrôleur se dégagent pendant l'étape de dégagement des autres.
      // Bender's Waterskin : se dégage pendant l'étape de dégagement des autres joueurs.
      for (const q of state.players) {
        if (isActive(state, q.id) || q.lost) continue;
        const muse = battlefieldOf(state, q.id).some((i) => i.name === "Seedborn Muse" && !abilitiesLost(db, state, i));
        // Unwinding Clock : les artefacts de son contrôleur se dégagent pendant l'étape de dégagement des autres joueurs.
        const clock = battlefieldOf(state, q.id).some((i) => i.name === "Unwinding Clock" && !abilitiesLost(db, state, i));
        for (const inst of battlefieldOf(state, q.id)) {
          if (!inst.tapped) continue;
          // Victory Chimes : « Untap this artifact during each other player's untap step. »
          const own = (inst.name === "Bender's Waterskin" || /^Untap this artifact during each other player's untap step\.$/m.test(cardData(db, inst).oracleText)) && !abilitiesLost(db, state, inst);
          if (muse || own || (clock && isArtifact(cardData(db, inst)))) {
            inst.tapped = false;
            state.events.push({ kind: "untapped", iid: inst.iid, player: q.id });
          }
        }
      }
      return enterStep(db, state, "upkeep");
    case "upkeep":
      // Effets retardés « au début du prochain entretien » (Arcane Denial).
      for (const d of state.upkeepDelayed?.splice(0) ?? []) choiceHandler(d.key)?.(db, state, d.controller, {}, d.data);
      for (const active of activeTeam(state).map((id) => state.players[id])) {
        state.events.push({ kind: "upkeep", player: active.id });
        // Suspension : on retire un marqueur de temps ; au dernier, la carte est lancée sans payer son coût (avec la célérité).
        for (const iid of [...active.exile]) {
          const c = state.cards[iid];
          if (c?.suspendedBy !== active.id || !(c.counters.time > 0)) continue;
          c.counters.time--;
          log(state, `${c.name} : un marqueur de temps retiré (${c.counters.time} restant${c.counters.time > 1 ? "s" : ""}).`);
          if (c.counters.time > 0) continue;
          delete c.suspendedBy;
          if (castWithoutPaying(db, state, active.id, iid)) {
            const item = state.stack.find((x) => x.iid === iid);
            if (item && isCreature(cardData(db, c))) item.data = { ...item.data, haste: true };
          }
        }
      }
      return;
    case "draw": {
      // En duel et en Troll à deux têtes (810.6), le joueur ou l'équipe qui commence ne pioche pas à son premier tour.
      const skip = state.turn === 1 && (state.players.length === 2 || isTwoHeaded(state));
      for (const id of activeTeam(state)) {
        if (!skip) drawCards(state, id, 1);
        state.events.push({ kind: "drawStep", player: id });
      }
      return;
    }
    case "main1":
      for (const id of activeTeam(state)) {
        mainPhaseMana(state, id);
        state.events.push({ kind: "mainPhase", player: id });
        // Sagas : un marqueur de savoir après la pioche.
        for (const inst of battlefieldOf(state, id)) {
          if (!scriptFor(db, cardData(db, inst)).etb.saga) continue;
          addCounters(state, inst.iid, "lore", 1);
          state.events.push({ kind: "lore", iid: inst.iid, player: id, amount: inst.counters.lore });
        }
      }
      return;
    case "main2":
      for (const id of activeTeam(state)) mainPhaseMana(state, id);
      return;
    case "beginCombat":
      state.combat = { attacks: [], blocks: [], blockersDeclared: [], attackersDeclared: false, struckFirst: [] };
      // Maximum Carnage : chaque créature attaque à chaque combat si elle le peut, un autre joueur que celui qui l'a lancé.
      for (const who of state.carnage ?? []) {
        if (state.players[who]?.lost) continue;
        for (const id of activeTeam(state)) for (const inst of battlefieldOf(state, id)) if (inst.goadedBy === undefined && isCreature(cardData(db, inst))) inst.goadedBy = who;
      }
      for (const id of activeTeam(state)) state.events.push({ kind: "beginCombat", player: id });
      return;
    case "declareAttackers":
      // Troll à deux têtes : chaque joueur actif déclare ses propres attaquants, l'un après l'autre.
      state.pending = { kind: "declareAttackers", player: active.id };
      return;
    case "declareBlockers": {
      const defenders = defendersToAsk(state);
      if (defenders.length) state.pending = { kind: "declareBlockers", player: defenders[0] };
      return;
    }
    case "firstStrikeDamage": {
      const combat = state.combat!;
      const anyFirst = [...combat.attacks.map((a) => a.attacker), ...combat.blocks.map((b) => b.blocker)].some((iid) => {
        const inst = state.cards[iid];
        return inst?.zone === "battlefield" && (hasKeyword(db, state, inst, "First strike") || hasKeyword(db, state, inst, "Double strike"));
      });
      if (!anyFirst) return enterStep(db, state, "combatDamage");
      combatDamage(db, state, true);
      return;
    }
    case "combatDamage":
      combatDamage(db, state, false);
      return;
    case "endCombat":
      // L'Anneau (niveau 3) : les créatures qui ont bloqué le porteur sont sacrifiées à la fin du combat.
      for (const iid of [...state.battlefield]) {
        const inst = state.cards[iid];
        if (!inst?.grants.includes("SacrificeAtEndOfCombat")) continue;
        inst.grants = inst.grants.filter((g) => g !== "SacrificeAtEndOfCombat");
        if (!canBeSacrificed(inst)) continue;
        log(state, `${playerName(state, inst.controller)} sacrifie ${inst.name} (il a bloqué le porteur de l'Anneau).`);
        moveCard(state, iid, "graveyard");
      }
      // Wall of Junk : retourne dans la main de son propriétaire à la fin du combat.
      for (const iid of [...state.battlefield]) {
        const inst = state.cards[iid];
        if (!inst?.grants.includes("ReturnAtEndOfCombat")) continue;
        moveCard(state, iid, "hand");
        log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
      }
      return;
    case "end":
      for (const inst of state.battlefield.map((i) => state.cards[i])) {
        if (inst?.sacrificeAtEnd) {
          log(state, `${inst.name} est sacrifié à la fin du tour.`);
          moveCard(state, inst.iid, "graveyard");
        }
      }
      // Effets retardés « au début de la prochaine étape de fin ».
      for (const d of state.delayed?.splice(0) ?? []) choiceHandler(d.key)?.(db, state, d.controller, {}, d.data);
      for (const id of activeTeam(state)) state.events.push({ kind: "endStep", player: id });
      // Le monarque pioche une carte au début de son étape de fin.
      if (state.monarch !== undefined && isActive(state, state.monarch) && !state.players[state.monarch].lost) {
        drawCards(state, state.monarch, 1);
        log(state, `${playerName(state, state.monarch)} est le monarque : il pioche une carte.`);
      }
      return;
    case "cleanup":
      return cleanupDiscards(db, state);
  }
}

/** Nettoyage : chaque joueur actif se défausse jusqu'à sa taille maximale de main, puis le tour se termine. */
function cleanupDiscards(db: CardDb, state: GameState) {
  for (const id of activeTeam(state)) {
    const active = state.players[id];
    const noMax =
      battlefieldOf(state, active.id).some((i) => /^You have no maximum hand size\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i)) ||
      // Folio of Fancies : les joueurs n'ont pas de taille maximale de main.
      state.battlefield.some((iid) => state.cards[iid] && /^Players have no maximum hand size\.$/m.test(cardData(db, state.cards[iid]).oracleText) && !abilitiesLost(db, state, state.cards[iid]));
    // Twenty-Toed Toad : taille maximale de main de vingt cartes.
    const maxHand = battlefieldOf(state, active.id).some((i) => /^Your maximum hand size is twenty\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i)) ? 20 : 7;
    const excess = noMax ? 0 : active.hand.length - maxHand;
    if (excess > 0) {
      state.pending = { kind: "discard", player: active.id, count: excess };
      return;
    }
  }
  return finishCleanup(db, state);
}

function finishCleanup(db: CardDb, state: GameState) {
  // Necromancy lancé hors du rythme d'un rituel : son contrôleur la sacrifie au début de l'étape de nettoyage.
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (!inst?.sacrificeAtCleanup) continue;
    delete inst.sacrificeAtCleanup;
    log(state, `${inst.name} est sacrifié au début de l'étape de nettoyage.`);
    sacrifice(state, iid);
  }
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    inst.damage = 0;
    inst.deathtouched = false;
    inst.boost = [0, 0];
    delete inst.baseXY;
    // Hall of Echoes, Shifting Woodland : la copie prend fin (avant d'effacer les effets du tour).
    if (inst.grants.includes("CopyUntilEndOfTurn")) delete inst.copied;
    inst.grants = [];
    inst.regen = 0;
    delete inst.prevent;
    delete inst.mustAttack;
    if (!inst.animated?.lasting) delete inst.animated;
    delete inst.exileIfDies;
    delete inst.cantAttack;
  }
  for (const p of state.players) delete p.prevent;
  // Contrôle pris « jusqu'à la fin du tour » : le permanent revient.
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    if (inst?.eotControl === undefined) continue;
    inst.controller = inst.eotControl;
    delete inst.eotControl;
    inst.sick = true;
    log(state, `${inst.name} revient sous le contrôle de ${playerName(state, inst.controller)}.`);
  }
  // Cartes jouables « ce tour-ci » : la permission prend fin.
  for (const inst of Object.values(state.cards)) if (inst.playable?.until !== undefined && inst.playable.until <= state.turn) delete inst.playable;
  state.combat = null;
  // Tour supplémentaire (Capture of Jingzhou) : le même joueur rejoue.
  const extra = state.extraTurns?.shift();
  if (extra !== undefined && !state.players[extra]?.lost) {
    state.activePlayer = extra;
    log(state, `${state.players[extra].name} joue un tour supplémentaire.`);
  } else state.activePlayer = nextTurnPlayer(state, state.activePlayer);
  state.turn++;
  beginTurn(db, state);
}

/** Joueur suivant pour la priorité ; en Troll à deux têtes, le coéquipier d'abord, puis l'autre équipe. */
function nextPriority(state: GameState, from: number): number {
  if (!isTwoHeaded(state)) return nextPlayer(state, from);
  const order = [...activeTeam(state), ...state.players.filter((p) => !p.lost && !isActive(state, p.id)).map((p) => p.id)];
  const i = order.indexOf(from);
  return order[(i + 1) % order.length] ?? nextPlayer(state, from);
}

/** Joueur qui joue le tour suivant ; en Troll à deux têtes, le premier joueur encore en jeu de l'équipe suivante. */
function nextTurnPlayer(state: GameState, from: number): number {
  if (!isTwoHeaded(state)) return nextPlayer(state, from);
  let id = nextPlayer(state, from);
  for (let i = 0; i < state.players.length && sameTeam(state, id, from); i++) id = nextPlayer(state, id);
  return teamOf(state, id).find((p) => !state.players[p].lost) ?? id;
}

function advanceStep(db: CardDb, state: GameState) {
  let i = STEP_ORDER.indexOf(state.step) + 1;
  if (state.step === "declareAttackers" && !state.combat?.attacks.length) i = STEP_ORDER.indexOf("endCombat");
  // Stonehorn Dignitary : le joueur passe sa prochaine phase de combat.
  const active = state.players[state.activePlayer];
  if (state.step === "main1" && (active.skipCombat ?? 0) > 0) {
    active.skipCombat!--;
    log(state, `${active.name} passe sa phase de combat.`);
    i = STEP_ORDER.indexOf("main2");
  }
  enterStep(db, state, STEP_ORDER[i]);
}

/** Mana Drain : le mana incolore promis arrive au début de la prochaine phase principale du joueur. */
function mainPhaseMana(state: GameState, player: number) {
  const due = (state.mainPhaseMana ?? []).filter((m) => m.player === player);
  if (!due.length) return;
  state.mainPhaseMana = state.mainPhaseMana!.filter((m) => m.player !== player);
  const n = due.reduce((a, m) => a + m.n, 0);
  state.players[player].manaPool.C += n;
  log(state, `${playerName(state, player)} ajoute ${n} mana incolore (Mana Drain).`);
}

/** Dégage ces permanents (étape de dégagement). */
function untapNow(state: GameState, iids: string[], player: number) {
  let n = 0;
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst?.tapped) continue;
    inst.tapped = false;
    n++;
    state.events.push({ kind: "untapped", iid, player });
  }
  if (n > 0) state.events.push({ kind: "untapStep", player, amount: n });
}

/** Static Orb / Winter Orb : le joueur actif choisit les permanents qui se dégagent. */
function askUntap(state: GameState, player: number, options: string[], n: number, maxLands: number, prompt: string) {
  const p: Pending = { kind: "choosePermanents", player, prompt, options, min: n, max: n, key: "orbUntap", data: { maxLands } };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

defineChoice("orbUntap", (db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  const maxLands = data.maxLands as number;
  if (maxLands && chosen.filter((i) => isLand(cardData(db, state.cards[i]))).length > maxLands) throw new RuleError("Winter Orb : un seul terrain peut se dégager.");
  untapNow(state, chosen, player);
  log(state, `${playerName(state, player)} dégage ${chosen.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
});

function defendersToAsk(state: GameState): number[] {
  const combat = state.combat!;
  // Troll à deux têtes : chaque joueur de l'équipe attaquée peut bloquer, même les créatures qui attaquent son coéquipier.
  const attacked = [...new Set(combat.attacks.flatMap((a) => (isTwoHeaded(state) ? teamOf(state, a.defender) : [a.defender])))].filter((p) => !state.players[p]?.lost);
  const order: number[] = [];
  let id = state.activePlayer;
  for (let i = 0; i < state.players.length; i++) {
    id = nextPlayer(state, id);
    if (attacked.includes(id) && !combat.blockersDeclared.includes(id) && !order.includes(id)) order.push(id);
  }
  return order;
}

// ───────────────────────── Terrains et mana ─────────────────────────

export function isSorcerySpeed(state: GameState, player: number): boolean {
  return isActive(state, player) && (state.step === "main1" || state.step === "main2") && state.stack.length === 0;
}

/** Règles d'arrivée sur le champ de bataille (engagé, shockland, marqueurs). */
export function applyEtbRules(db: CardDb, state: GameState, iid: string, x: number, forcedTapped = false) {
  const inst = state.cards[iid];
  if (isMoonLand(db, state, inst)) return; // Magus of the Moon : plus aucune capacité
  const rules = scriptFor(db, cardData(db, inst)).etb;
  if (rules.saga) {
    // Lecture anticipée : on choisit le chapitre de départ.
    if (cardData(db, inst).keywords.includes("Read Ahead")) {
      const modes = Array.from({ length: rules.saga }, (_, i) => `Chapitre ${"I".repeat(i + 1).replace("IIII", "IV")}`);
      const p: Pending = { kind: "chooseMode", player: inst.controller, prompt: `Lecture anticipée : par quel chapitre commencer ${inst.name} ?`, modes, key: "readAhead", data: { iid } };
      if (state.pending) state.queue.push(p);
      else state.pending = p;
    } else {
      addCounters(state, iid, "lore", 1);
      state.events.push({ kind: "lore", iid, player: inst.controller, amount: 1 });
    }
  }
  if (rules.withCounters) for (const [k, n] of Object.entries(rules.withCounters)) addCounters(state, iid, k, n);
  if (rules.counters) {
    const n = rules.counters(db, state, inst, x);
    if (n > 0) addCounters(state, iid, "+1/+1", n);
  }
  if (rules.chooseType) askCreatureType(db, state, inst.controller, `Choisis un type de créature pour ${inst.name}.`, "chooseType", { iid });
  if (forcedTapped) return; // déjà engagé par l'effet qui l'a mis en jeu : rien à choisir
  if (rules.shock) {
    askYesNo(state, inst.controller, `Payer 2 PV pour que ${inst.name} arrive dégagé ?`, "shock", { iid });
    return;
  }
  if (rules.reveal) {
    const types = rules.reveal;
    const shown = state.players[inst.controller].hand.filter((i) => i !== iid && types.some((t) => cardData(db, state.cards[i]).typeLine.includes(t)));
    if (shown.length) askYesNo(state, inst.controller, `${inst.name} : révéler une carte (${types.join(" ou ")}) de ta main pour qu'il arrive dégagé ?`, "revealLand", { iid, shown });
    else {
      inst.tapped = true;
      log(state, `${inst.name} arrive engagé (aucune carte à révéler).`);
    }
    return;
  }
  if (rules.tapped && !(rules.untappedIf && rules.untappedIf(db, state, inst.controller))) inst.tapped = true;
}

defineChoice("revealLand", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  if (answer.yes) {
    const shown = (data.shown as string[]).map((i) => state.cards[i]?.name).filter(Boolean);
    log(state, `${playerName(state, player)} révèle ${shown[0] ?? "une carte"} : ${inst.name} arrive dégagé.`);
  } else {
    inst.tapped = true;
    log(state, `${inst.name} arrive engagé.`);
  }
});

/** Types de créature proposés : ceux des cartes du joueur, les plus fréquents d'abord. */
export function creatureTypesFor(db: CardDb, state: GameState, player: number): string[] {
  const count = new Map<string, number>();
  for (const inst of Object.values(state.cards)) {
    if (inst.owner !== player || inst.isToken) continue;
    const card = cardData(db, inst);
    if (!card.typeLine.includes("Creature") && !card.typeLine.includes("Kindred")) continue;
    for (const t of subtypes(card)) count.set(t, (count.get(t) ?? 0) + (inst.isCommander ? 50 : 1));
  }
  const list = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  for (const t of ["Human", "Elf", "Dragon", "Sliver", "Zombie", "Goblin"]) if (!list.includes(t)) list.push(t);
  return list.slice(0, 8);
}

export function askCreatureType(db: CardDb, state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  const modes = creatureTypesFor(db, state, player);
  const p: Pending = { kind: "chooseMode", player, prompt, modes, key, data: { ...data, modes } };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

export function askYesNo(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  const p: Pending = { kind: "yesNo", player, prompt, key, data };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

/** Nombre de terrains que le joueur peut jouer ce tour-ci (Icetill Explorer, Exploration en ajoutent un ; Azusa deux). */
export function landLimit(db: CardDb, state: GameState, player: number): number {
  let extra = 0;
  for (const i of battlefieldOf(state, player)) {
    if (abilitiesLost(db, state, i)) continue;
    const text = cardData(db, i).oracleText;
    if (/You may play an additional land on each of your turns/.test(text)) extra += 1;
    if (/You may play two additional lands on each of your turns/.test(text)) extra += 2;
  }
  // Rites of Flourishing : chaque joueur peut jouer un terrain supplémentaire pendant chacun de ses tours.
  for (const iid of state.battlefield) {
    const i = state.cards[iid];
    if (i && !abilitiesLost(db, state, i) && /^Each player may play an additional land on each of their turns\.$/m.test(cardData(db, i).oracleText)) extra += 1;
  }
  return 1 + state.players[player].extraLands + extra;
}

/** Cartes d'où le joueur peut jouer un terrain : main, exil, dessus de la bibliothèque, cimetière. */
function landSourceOk(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone === "hand") return inst.owner === player;
  if (inst.zone === "exile") return playableBy(state, player, inst);
  const grants = grantsFor(db, state, inst).filter((g) => g.grantor.controller === player);
  if (inst.zone === "library") return inst.owner === player && state.players[player].library[0] === inst.iid && grants.some((g) => g.st.landFromTop);
  if (inst.zone === "graveyard") return inst.owner === player && grants.some((g) => g.st.landFromGraveyard);
  return false;
}

function playLand(db: CardDb, state: GameState, player: number, iid: string, wantBack?: boolean) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!landSourceOk(db, state, player, inst)) throw new RuleError("Tu ne peux pas jouer ce terrain d'ici.");
  const faces = landFaces(db, inst);
  if (!faces.length) throw new RuleError("Ce n'est pas un terrain.");
  // Face demandée ; sans précision, la face avant si c'est un terrain, sinon la face arrière.
  const back = wantBack === undefined ? !faces.includes(false) : wantBack;
  if (!faces.includes(back)) throw new RuleError(back ? "La face arrière de cette carte n'est pas un terrain." : "La face avant de cette carte n'est pas un terrain.");
  if (!isSorcerySpeed(state, player)) throw new RuleError("Un terrain se joue pendant ta phase principale, pile vide.");
  if (p.landsPlayed >= landLimit(db, state, player)) throw new RuleError("Tu as déjà joué tous tes terrains ce tour-ci.");
  moveCard(state, iid, "battlefield");
  state.cards[iid].sick = false;
  state.cards[iid].controller = player;
  p.landsPlayed++;
  state.events.push({ kind: "landPlayed", iid, player });
  if (back) {
    state.cards[iid].backFace = true;
    const name = lookupCard(db, inst.name)?.faces?.[1]?.name ?? inst.name;
    log(state, `${p.name} joue ${name} (face arrière de ${inst.name}).`);
    if (/you may pay 3 life\. If you don't, it enters tapped/.test(cardData(db, state.cards[iid]).oracleText)) {
      askYesNo(state, player, `Payer 3 PV pour que ${name} arrive dégagé ?`, "payLifeUntapped", { iid, life: 3 });
    }
    return;
  }
  const front = lookupCard(db, inst.name)?.faces?.[0]?.name;
  log(state, front && landBack(db, inst) ? `${p.name} joue ${front} (face avant de ${inst.name}).` : `${p.name} joue ${inst.name}.`);
  applyEtbRules(db, state, iid, 0);
}

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];

/** Couleurs de l'identité des commandants d'un joueur. */
export function commanderIdentity(db: CardDb, state: GameState, player: number): ManaColor[] {
  const colors = new Set<ManaColor>();
  for (const inst of Object.values(state.cards)) {
    if (inst.isCommander && inst.owner === player) for (const c of cardData(db, inst).colorIdentity) colors.add(c as ManaColor);
  }
  return WUBRG.filter((c) => colors.has(c));
}

/** Toutes les façons dont ce permanent peut produire du mana en s'engageant. */
export function manaOptions(db: CardDb, state: GameState, inst: CardInstance): ManaAbility[] {
  if (isMoonLand(db, state, inst)) return [{ colors: ["R"], amount: 1 }];
  if (inst.suppressed) return [];
  const card = cardData(db, inst);
  const out: ManaAbility[] = [...manaAbilities(card)];
  // Elsewhere Flask : le terrain est du type de base choisi (il produit seulement ce mana).
  const landType = inst.grants.find((g) => g.startsWith("LandType:"));
  if (landType) {
    const color = ({ Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" } as Record<string, ManaColor>)[landType.slice(9)];
    return color ? [{ colors: [color], amount: 1 }] : out;
  }
  const text = card.faces ? card.faces[0].oracleText : card.oracleText;
  const anyColor = (amount: number, extra: Partial<ManaAbility> = {}) => out.push({ colors: WUBRG, amount, ...extra });
  // Ilysian Caryatid : deux manas d'une couleur si on contrôle une créature de force 4 ou plus.
  if (/^\{T\}: Add one mana of any color\. If you control a creature with power 4 or greater, add two/m.test(text)) {
    anyColor(battlefieldOf(state, inst.controller).some((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4) ? 2 : 1);
  }
  // Kami of Whispered Hopes : X manas d'une couleur, X = sa force.
  if (/^\{T\}: Add X mana of any one color, where X is this creature's power\./m.test(text) && power(db, state, inst) > 0) anyColor(power(db, state, inst));
  // Somberwald Sage : trois manas d'une couleur, pour des sorts de créature.
  if (/^\{T\}: Add three mana of any one color\. Spend this mana only to cast creature spells\./m.test(text)) anyColor(3, { only: "creature" });
  // Lotus Field : trois manas d'une même couleur.
  if (/^\{T\}: Add three mana of any one color\.$/m.test(text)) anyColor(3);
  // Plaza of Heroes.
  if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a legendary spell\./m.test(text)) anyColor(1, { only: "legendary" });
  if (/^\{T\}: Add one mana of any color among legendary permanents you control\./m.test(text)) {
    const colors = new Set<string>();
    for (const i of battlefieldOf(state, inst.controller)) if (isLegendary(cardData(db, i))) cardData(db, i).colors.forEach((x) => colors.add(x));
    if (colors.size) out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
  }
  // Overgrown Battlement : {G} par créature avec le défenseur.
  const perDefender = /^\{T\}: Add \{([WUBRGC])\} for each creature you control with defender\./m.exec(text);
  if (perDefender) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasKeyword(db, state, i, "Defender")).length;
    if (n > 0) out.push({ colors: [perDefender[1] as ManaColor], amount: n });
  }
  // Throne of Eldraine : quatre manas de la couleur choisie, pour des sorts monocolores de cette couleur.
  if (/^\{T\}: Add four mana of the chosen color\. Spend this mana only to cast monocolored spells of that color\./m.test(text) && inst.chosenColor) out.push({ colors: [inst.chosenColor], amount: 4, only: `mono:${inst.chosenColor}` });
  // Coldsteel Heart : la couleur choisie.
  if (/^\{T\}: Add one mana of the chosen color\./m.test(text) && inst.chosenColor) out.push({ colors: [inst.chosenColor], amount: 1 });
  // Jeton Powerstone : {C} qui ne paie pas les sorts non-artefact.
  if (/^\{T\}: Add \{C\}\. This mana can't be spent to cast a nonartifact spell\./m.test(text)) out.splice(0, out.length, { colors: ["C"], amount: 1, only: "powerstone" });
  // Mirrex : un mana de n'importe quelle couleur le tour où il est arrivé.
  if (/^\{T\}: Add one mana of any color\. Activate only if this land entered this turn\./m.test(text) && inst.enteredTurn === state.turn) anyColor(1);
  // Chrome Mox : un mana de l'une des couleurs de la carte exilée.
  if (/^\{T\}: Add one mana of any of the exiled card's colors\./m.test(text)) {
    const colors = new Set<string>();
    for (const l of inst.linked ?? []) if (state.cards[l]?.zone === "exile") cardData(db, state.cards[l]).colors.forEach((c) => colors.add(c));
    if (colors.size) out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
  }
  // Saprazzan Skerry : {U}{U} en retirant un marqueur d'épuisement.
  if (/^\{T\}, Remove a depletion counter from this land: Add \{U\}\{U\}\./m.test(text) && (inst.counters.depletion ?? 0) > 0) out.push({ colors: ["U"], amount: 2, depletion: true });
  // Everflowing Chalice : {C} par marqueur de charge.
  if (/^\{T\}: Add \{C\} for each charge counter on this artifact\./m.test(text) && (inst.counters.charge ?? 0) > 0) out.push({ colors: ["C"], amount: inst.counters.charge });
  // Spire of Industry.
  if (/^\{T\}, Pay 1 life: Add one mana of any color\. Activate only if you control an artifact\./m.test(text) && battlefieldOf(state, inst.controller).some((i) => isArtifact(cardData(db, i)))) anyColor(1, { life: 1 });
  // Terrains « prospères » : la couleur choisie en arrivant.
  if (/^\{T\}: Add \{[WUBRG]\} or one mana of the chosen color\./m.test(text)) {
    const own = /^\{T\}: Add \{([WUBRG])\}/m.exec(text)![1] as ManaColor;
    out.push({ colors: inst.chosenColor ? [own, inst.chosenColor] : [own], amount: 1 });
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^\{T\}: Add one mana of any color in your commander's color identity\./.test(line)) {
      out.push({ colors: commanderIdentity(db, state, inst.controller), amount: 1 });
    } else if (/^\{T\}: Add one mana of any color that a land an opponent controls could produce\./.test(line)) {
      const colors = new Set<ManaColor>();
      for (const other of state.battlefield.map((i) => state.cards[i])) {
        if (!other || other.controller === inst.controller || !isLand(cardData(db, other))) continue;
        const t = cardData(db, other).oracleText;
        if (/Add one mana of any color/.test(t)) WUBRG.forEach((c) => colors.add(c));
        for (const a of manaAbilities(cardData(db, other))) a.colors.forEach((c) => c !== "C" && colors.add(c));
      }
      out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
    } else if (/^\{T\}: Add X mana in any combination of colors, where X is the number of creatures you control with defender\./.test(line)) {
      // Axebane Guardian : X mana répartis comme on veut entre les couleurs.
      const x = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasKeyword(db, state, i, "Defender")).length;
      if (x > 0) out.push({ colors: WUBRG, amount: x, combo: true });
    } else if (/^\{T\}, Pay 1 life: Add one mana of any color\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, life: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a Sliver spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "sliver" });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell of the chosen type/.test(line) && inst.chosenType) {
      out.push({ colors: WUBRG, amount: 1, only: `type:${inst.chosenType}` });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast an? (\w+) creature spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: `type:${/cast an? (\w+) creature spell/.exec(line)![1]}` });
    } else if (/^Metalcraft — \{T\}: Add one mana of any color\./.test(line)) {
      if (battlefieldOf(state, inst.controller).filter((i) => isArtifact(cardData(db, i))).length >= 3) out.push({ colors: WUBRG, amount: 1 });
    } else if (/^\{T\}: Add one mana of any color among legendary creatures and planeswalkers you control\./.test(line)) {
      const colors = new Set<string>();
      for (const i of battlefieldOf(state, inst.controller)) {
        const c = cardData(db, i);
        if (isLegendary(c) && (isCreature(c) || isPlaneswalker(c))) c.colors.forEach((x) => colors.add(x));
      }
      out.push({ colors: WUBRG.filter((c) => colors.has(c)), amount: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell\.$/.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "creature" });
    } else if (/^\{T\}, Pay 1 life: Add \{([WUBRG])\} or \{([WUBRG])\}\.$/.test(line)) {
      const m = /\{([WUBRG])\} or \{([WUBRG])\}/.exec(line)!;
      out.push({ colors: [m[1] as ManaColor, m[2] as ManaColor], amount: 1, life: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a legendary spell/.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "legendary" });
    } else if (/^Ferocious — \{T\}: Add \{G\}\{G\}\{G\}\{G\}\./.test(line)) {
      if (battlefieldOf(state, inst.controller).some((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4)) out.push({ colors: ["G"], amount: 4 });
    } else if (/^\{T\}: Add \{C\}\. If Gemstone Caverns has a luck counter/.test(line) && (inst.counters.luck ?? 0) > 0) {
      out.splice(0, out.length, { colors: WUBRG, amount: 1 });
    } else if (/^I — This Saga gains "\{T\}: Add \{C\}\."/.test(line) && (inst.counters.lore ?? 0) >= 1) {
      out.push({ colors: ["C"], amount: 1 });
    } else if (/^(?:\{T\}, )?Sacrifice this (artifact|token): Add one mana of any color\./.test(line)) {
      // Trésor (deux mana d'une même couleur avec Goldspan Dragon).
      const goldspan = battlefieldOf(state, inst.controller).some((i) => i.name === "Goldspan Dragon" && !abilitiesLost(db, state, i));
      out.push({ colors: WUBRG, amount: goldspan && cardData(db, inst).typeLine.includes("Treasure") ? 2 : 1, sacrifice: true });
    }
  }
  if (inst.zone === "battlefield" && grantsFor(db, state, inst).some((g) => g.st.manaAny)) out.push({ colors: WUBRG, amount: 1 });
  // Verge : la seconde couleur seulement si l'on contrôle un terrain de l'un des deux types.
  const verge = /^\{T\}: Add \{([WUBRG])\}\. Activate only if you control an? (\w+) or an? (\w+)\./m.exec(text);
  if (verge) {
    const ok = battlefieldOf(state, inst.controller).some((o) => {
      const t = cardData(db, o).typeLine;
      const added = addedLandTypes(db, state, o);
      return t.includes("Land") && [verge[2], verge[3]].some((x) => t.includes(x) || added.includes(x));
    });
    if (ok) out.push({ colors: [verge[1] as ManaColor], amount: 1 });
  }
  // Tainted Isle, Tainted Peak : deux couleurs seulement si l'on contrôle un terrain de ce type.
  const tainted = /^\{T\}: Add \{([WUBRG])\} or \{([WUBRG])\}\. Activate only if you control an? (Plains|Island|Swamp|Mountain|Forest)\./m.exec(text);
  if (tainted) {
    const ok = battlefieldOf(state, inst.controller).some((o) => {
      const t = cardData(db, o).typeLine;
      return t.includes("Land") && (t.includes(tainted[3]) || addedLandTypes(db, state, o).includes(tainted[3]));
    });
    if (ok) out.push({ colors: [tainted[1] as ManaColor, tainted[2] as ManaColor], amount: 1 });
  }
  // Gyre Sage : {G} par marqueur +1/+1 sur cette créature.
  if (/^\{T\}: Add \{G\} for each \+1\/\+1 counter on this creature\./m.test(text) && (inst.counters["+1/+1"] ?? 0) > 0) out.push({ colors: ["G"], amount: inst.counters["+1/+1"] });
  // Rishkar, Peema Renegade : chaque créature de son contrôleur avec un marqueur a « {T} : Ajoutez {G}. »
  if (
    inst.zone === "battlefield" &&
    isCreature(card) &&
    Object.values(inst.counters).some((n) => n > 0) &&
    battlefieldOf(state, inst.controller).some((r) => cardData(db, r).name === "Rishkar, Peema Renegade" && !abilitiesLost(db, state, r))
  )
    out.push({ colors: ["G"], amount: 1 });
  // The Notary Hobbits : {C} par Halfelin que l'on contrôle.
  if (/^\{T\}: Add \{C\} for each Halfling you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Halfling")).length;
    if (n > 0) out.push({ colors: ["C"], amount: n });
  }
  // Jeton Mélange d'Eldrazi : se sacrifie pour {C} (sans s'engager).
  if (/^Sacrifice this (?:creature|token): Add \{C\}\./m.test(text)) out.push({ colors: ["C"], amount: 1, sacrifice: true });
  // Marvin, Murderous Mimic : les capacités de mana des autres créatures que son contrôleur contrôle.
  if (inst.zone === "battlefield" && card.name === "Marvin, Murderous Mimic") {
    for (const o of battlefieldOf(state, inst.controller)) {
      if (o.iid === inst.iid || o.isToken || !isCreature(cardData(db, o)) || cardData(db, o).name === card.name || abilitiesLost(db, state, o)) continue;
      out.push(...manaOptions(db, state, { ...inst, name: o.name, copied: o.copied, counters: inst.counters }));
    }
  }
  // Elvish Archdruid : {G} par Elfe que l'on contrôle ; Priest of Titania : {G} par Elfe sur le champ de bataille.
  const perElf = /^\{T\}: Add \{G\} for each Elf( you control|) ?(?:on the battlefield)?\./m.exec(text);
  if (perElf && inst.zone === "battlefield") {
    const mine = /^\{T\}: Add \{G\} for each Elf you control\./m.test(text);
    const n = state.battlefield.filter((i) => {
      const o = state.cards[i];
      return !!o && (!mine || o.controller === inst.controller) && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Elf");
    }).length;
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Marwyn, the Nurturer : {G} égal à sa force.
  if (/^\{T\}: Add an amount of \{G\} equal to [\w' ]+'s power\./m.test(text) && inst.zone === "battlefield") {
    const n = power(db, state, inst);
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Gaea's Cradle : {G} par créature que l'on contrôle.
  if (/^\{T\}: Add \{G\} for each creature you control\./m.test(text)) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i))).length;
    if (n > 0) out.push({ colors: ["G"], amount: n });
  }
  // Reflecting Pool : un mana d'un type que produirait un autre terrain que l'on contrôle.
  if (/^\{T\}: Add one mana of any type that a land you control could produce\./m.test(text)) {
    const colors = new Set<ManaColor>();
    for (const o of battlefieldOf(state, inst.controller)) {
      if (o.iid === inst.iid || !isLand(cardData(db, o)) || /any type that a land you control could produce/.test(cardData(db, o).oracleText)) continue;
      for (const a of manaOptions(db, state, o)) a.colors.forEach((c) => colors.add(c));
    }
    const all: ManaColor[] = ["W", "U", "B", "R", "G", "C"];
    // Incubation Druid : trois manas de ce type s'il a un marqueur +1/+1.
    const three = /If this creature has a \+1\/\+1 counter on it, add three mana of that type instead\./.test(text) && (inst.counters["+1/+1"] ?? 0) > 0;
    if (colors.size) out.push({ colors: all.filter((c) => colors.has(c)), amount: three ? 3 : 1 });
  }
  // Urborg, Prismatic Omen, Leyline of the Guildpact : types de terrain de base ajoutés, donc leur mana.
  const BASIC_COLOR: Record<string, ManaColor> = { Plains: "W", Island: "U", Swamp: "B", Mountain: "R", Forest: "G" };
  const added = addedLandTypes(db, state, inst).map((t) => BASIC_COLOR[t]).filter((c) => !out.some((a) => a.colors.includes(c) && !a.only && !a.sacrifice && !a.life));
  if (added.length) out.push({ colors: added, amount: 1 });
  // Yavimaya, Cradle of Growth : chaque terrain est une Forêt, donc produit {G}.
  if (inst.zone === "battlefield" && isLand(card) && !out.some((a) => a.colors.includes("G") && !a.only && !a.sacrifice) && isForest(db, state, inst)) out.push({ colors: ["G"], amount: 1 });
  return out.filter((a) => a.colors.length > 0);
}

/** Le mana réservé `only` peut-il servir à lancer ce sort ? */
export function manaQualifies(db: CardDb, only: string, spell: CardInstance | undefined, abilitySource?: CardInstance): boolean {
  // Powerstone : paie les capacités et les sorts d'artefact.
  if (only === "powerstone") return !spell || isArtifact(cardData(db, spell));
  // Castle Garenbrig : sorts de créature et capacités activées de créatures.
  if (only === "creatureOrAbility") return spell ? isCreature(cardData(db, spell)) : !!abilitySource && isCreature(cardData(db, abilitySource));
  if (!spell) return false;
  const card = cardData(db, spell);
  if (only === "sliver") return isSliverCard(card);
  if (only === "legendary") return isLegendary(card);
  if (only === "creature") return isCreature(card);
  // Jaya Ballard : sorts d'éphémère ou de rituel.
  if (only === "instantSorcery") return isInstant(card) || isSorcery(card);
  // Throne of Eldraine : sorts monocolores de cette couleur.
  if (only.startsWith("mono:")) return card.colors.length === 1 && card.colors[0] === only.slice(5);
  if (only.startsWith("card:")) return spell.iid === only.slice(5);
  if (only.startsWith("type:")) return isCreature(card) && cardHasType(card, only.slice(5));
  return false;
}

/** Phyrexian Revoker : les capacités activées des sources du nom choisi ne peuvent pas être activées. */
export function revoked(db: CardDb, state: GameState, inst: CardInstance, mana = true): boolean {
  if (karnLocked(db, state, inst)) return true;
  const name = cardData(db, inst).name;
  return state.battlefield.some((i) => {
    const r = state.cards[i];
    if (!r || r.chosenName !== name || abilitiesLost(db, state, r)) return false;
    return r.name === "Phyrexian Revoker" || ((r.name === "Pithing Needle" || r.name === "Sorcerous Spyglass") && !mana);
  });
}

/** Karn, the Great Creator : les capacités activées des artefacts de ses adversaires ne peuvent pas être activées. */
export function karnLocked(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !isArtifact(cardData(db, inst))) return false;
  return state.battlefield.some((i) => {
    const k = state.cards[i];
    return !!k && k.controller !== inst.controller && cardData(db, k).name === "Karn, the Great Creator" && !abilitiesLost(db, state, k);
  });
}

/** Badgermole Cub : engager une créature pour du mana ajoute {G}. */
function badgermole(db: CardDb, state: GameState, player: number) {
  const n = battlefieldOf(state, player).filter((i) => i.name === "Badgermole Cub" && !abilitiesLost(db, state, i)).length;
  state.players[player].manaPool.G += n;
}

function tapForMana(db: CardDb, state: GameState, player: number, iid: string, color: ManaColor, mix?: Partial<Record<ManaColor, number>>) {
  const inst = getCard(state, iid);
  if (inst.zone !== "battlefield" || inst.controller !== player) throw new RuleError("Tu ne contrôles pas ce permanent.");
  const card = cardData(db, inst);
  // Mélange d'Eldrazi : « Sacrifice this creature: Add {C} » ne demande ni dégagement ni absence de mal d'invocation.
  const sacOnly = /^Sacrifice this (?:creature|token): Add \{C\}\./m.test(card.oracleText);
  if (inst.tapped && !sacOnly) throw new RuleError(`${inst.name} est déjà engagé.`);
  if (isCreature(card) && inst.sick && !sacOnly && !hasKeyword(db, state, inst, "Haste")) throw new RuleError(`${inst.name} vient d'arriver (mal d'invocation).`);
  if (revoked(db, state, inst)) throw new RuleError(`Les capacités de ${inst.name} ne peuvent pas être activées (Phyrexian Revoker).`);
  // On préfère une capacité sans restriction ni coût en points de vie.
  const ability = manaOptions(db, state, inst)
    .filter((a) => a.colors.includes(color))
    .sort((a, b) => (a.only ? 1 : 0) + (a.life || a.pain ? 2 : 0) + (a.sacrifice ? 4 : 0) - ((b.only ? 1 : 0) + (b.life || b.pain ? 2 : 0) + (b.sacrifice ? 4 : 0)) || b.amount - a.amount)[0];
  if (!ability) throw new RuleError(`${inst.name} ne produit pas ce mana.`);
  const p = state.players[player];
  if (ability.life) {
    if (lifeLocked(state, p.id)) throw new RuleError("Ton total de points de vie ne peut pas changer.");
    payLife(state, p.id, ability.life);
  }
  inst.tapped = true;
  const beforeTap = { ...p.manaPool };
  if (ability.only) {
    const entry = p.restricted.find((r) => r.color === color && r.only === ability.only);
    if (entry) entry.n += ability.amount;
    else p.restricted.push({ color, n: ability.amount, only: ability.only });
  } else if (ability.all) for (const c of ability.all) p.manaPool[c]++;
  else if (ability.combo && mix) {
    // Mélange de couleurs choisi par le joueur (Axebane Guardian).
    const entries = Object.entries(mix) as [ManaColor, number][];
    const total = entries.reduce((n, [, k]) => n + k, 0);
    if (total !== ability.amount || entries.some(([c, k]) => k < 0 || !ability.colors.includes(c))) {
      inst.tapped = false;
      throw new RuleError(`Répartis exactement ${ability.amount} mana.`);
    }
    for (const [c, k] of entries) p.manaPool[c] += k;
  } else p.manaPool[color] += ability.amount;
  // Mana venu d'une source neige (pour {S}).
  if (card.typeLine.includes("Snow"))
    for (const c of Object.keys(p.manaPool) as ManaColor[]) {
      const d = p.manaPool[c] - beforeTap[c];
      if (d > 0) (p.snowPool ??= {})[c] = (p.snowPool[c] ?? 0) + d;
    }
  if (inst.name === "Path of Ancestry") p.ancestry = (p.ancestry ?? 0) + 1;
  state.events.push({ kind: "tapped", iid, player });
  // Mana supplémentaire : Wild Growth, Utopia Sprawl ; The Great Henge fait gagner 2 PV.
  for (const aura of state.battlefield.map((i) => state.cards[i]).filter((a) => a?.attachedTo === iid && !abilitiesLost(db, state, a))) {
    if (aura.name === "Wild Growth") p.manaPool.G++;
    if (aura.name === "Utopia Sprawl" && aura.chosenColor) p.manaPool[aura.chosenColor]++;
  }
  if (inst.name === "The Great Henge" && !abilitiesLost(db, state, inst)) gainLife(state, player, 2);
  // Mana Flare, Heartbeat of Spring : un mana de plus d'un type produit par le terrain (celui que le joueur a demandé).
  if (isLand(card)) {
    const mixed = mix ? (Object.entries(mix) as [ManaColor, number][]).filter(([, k]) => k > 0).map(([c]) => c) : [];
    landManaBonus(db, state, player, mixed.includes(color) || !mixed.length ? color : mixed[0]);
  }
  // Nissa, Who Shakes the World : une Forêt engagée pour du mana donne un {G} de plus.
  if (isForest(db, state, inst)) {
    const nissas = battlefieldOf(state, player).filter((i) => cardData(db, i).name === "Nissa, Who Shakes the World" && !abilitiesLost(db, state, i)).length;
    if (nissas) p.manaPool.G += nissas;
  }
  // Gauntlet of Power : un terrain de base engagé pour le mana de la couleur choisie en donne un de plus.
  if (card.typeLine.includes("Basic") && isLand(card)) {
    const gauntlets = state.battlefield.filter((i) => state.cards[i]?.name === "Gauntlet of Power" && state.cards[i].chosenColor === color && !abilitiesLost(db, state, state.cards[i])).length;
    if (gauntlets) p.manaPool[color] += gauntlets;
  }
  if (isCreature(card)) badgermole(db, state, player);
  // High Tide : chaque Île engagée pour du mana donne {U} de plus (par exemplaire résolu ce tour-ci ; ce mana ne vient pas d'une source neige).
  if (state.highTide?.turn === state.turn && isLand(card) && (card.typeLine.includes("Island") || addedLandTypes(db, state, inst).includes("Island"))) {
    p.manaPool.U += state.highTide.n;
  }
  if (ability.pain) dealDamage(state, db, inst, { kind: "player", player }, ability.pain);
  if (ability.depletion) {
    addCounters(state, iid, "depletion", -1, true);
    if (!(inst.counters.depletion > 0)) {
      log(state, `${inst.name} n'a plus de marqueur d'épuisement : il est sacrifié.`);
      moveCard(state, iid, "graveyard");
    }
  }
  if (ability.sacrifice) {
    if (cardData(db, inst).typeLine.includes("Treasure")) p.treasureMana = (p.treasureMana ?? 0) + ability.amount;
    log(state, `${p.name} sacrifie ${inst.name} pour du mana.`);
    moveSacrificed(state, iid);
  }
}

/** Nombre de Mana Flare / Heartbeat of Spring en jeu (« Whenever a player taps a land for mana… »). */
export function landManaDoublers(db: CardDb, state: GameState): number {
  return state.battlefield.filter((i) => {
    const c = state.cards[i];
    return !!c && !abilitiesLost(db, state, c) && /^Whenever a player taps a land for mana, that player adds one mana of any type that land produced\.$/m.test(cardData(db, c).oracleText);
  }).length;
}

/** Mana Flare, Heartbeat of Spring : le joueur ajoute un mana de ce type par exemplaire. */
export function landManaBonus(db: CardDb, state: GameState, player: number, type: ManaColor) {
  const n = landManaDoublers(db, state);
  if (!n) return;
  state.players[player].manaPool[type] += n;
}

/** Mana Flare avec un terrain qui a produit plusieurs types : le joueur choisit le type du mana ajouté. */
export function askLandManaBonus(db: CardDb, state: GameState, player: number, types: ManaColor[]) {
  if (!types.length || !landManaDoublers(db, state)) return;
  if (types.length === 1) return landManaBonus(db, state, player, types[0]);
  const names: Record<ManaColor, string> = { W: "Blanc", U: "Bleu", B: "Noir", R: "Rouge", G: "Vert", C: "Incolore" };
  askChoice(state, { kind: "chooseMode", player, prompt: "Mana Flare / Heartbeat of Spring : quel type de mana ajouter (un type produit par le terrain) ?", modes: types.map((t) => names[t]), key: "landManaBonus", data: { types } });
}
defineChoice("landManaBonus", (db, state, player, answer, data) => {
  const types = data.types as ManaColor[];
  landManaBonus(db, state, player, types[answer.mode ?? 0] ?? types[0]);
});

// ───────────────────────── Sorts et pile ─────────────────────────

export function commanderTax(state: GameState, inst: CardInstance): number {
  return inst.zone === "command" ? 2 * (state.players[inst.owner].commanderCasts[inst.iid] ?? 0) : 0;
}

/** Réductions de coût (Etherium Sculptor, Animar…) pour ce sort. */
export function costReduction(db: CardDb, state: GameState, player: number, spell: CardInstance): number {
  let n = 0;
  for (const src of state.battlefield.map((i) => state.cards[i])) {
    if (!src || abilitiesLost(db, state, src)) continue;
    for (const r of scriptFor(db, cardData(db, src)).costReductions) {
      if (src.controller === player || r.global) n += r.amount(db, state, src, spell);
    }
  }
  // Éminence : le commandant agit aussi depuis la zone de commandement.
  for (const iid of state.players[player].command) {
    const src = state.cards[iid];
    if (!src || src.iid === spell.iid) continue;
    for (const r of scriptFor(db, cardData(db, src)).costReductions) if (r.eminence) n += r.amount(db, state, src, spell);
  }
  // Saheeli, the Gifted : le prochain sort de ce tour a l'affinité pour les artefacts.
  if (state.players[player].affinityTurn === state.turn) n += battlefieldOf(state, player).filter((i) => isArtifact(cardData(db, i))).length;
  const self = scriptFor(db, cardData(db, spell)).selfReduction;
  if (self) n += self(db, state, player, spell);
  // Academy Loremaster : les sorts de ce joueur coûtent plus cher ce tour-ci.
  const tax = state.players[player].spellTax;
  if (tax && tax.turn === state.turn) n -= tax.n;
  return n;
}

/** Mana coloré retiré du coût (Morophon). */
export function coloredReduction(db: CardDb, state: GameState, player: number, spell: CardInstance): ManaColor[] {
  const out: ManaColor[] = [];
  for (const src of battlefieldOf(state, player)) {
    for (const r of scriptFor(db, cardData(db, src)).costReductions) if (r.colored) out.push(...r.colored(db, state, src, spell));
  }
  return out;
}

/** Mode de lancement d'une carte : ceux de son script, plus « présage » (carte présagée en exil). */
export function findAlt(db: CardDb, card: Card, mode: string | undefined): AltCost | undefined {
  if (!mode) return undefined;
  if (mode === "foretell") return foretellAlt(db, card);
  if (mode === "aluren") return alurenAlt(db, card);
  if (mode === "defiler") return defilerAlt(db, card);
  if (mode === "citadel") return citadelAlt(db, card);
  if ((mode === "yardcast" || mode.startsWith("yardcast:")) && (isInstant(card) || isSorcery(card))) return yardcastAlts(db, card).find((a) => a.key === mode);
  return scriptFor(db, card).spell?.alt?.find((a) => a.key === mode);
}

/**
 * Defiler of Vigor : coût supplémentaire facultatif des sorts de permanent verts (payer 2 PV),
 * qui coûtent alors {G} de moins. Proposé comme un mode de lancement à part.
 */
function defilerAlt(db: CardDb, card: Card): AltCost {
  const base = card.manaCost.split(" // ")[0];
  return { key: "defiler", label: "Defiler of Vigor : payer 2 PV pour {G} de moins", cost: base.replace("{G}", ""), life: 2, targets: scriptFor(db, card).spell?.targets ?? [] };
}

function defilerAlts(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost[] {
  const card = cardData(db, inst);
  if (isLand(card) || !isPermanentCard(card) || !card.colors.includes("G") || !card.manaCost.split(" // ")[0].includes("{G}")) return [];
  const defiler = battlefieldOf(state, player).some((i) => cardData(db, i).name === "Defiler of Vigor" && !abilitiesLost(db, state, i));
  return defiler ? [defilerAlt(db, card)] : [];
}

/** Aluren : lancer une créature de valeur de mana 3 ou moins sans payer son coût de mana, comme si elle avait le flash. */
function alurenAlt(db: CardDb, card: Card): AltCost {
  return { key: "aluren", label: "Aluren : sans payer son coût de mana", cost: "", targets: scriptFor(db, card).spell?.targets ?? [], instant: true };
}

/** Coût de présage : celui écrit sur la carte, sinon son coût de mana réduit de {2} (Ethereal Valkyrie). */
export function foretellAlt(db: CardDb, card: Card): AltCost {
  const own = /Foretell (\{[^ ]+\})/.exec(card.oracleText)?.[1];
  let cost = own;
  if (!cost) {
    const base = card.manaCost.split(" // ")[0];
    const parsed = parseCost(base);
    const generic = Math.max(0, parsed.generic - 2);
    cost = (generic ? `{${generic}}` : "") + base.replace(/\{\d+\}/g, "");
  }
  return { key: "foretell", label: `Présage ${cost}`, cost, targets: scriptFor(db, card).spell?.targets ?? [], instant: false };
}

/** Coût de lancement d'un sort, selon le mode choisi (surcharge…). */
export function spellManaCost(db: CardDb, inst: CardInstance, mode?: string): string {
  if (inst.zone === "exile" && inst.playable?.free && !mode) return ""; // complot : sans payer son coût
  const card = cardData(db, inst);
  const alt = findAlt(db, card, mode);
  return alt ? alt.cost : card.manaCost.split(" // ")[0]; // carte scindée : la première moitié
}

/** Ajustement du mana générique (taxe de commandant, X, réductions). Peut être négatif. */
export function genericAdjustment(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, mode?: string): number {
  const cost = parseCost(spellManaCost(db, inst, mode));
  const adjust = commanderTax(state, inst) + cost.x * x - costReduction(db, state, player, inst);
  if (!trinisphere(db, state)) return adjust;
  // Trinisphere : un sort qui coûterait moins de trois manas coûte trois manas (après les autres modifications).
  const colored = { ...cost.colored };
  for (const c of coloredReduction(db, state, player, inst)) if ((colored[c] ?? 0) > 0) colored[c]!--;
  const fixed = Object.values(colored).reduce((a, b) => a + (b ?? 0), 0) + cost.hybrid.length + cost.phyrexian.length + cost.snow;
  const generic = Math.max(0, cost.generic + adjust);
  if (generic + fixed >= 3) return adjust;
  return generic + (3 - generic - fixed) - cost.generic;
}

/** Trinisphere dégagé sur le champ de bataille (avec ses capacités). */
export function trinisphere(db: CardDb, state: GameState): boolean {
  return state.battlefield.some((i) => {
    const t = state.cards[i];
    return !!t && !t.tapped && cardData(db, t).name === "Trinisphere" && !abilitiesLost(db, state, t);
  });
}

/** La carte est-elle sur le dessus de la bibliothèque, et peut-on la lancer de là (Realmwalker) ? */
export function castableFromTop(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone !== "library" || inst.owner !== player || state.players[player].library[0] !== inst.iid) return false;
  return grantsFor(db, state, inst).some((g) => g.st.castFromTop && g.grantor.controller === player);
}

/** Peut-on regarder le dessus de sa bibliothèque à tout moment (Realmwalker) ? */
export function canSeeTop(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => /You may look at the top card of your library any time/.test(cardData(db, i).oracleText));
}

/** La carte (en exil…) peut-elle être jouée par ce joueur grâce à un effet ? */
export function playableBy(state: GameState, player: number, inst: CardInstance): boolean {
  const pl = inst.playable;
  if (!pl || pl.player !== player) return false;
  if (pl.fromTurn !== undefined && state.turn < pl.fromTurn) return false;
  if (pl.until !== undefined && state.turn > pl.until) return false;
  return true;
}

/** Bolas's Citadel : la carte du dessus de la bibliothèque se lance en payant des PV égaux à sa valeur de mana. */
export function citadelTop(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (inst.zone !== "library" || inst.owner !== player || state.players[player].library[0] !== inst.iid) return false;
  return battlefieldOf(state, player).some((i) => cardData(db, i).name === "Bolas's Citadel" && !abilitiesLost(db, state, i));
}

function citadelAlt(db: CardDb, card: Card): AltCost {
  return { key: "citadel", label: `Bolas's Citadel : payer ${card.cmc} PV au lieu de son coût de mana`, cost: "", life: card.cmc, targets: scriptFor(db, card).spell?.targets ?? [] };
}

/** Modes de lancement possibles pour cette carte (sans compter le mode normal). */
export function altModes(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost[] {
  // Carte présagée : seulement pour son coût de présage, à partir du tour suivant.
  if (inst.zone === "exile" && inst.foretoldTurn !== undefined) return inst.owner === player && state.turn > inst.foretoldTurn && !isLand(cardData(db, inst)) ? [foretellAlt(db, cardData(db, inst))] : [];
  if (inst.zone === "library" && citadelTop(db, state, player, inst) && !isLand(cardData(db, inst))) return [...defilerAlts(db, state, player, inst), citadelAlt(db, cardData(db, inst))];
  if (inst.zone === "exile" || inst.zone === "library") return defilerAlts(db, state, player, inst); // depuis l'exil : la créature seulement
  // Suite (aftermath) : la seconde moitié se lance seulement depuis le cimetière de son propriétaire.
  const fromYard = inst.zone === "graveyard";
  const card = cardData(db, inst);
  const own = (scriptFor(db, card).spell?.alt ?? []).filter(
    (a) => !!a.fromGraveyard === fromYard && (!fromYard || inst.owner === player) && (!a.available || a.available(db, state, player, inst)),
  );
  if (fromYard && graveyardCastAlt(db, state, player, inst)) own.push(...yardcastAlts(db, card));
  const aluren = !fromYard && isCreature(card) && card.cmc <= 3 && state.battlefield.some((i) => state.cards[i]?.name === "Aluren" && !abilitiesLost(db, state, state.cards[i]));
  return [...own, ...(aluren ? [alurenAlt(db, card)] : []), ...defilerAlts(db, state, player, inst)];
}

/**
 * Lancer un éphémère ou un rituel depuis un cimetière pour son coût de mana, puis l'exiler :
 * flashback donné par Past in Flames / Will of the Jeskai, emblème de Jaya Ballard (son cimetière),
 * The Great Work, chapitre III (n'importe quel cimetière).
 */
export function graveyardCastAlt(db: CardDb, state: GameState, player: number, inst: CardInstance): AltCost | null {
  if (inst.zone !== "graveyard") return null;
  const card = cardData(db, inst);
  if (!isInstant(card) && !isSorcery(card)) return null;
  const p = state.players[player];
  const own = inst.owner === player && ((p.flashbackGrant?.turn === state.turn && p.flashbackGrant.iids.includes(inst.iid)) || !!p.emblems?.includes("jaya"));
  if (!own && p.anyGraveyardTurn !== state.turn) return null;
  return yardcastAlts(db, card)[0];
}

/**
 * Modes « lancé depuis un cimetière pour son coût de mana, puis exilé » (voir graveyardCastAlt) :
 * le mode normal, plus chaque autre mode d'un sort modal qui coûte son coût de mana (Abrade, Untimely Malfunction…).
 */
function yardcastAlts(db: CardDb, card: Card): AltCost[] {
  const spell = scriptFor(db, card).spell;
  const cost = card.manaCost.split(" // ")[0];
  const base: AltCost = {
    key: "yardcast",
    label: `Depuis le cimetière pour ${cost || "{0}"} (puis exilé)`,
    cost,
    targets: spell?.targets ?? [],
    fromGraveyard: true,
    instant: isInstant(card),
    resolve: (ctx) => (spell ? spell.resolve(ctx) : log(ctx.state, `Note : l'effet de ${card.name} n'est pas encore programmé : appliquez-le avec les outils manuels.`)),
  };
  const modes = (spell?.alt ?? [])
    .filter((a) => !a.fromGraveyard && !a.adventure && !a.life && a.cost === cost)
    .map((a): AltCost => ({ ...base, key: `yardcast:${a.key}`, label: `${a.label} — depuis le cimetière (puis exilé)`, targets: a.targets, additional: a.additional, available: a.available, resolve: a.resolve ?? base.resolve }));
  return [base, ...modes];
}

export function canCastNow(db: CardDb, state: GameState, player: number, inst: CardInstance, mode?: string): boolean {
  if (state.pending || !hasPriority(state, player)) return false;
  // Irencrag Feat : plus qu'un seul sort ce tour-ci.
  const limit = state.players[player].castLimit;
  if (limit?.turn === state.turn && state.players[player].spellsCast >= limit.n) return false;
  const fromTop = castableFromTop(db, state, player, inst) || (mode === "citadel" && citadelTop(db, state, player, inst));
  const yardcast = !!mode && (mode === "yardcast" || mode.startsWith("yardcast:")) && !!graveyardCastAlt(db, state, player, inst);
  const aftermath = inst.zone === "graveyard" && !!mode && (inst.owner === player || yardcast) && altModes(db, state, player, inst).some((a) => a.key === mode);
  const foretold = inst.zone === "exile" && inst.foretoldTurn !== undefined;
  if (foretold && mode !== "foretell") return false;
  const fromExile = ((inst.zone === "exile" || inst.zone === "graveyard") && playableBy(state, player, inst)) || aftermath || (foretold && altModes(db, state, player, inst).length > 0);
  if (!fromExile && (!(inst.zone === "hand" || (inst.zone === "command" && inst.isCommander) || fromTop) || inst.owner !== player)) return false;
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  if (state.players[player].noncreatureLock !== undefined && !isCreature(card)) return false;
  // Rituel légendaire : seulement si l'on contrôle une créature ou un planeswalker légendaire.
  if (isLegendary(card) && isSorcery(card) && !battlefieldOf(state, player).some((i) => isLegendary(cardData(db, i)) && (isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i))))) return false;
  if (barracudaLocked(db, state, player)) return false;
  if (fromExile && inst.playable?.sorcery) return isSorcerySpeed(state, player);
  if (mode) {
    const alt = altModes(db, state, player, inst).find((a) => a.key === mode);
    if (!alt) return false;
    const instant = typeof alt.instant === "function" ? alt.instant(db, state, player) : alt.instant;
    if (instant) return true;
  }
  if (aftermath) return isSorcerySpeed(state, player);
  return isInstant(card) || hasFlash(db, state, inst) || state.players[player].flashTurn === state.turn || isSorcerySpeed(state, player) || anyPlayerFlash(db, state);
}

const barracudaFlash = /^Any player may cast spells as though they had flash\.$/m;
const barracudaLock = /^Your opponents can't cast spells during your turn\.$/m;
/** Tidal Barracuda : tout joueur peut lancer ses sorts comme s'ils avaient le flash. */
function anyPlayerFlash(db: CardDb, state: GameState): boolean {
  return state.battlefield.some((i) => state.cards[i] && barracudaFlash.test(cardData(db, state.cards[i]).oracleText) && !abilitiesLost(db, state, state.cards[i]));
}
/** Tidal Barracuda : les adversaires de son contrôleur ne peuvent pas lancer de sorts pendant son tour. */
export function barracudaLocked(db: CardDb, state: GameState, player: number): boolean {
  if (!isOpponent(state, player, state.activePlayer)) return false;
  return activeTeam(state).flatMap((id) => battlefieldOf(state, id)).some((i) => barracudaLock.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i));
}

/** Applique les réductions (générique négatif, mana coloré retiré) à un coût. */
function reducedCost(manaCost: string, adjust: number, colored: ManaColor[] = []): { cost: ParsedCost; adjust: number } {
  const cost = parseCost(manaCost);
  // Une réduction s'applique d'abord au générique du coût.
  if (adjust < 0) {
    cost.generic = Math.max(0, cost.generic + adjust);
    adjust = 0;
  }
  for (const c of colored) if ((cost.colored[c] ?? 0) > 0) cost.colored[c]!--;
  return { cost, adjust };
}

interface PayOpts {
  /** Le sort payé (pour le mana réservé). */
  spell?: CardInstance;
  /** Le permanent dont on paie une capacité activée (mana de Castle Garenbrig). */
  abilitySource?: CardInstance;
  colored?: ManaColor[];
}

/** Vizier of the Menagerie : le mana de n'importe quel type paie les sorts de créature. */
function anyTypeForCreatures(db: CardDb, state: GameState, player: number, cost: ParsedCost, spell?: CardInstance) {
  if (!spell) return;
  // Hostage Taker : du mana de n'importe quel type paie la carte exilée.
  const hostage = !!spell.playable?.anyMana;
  if (!hostage) {
    if (!isCreature(cardData(db, spell))) return;
    if (!battlefieldOf(state, player).some((i) => i.name === "Vizier of the Menagerie" && !abilitiesLost(db, state, i))) return;
  }
  cost.generic += Object.values(cost.colored).reduce((a, b) => a + (b ?? 0), 0) + cost.hybrid.length;
  cost.colored = {};
  cost.hybrid = [];
}

function payMana(db: CardDb, state: GameState, player: number, manaCost: string, adjustIn: number, what: string, opts: PayOpts = {}) {
  const p = state.players[player];
  const { cost, adjust } = reducedCost(manaCost, adjustIn, opts.colored);
  anyTypeForCreatures(db, state, player, cost, opts.spell);
  // Le mana réservé utilisable pour ce sort s'ajoute à la réserve ; il est dépensé en premier.
  const usable = p.restricted.filter((r) => manaQualifies(db, r.only, opts.spell, opts.abilitySource));
  const pool = { ...p.manaPool };
  for (const r of usable) pool[r.color] += r.n;
  const payment = payCost(pool, cost, adjust, p.life, p.snowPool);
  if (!payment) throw new RuleError(`Pas assez de mana pour ${what}.${cost.snow ? " Il faut du mana venu d'une source neige pour {S}." : ""} Engage tes terrains d'abord.`);
  if (payment.lifePaid && lifeLocked(state, player)) throw new RuleError("Ton total de points de vie ne peut pas changer.");
  const rest: RestrictedMana[] = p.restricted.filter((r) => !usable.includes(r));
  for (const c of Object.keys(pool) as ManaColor[]) {
    const left = payment.pool[c];
    const free = Math.min(left, p.manaPool[c]);
    p.manaPool[c] = free;
    let extra = left - free;
    for (const r of usable.filter((r) => r.color === c)) {
      const keep = Math.min(extra, r.n);
      if (keep > 0) rest.push({ ...r, n: keep });
      extra -= keep;
    }
  }
  p.restricted = rest;
  // Mana neige restant : on retire ce qui a payé les {S}, sans dépasser la réserve.
  if (p.snowPool)
    for (const c of Object.keys(p.snowPool) as ManaColor[]) p.snowPool[c] = Math.max(0, Math.min((p.snowPool[c] ?? 0) - (payment.snowUsed[c] ?? 0), p.manaPool[c]));
  payLife(state, p.id, payment.lifePaid);
  return payment.lifePaid;
}

/** Engage automatiquement les sources nécessaires puis paie (pour « à moins que … paie {2} »). */
export function autoPay(db: CardDb, state: GameState, player: number, manaCost: string): boolean {
  const plan = planManaPayment(db, state, player, manaCost, 0);
  if (!plan) return false;
  try {
    for (const t of plan) tapForMana(db, state, player, t.iid, t.color);
    payMana(db, state, player, manaCost, 0, "ce coût");
    return true;
  } catch {
    return false;
  }
}

/** Coût supplémentaire à choisir pour lancer ce sort dans ce mode (Deadly Dispute, évocation de Fury). */
export function additionalCost(db: CardDb, inst: CardInstance, mode?: string) {
  const spell = scriptFor(db, cardData(db, inst)).spell;
  return mode ? findAlt(db, cardData(db, inst), mode)?.additional : spell?.additional;
}

function castSpell(db: CardDb, state: GameState, player: number, iid: string, x: number, targets: Target[], mode?: string, costChoices: string[] = []) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!canCastNow(db, state, player, inst, mode)) throw new RuleError(`Tu ne peux pas lancer ${inst.name} maintenant.`);
  const card = cardData(db, inst);
  const spell = scriptFor(db, card).spell;
  const alt = findAlt(db, card, mode);
  if (mode && !alt) throw new RuleError("Mode de lancement inconnu.");
  const specs = alt ? alt.targets : (spell?.targets ?? []);
  if (targets.length !== specs.length) throw new RuleError(specs.map((t) => t.label).join(" ; "));
  specs.forEach((spec, i) => {
    if (!isValidTarget(state, db, spec, targets[i], player, iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
  });
  // Coût supplémentaire : sacrifier un permanent ou exiler une carte de sa main.
  const extra = additionalCost(db, inst, mode);
  if (extra) {
    const ok =
      costChoices.length === (extra.count ?? 1) &&
      new Set(costChoices).size === costChoices.length &&
      costChoices.every(
        (c) =>
          c !== iid &&
          (extra.zone === "battlefield" ? state.cards[c]?.zone === "battlefield" && state.cards[c].controller === player && canBeSacrificed(state.cards[c]) : p.hand.includes(c)) &&
          extra.filter(db, state, state.cards[c], inst),
      );
    if (!ok) throw new RuleError(`Choisis ${extra.label}.`);
  }
  // Terror of the Peaks : les sorts adverses qui le ciblent coûtent 3 PV de plus.
  const lifeTax = targets.filter((t) => t.kind === "card" && state.cards[t.iid]?.name === "Terror of the Peaks" && state.cards[t.iid].controller !== player && !abilitiesLost(db, state, state.cards[t.iid])).length * 3;
  if (lifeTax && (p.life < lifeTax || lifeLocked(state, p.id))) throw new RuleError(`Il faut payer ${lifeTax} PV pour cibler Terror of the Peaks.`);
  // « Payer X points de vie » en coût supplémentaire (Toxic Deluge).
  const lifeX = (!mode && spell?.lifeX ? Math.max(0, x) : 0) + (alt?.life ?? 0);
  if (lifeX && (p.life < lifeX || lifeLocked(state, p.id))) throw new RuleError(`Tu ne peux pas payer ${lifeX} PV.`);

  const tax = commanderTax(state, inst);
  const fromTop = inst.zone === "library";
  const treasureBefore = p.treasureMana ?? 0;
  const poolBefore = { ...p.manaPool };
  const restrictedBefore = p.restricted.map((r) => ({ ...r }));
  const lifePaid = payMana(db, state, player, spellManaCost(db, inst, mode), genericAdjustment(db, state, player, inst, x, mode), inst.name, {
    spell: inst,
    colored: coloredReduction(db, state, player, inst),
  });
  // Mana dépensé par couleur (Vibrance).
  const spent: Partial<Record<ManaColor, number>> = {};
  for (const c of Object.keys(poolBefore) as ManaColor[]) {
    const restricted = (rs: RestrictedMana[]) => rs.filter((r) => r.color === c).reduce((n, r) => n + r.n, 0);
    const d = poolBefore[c] - p.manaPool[c] + restricted(restrictedBefore) - restricted(p.restricted);
    if (d > 0) spent[c] = d;
  }
  inst.manaSpent = spent;
  // Du mana de Trésor a-t-il servi ? (le mana restant dans la réserve en contient au plus autant)
  p.treasureMana = Math.min(treasureBefore, poolTotal(p.manaPool));
  const usedTreasure = treasureBefore > (p.treasureMana ?? 0);
  if (lifeTax) {
    payLife(state, p.id, lifeTax);
    log(state, `${p.name} paie ${lifeTax} PV (Terror of the Peaks).`);
  }
  if (lifeX) {
    payLife(state, p.id, lifeX);
    log(state, `${p.name} paie ${lifeX} PV (${alt?.life ? "coût alternatif" : "coût supplémentaire"} de ${inst.name}).`);
  }
  if (extra) {
    for (const id of costChoices) {
      const c = state.cards[id];
      log(state, `${p.name} ${extra.zone === "battlefield" ? "sacrifie" : extra.discard ? "défausse" : "exile"} ${c.name} (coût supplémentaire).`);
      moveCard(state, c.iid, extra.zone === "battlefield" || extra.discard ? "graveyard" : "exile");
    }
  }
  // Célérité donnée au lancement : Thundermane Dragon (depuis le dessus), Arena of Glory.
  let haste = false;
  if (isCreature(card) && fromTop && grantsFor(db, state, inst).some((g) => g.grantor.name === "Thundermane Dragon")) haste = true;
  if (isCreature(card) && p.hasteMana) {
    haste = true;
    p.hasteMana = false;
  }

  if (inst.zone === "command") p.commanderCasts[iid] = (p.commanderCasts[iid] ?? 0) + 1;
  // Path of Ancestry : mana dépensé pour une créature qui partage un type avec le commandant → regard 1.
  if (p.ancestry && isCreature(card)) {
    const cmdTypes = Object.values(state.cards).filter((c) => c.isCommander && c.owner === player).flatMap((c) => subtypes(cardData(db, c)));
    if (cmdTypes.some((t) => cardHasType(card, t))) {
      p.ancestry--;
      const top = p.library[0];
      if (top) askYesNo(state, player, `Path of Ancestry, regard 1 : mettre ${state.cards[top].name} au-dessous de ta bibliothèque ?`, "scry1", { iid: top });
    }
  }
  putOnStack(db, state, player, inst, x, targets, mode, `${tax ? ` (taxe de commandant : ${tax})` : ""}${lifePaid ? ` en payant ${lifePaid} PV` : ""}`);
  const item = state.stack[state.stack.length - 1];
  if (haste) item.data = { ...item.data, haste: true };
  if (costChoices.length) item.data = { ...item.data, costChoices, costMv: costChoices.map((c) => (state.cards[c] ? cardData(db, state.cards[c]).cmc : 0)) };
  if (usedTreasure) for (const e of state.events) if (e.kind === "cast" && e.iid === iid) e.treasure = true;
  offerReplicate(db, state, player, inst);
  offerSplice(db, state, player, inst, item);
}

/** Met un sort sur la pile (depuis la main, la zone de commandement, la bibliothèque ou l'exil). */
function putOnStack(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, targets: Target[], mode: string | undefined, note: string) {
  const p = state.players[player];
  const o = state.players[inst.owner];
  const from = inst.zone === "command" ? o.command : inst.zone === "library" ? o.library : inst.zone === "exile" ? o.exile : inst.zone === "graveyard" ? o.graveyard : o.hand;
  delete inst.playable;
  // Necromancy : lancé à un moment où l'on n'aurait pas pu lancer un rituel ?
  if (/If you cast it any time a sorcery couldn't have been cast/.test(cardData(db, inst).oracleText)) inst.offTiming = !isSorcerySpeed(state, player);
  const fromHand = inst.zone === "hand";
  // Approach of the Second Sun : sorts lancés pendant la partie, par nom.
  (p.castNames ??= {})[inst.name] = (p.castNames[inst.name] ?? 0) + 1;
  const i = from.indexOf(inst.iid);
  if (i >= 0) from.splice(i, 1);
  inst.castFrom = inst.zone;
  inst.zone = "stack";
  inst.castMode = mode;
  p.spellsCast++;
  const spellCard = cardData(db, inst);
  if (isInstant(spellCard) || isSorcery(spellCard)) p.instantSorceryCast = p.instantSorceryCast?.turn === state.turn ? { turn: state.turn, n: p.instantSorceryCast.n + 1 } : { turn: state.turn, n: 1 };
  if (!isCreature(spellCard)) p.noncreatureCast = { turn: state.turn, n: (p.noncreatureCast?.turn === state.turn ? p.noncreatureCast.n : 0) + 1 };
  if (isCreature(spellCard) && hasCreatureType(db, state, inst, "Human")) p.humanCast = { turn: state.turn, n: (p.humanCast?.turn === state.turn ? p.humanCast.n : 0) + 1 };
  delete p.affinityTurn;
  const item: StackItem = {
    id: `s${state.nextId++}`,
    iid: inst.iid,
    name: inst.name,
    controller: player,
    targets,
    x,
    label: inst.name + (mode ? ` (${findAlt(db, cardData(db, inst), mode)?.label ?? mode})` : "") + (x ? ` (X=${x})` : "") + (targets.length ? ` → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : ""),
    ...(fromHand ? { data: { fromHand: true } } : {}),
  };
  state.stack.push(item);
  log(state, `${p.name} lance ${item.label}${note}.`);
  emit(state, { kind: "cast", iid: inst.iid, player });
  emitTargeted(state, item);
}

/** Signale les permanents ciblés (Diffusion Sliver…). */
export function emitTargeted(state: GameState, item: StackItem) {
  for (const t of item.targets) emit(state, t.kind === "card" ? { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id } : { kind: "targeted", player: t.player, controller: item.controller, item: item.id });
}

/** Lance un sort sans payer son coût de mana (cascade, Descendants' Path). Renvoie false s'il n'a pas de cible. */
export function castWithoutPaying(db: CardDb, state: GameState, player: number, iid: string): boolean {
  const inst = state.cards[iid];
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  if (barracudaLocked(db, state, player)) {
    log(state, `${inst.name} n'est pas lancé : Tidal Barracuda empêche ${playerName(state, player)} de lancer des sorts pendant ce tour.`);
    return false;
  }
  const specs = scriptFor(db, card).spell?.targets ?? [];
  if (specs.some((spec) => !possibleTargets(state, db, spec, player, iid).length)) {
    log(state, `${inst.name} n'a aucune cible possible : il n'est pas lancé.`);
    return false;
  }
  // Trinisphere : même lancé sans payer son coût de mana, le sort coûte trois manas.
  if (trinisphere(db, state)) {
    if (!autoPay(db, state, player, "{3}")) {
      log(state, `${inst.name} n'est pas lancé : Trinisphere impose de payer {3}.`);
      return false;
    }
    log(state, `${playerName(state, player)} paie {3} (Trinisphere).`);
  }
  if (!specs.length) {
    putOnStack(db, state, player, inst, 0, [], undefined, " sans payer son coût");
    return true;
  }
  // Le joueur choisit lui-même les cibles (ses propres créatures comprises).
  const p: Pending = { kind: "spellTargets", player, iid };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
  return true;
}

/** Copie d'un sort sur la pile (réplique, Reflections of Littjara). Une copie de permanent devient un jeton. */
export function copySpell(state: GameState, original: StackItem, controller: number) {
  const spellCard = original.iid ? state.cards[original.iid] : undefined;
  const uncopyable = !original.ability && /^This spell can't be copied\.$/m.test((spellCard?.token ?? (opsDbForCopy ? lookupCard(opsDbForCopy, original.name) : undefined))?.oracleText ?? "");
  const copy: StackItem = {
    ...structuredClone(original),
    id: `s${state.nextId++}`,
    iid: undefined,
    controller,
    copy: true,
    label: `Copie de ${original.name}`,
  };
  if (uncopyable) {
    log(state, `${original.name} ne peut pas être copié.`);
    return copy;
  }
  // La copie garde le mode choisi pour l'original (surcharge, mode d'un sort modal…).
  if (spellCard?.castMode && !original.ability) copy.data = { ...copy.data, castMode: spellCard.castMode };
  state.stack.push(copy);
  log(state, `${playerName(state, controller)} copie ${original.name}.`);
  // Magie (magecraft) : copier un sort d'éphémère ou de rituel.
  const copiedCard = !original.ability ? (spellCard ? (spellCard.token ?? (opsDbForCopy ? lookupCard(opsDbForCopy, spellCard.name) : undefined)) : opsDbForCopy ? lookupCard(opsDbForCopy, original.name) : undefined) : undefined;
  if (copiedCard && (isInstant(copiedCard) || isSorcery(copiedCard))) state.events.push({ kind: "spellCopied", player: controller, item: copy.id });
  return copy;
}

let opsDbForCopy: CardDb | null = null;

/** Réplique (Hatchery Sliver) : propose de payer le coût de mana autant de fois qu'on veut. */
function offerReplicate(db: CardDb, state: GameState, player: number, inst: CardInstance) {
  const card = cardData(db, inst);
  const own = /^Replicate (\{[^ ]+)/m.exec(card.oracleText)?.[1];
  const granted = isSliverCard(card) && battlefieldOf(state, player).some((i) => i.name === "Hatchery Sliver");
  const cost = own ?? (granted ? card.manaCost : null);
  if (!cost) return;
  let max = 0;
  while (max < 5 && planManaPayment(db, state, player, cost.repeat(max + 1), 0)) max++;
  if (max === 0) return;
  const item = state.stack[state.stack.length - 1];
  const ask: Pending = {
    kind: "chooseMode",
    player,
    prompt: `Réplique de ${inst.name} : combien de copies (${cost} chacune) ?`,
    modes: Array.from({ length: max + 1 }, (_, n) => (n === 0 ? "Aucune" : `${n} copie${n > 1 ? "s" : ""}`)),
    key: "replicate",
    data: { cost, item: item.id },
  };
  if (state.pending) state.queue.push(ask);
  else state.pending = ask;
}

/**
 * Greffe sur un sort Arcane (Desperate Ritual) : en lançant un sort Arcane depuis sa main, on peut révéler une autre carte
 * avec « Splice onto Arcane » et payer son coût de greffe : ses effets s'ajoutent à ceux du sort.
 */
function offerSplice(db: CardDb, state: GameState, player: number, inst: CardInstance, item: StackItem) {
  if (inst.castFrom !== "hand" || !subtypes(cardData(db, inst)).includes("Arcane")) return;
  const options = state.players[player].hand.filter((i) => /^Splice onto Arcane \{/m.test(cardData(db, state.cards[i]).oracleText));
  for (const iid of options) {
    const cost = /^Splice onto Arcane (\{[^ ]+)/m.exec(cardData(db, state.cards[iid]).oracleText)![1];
    askYesNo(state, player, `Greffer ${state.cards[iid].name} sur ${inst.name} (payer ${cost}) ?`, "splice", { item: item.id, iid, cost });
  }
}
defineChoice("splice", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const item = state.stack.find((s) => s.id === data.item);
  const card = state.cards[data.iid as string];
  if (!item || !card || card.zone !== "hand") return;
  if (!autoPay(db, state, player, data.cost as string)) {
    log(state, `Pas assez de mana pour greffer ${card.name}.`);
    return;
  }
  item.data = { ...item.data, spliced: [...((item.data?.spliced as string[]) ?? []), card.name] };
  log(state, `${playerName(state, player)} révèle ${card.name} et le greffe sur ${item.name} (${data.cost}).`);
});

/** Effets des cartes greffées sur ce sort (après les siens). */
function resolveSplices(db: CardDb, state: GameState, item: StackItem) {
  for (const name of (item.data?.spliced as string[] | undefined) ?? []) {
    const card = lookupCard(db, name);
    const spell = card ? scriptFor(db, card).spell : undefined;
    if (!spell) continue;
    log(state, `Effet greffé : ${name}.`);
    spell.resolve({ ...ctxFor(db, state, item), targets: [] });
  }
}

/** Retire une carte de la pile et la met dans une zone. */
function leaveStack(state: GameState, inst: CardInstance, to: "graveyard" | "battlefield" | "exile" | "hand") {
  inst.zone = "hand";
  state.players[inst.owner].hand.push(inst.iid);
  moveCard(state, inst.iid, to);
}

function ctxFor(db: CardDb, state: GameState, item: StackItem): EffectCtx {
  return {
    state,
    db,
    item,
    source: item.source ? state.cards[item.source] : item.iid ? state.cards[item.iid] : undefined,
    controller: item.controller,
    targets: item.targets,
    x: item.x,
  };
}

/** Les specs de cible d'un élément de la pile (sort ou capacité), dans l'ordre de ses cibles. */
export function stackItemSpecs(db: CardDb, state: GameState, item: StackItem): TargetSpec[] {
  if (item.ability) return abilityByKey(db, state, item.ability, item.source)?.targets ?? [];
  const inst = item.iid ? state.cards[item.iid] : undefined;
  if (!inst) return [];
  const script = scriptFor(db, cardData(db, inst));
  if (inst.castMode) return findAlt(db, cardData(db, inst), inst.castMode)?.targets ?? [];
  return script.spell?.targets ?? [];
}

function resolveTop(db: CardDb, state: GameState) {
  const item = state.stack.pop()!;
  state.priority = state.activePlayer;

  // Capacité (activée ou déclenchée)
  if (item.ability) {
    const ability = abilityByKey(db, state, item.ability, item.source);
    if (!ability) return;
    if (ability.targets?.length && item.targets.length) {
      const ok = item.targets.some((t, i) => isValidTarget(state, db, ability.targets![i], t, item.controller, item.source));
      if (!ok) {
        log(state, `${item.label} n'a plus de cible valide.`);
        return;
      }
    }
    log(state, `${item.label} se résout.`);
    const ctx = ctxFor(db, state, item);
    (ability.resolve as TriggeredAbility["resolve"])({ ...ctx, event: (item.data?.event ?? { kind: "cast" }) as never });
    return;
  }

  // Copie d'un sort : un permanent devient un jeton.
  if (item.copy) {
    const card = lookupCard(db, item.name);
    if (!card) return;
    const script = scriptFor(db, card);
    log(state, `${item.label} se résout.`);
    if (isPermanentCard(card)) {
      const [tok] = createToken(state, item.controller, card, 1);
      applyEtbRules(db, state, tok, item.x);
    }
    const copyAlt = findAlt(db, card, item.data?.castMode as string | undefined);
    if (copyAlt?.resolve) copyAlt.resolve({ ...ctxFor(db, state, item), source: undefined });
    else if (script.spell) script.spell.resolve({ ...ctxFor(db, state, item), source: undefined });
    resolveSplices(db, state, item);
    return;
  }

  const inst = item.iid ? state.cards[item.iid] : null;
  if (!inst) return;
  const card = cardData(db, inst);
  const script = scriptFor(db, card);
  log(state, `${item.name} se résout.`);
  const alt = findAlt(db, card, inst.castMode);
  const specs = inst.castMode ? (alt?.targets ?? []) : (script.spell?.targets ?? []);
  if (specs.length) {
    const stillValid = item.targets.filter((t, i) => isValidTarget(state, db, specs[i], t, item.controller, inst.iid));
    if (stillValid.length === 0) {
      log(state, `${item.name} est contrecarré : sa cible n'est plus valide.`);
      leaveStack(state, inst, "graveyard");
      return;
    }
  }
  // Aventure : l'effet de l'éphémère/rituel, puis la carte part en exil.
  if (alt?.resolve) {
    alt.resolve(ctxFor(db, state, item));
    resolveSplices(db, state, item);
    const after = state.cards[inst.iid];
    if (after && after.zone === "stack") {
      leaveStack(state, after, alt.adventure || alt.fromGraveyard ? "exile" : "graveyard");
      if (alt.adventure) {
        after.playable = { player: item.controller, creatureOnly: true };
        log(state, `${inst.name} part à l'aventure : la créature pourra être lancée depuis l'exil.`);
      }
    }
    return;
  }
  if (isPermanentCard(card)) {
    // Mox Diamond : l'arrivée peut être remplacée (le script appelle ensuite finishPermanentSpell).
    if (script.spell?.enterInstead?.(ctxFor(db, state, item))) return;
    finishPermanentSpell(db, state, item, true);
  } else {
    if (script.spell) script.spell.resolve(ctxFor(db, state, item));
    else log(state, `Note : l'effet de ${card.name} n'est pas encore programmé : appliquez-le avec les outils manuels.`);
    resolveSplices(db, state, item);
    const after = state.cards[inst.iid];
    if (after && after.zone === "stack") leaveStack(state, after, "graveyard");
  }
}

/** Fin de la résolution d'un sort de permanent : il arrive sur le champ de bataille, ou va au cimetière (`enter` = false). */
export function finishPermanentSpell(db: CardDb, state: GameState, item: StackItem, enter: boolean) {
  const inst = item.iid ? state.cards[item.iid] : undefined;
  if (!inst || inst.zone !== "stack") return;
  if (!enter) {
    leaveStack(state, inst, "graveyard");
    return;
  }
  const card = cardData(db, inst);
  const script = scriptFor(db, card);
  const offTiming = inst.offTiming;
  leaveStack(state, inst, "battlefield");
  if (offTiming) inst.offTiming = true;
  inst.controller = item.controller;
  inst.sick = true;
  inst.wasCast = true;
  if (item.x) inst.castX = item.x;
  if (item.data?.haste) inst.grants.push("Haste");
  if (isPlaneswalker(card)) inst.counters.loyalty = loyaltyGain(state, inst.controller, parseInt(card.loyalty ?? "0", 10) || 0);
  applyEtbRules(db, state, inst.iid, item.x);
  // Torgal, A Fine Hound : le Humain arrive avec un marqueur +1/+1 de plus par Chien et/ou Loup que l'on contrôle.
  if (item.data?.torgal) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && (hasCreatureType(db, state, i, "Dog") || hasCreatureType(db, state, i, "Wolf"))).length;
    if (n > 0) addCounters(state, inst.iid, "+1/+1", n);
  }
  if (script.spell) script.spell.resolve(ctxFor(db, state, item));
}

// ───────────────────────── Capacités activées ─────────────────────────

/** Capacités activées d'une carte : les siennes, puis celles que lui donnent d'autres permanents. */
export function abilityList(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  const own = abilitiesLost(db, state, inst) ? [] : scriptFor(db, cardData(db, inst)).activated.map((ab, i) => ({ ab, key: `${inst.name}#a${i}` }));
  const granted = grantsFor(db, state, inst).flatMap((g) => (g.st.activated ?? []).map((ab, j) => ({ ab, key: `${g.grantor.name}#gA${g.si}.${j}` })));
  const merged = abilitiesLost(db, state, inst)
    ? []
    : (inst.mutatedNames ?? []).flatMap((name) => {
        const c = lookupCard(db, name);
        return c ? scriptFor(db, c).activated.map((ab, i) => ({ ab, key: `${name}#n${i}` })) : [];
      });
  // Emblèmes (Koth) : capacités données aux permanents de ce joueur.
  const emblems = inst.zone !== "battlefield" ? [] : (state.players[inst.controller]?.emblems ?? []).flatMap((e) => {
    const def = emblemAbility(e);
    return def && def.appliesTo(db, state, inst) ? [{ ab: def.ability, key: `@emblem:${e}` }] : [];
  });
  // Capacités d'emblème données jusqu'à la fin du tour (The Grand Evolution) : la créature porte « @emblem:nom » dans ses effets du tour.
  const tempEmblems = inst.zone !== "battlefield" ? [] : inst.grants.filter((g) => g.startsWith("@emblem:")).flatMap((g) => {
    const def = emblemAbility(g.slice(8));
    return def && def.appliesTo(db, state, inst) ? [{ ab: def.ability, key: g }] : [];
  });
  return [...own, ...merged, ...granted, ...cauldronAbilities(db, state, inst), ...emblems, ...tempEmblems, ...marvinAbilities(db, state, inst)];
}

/** Marvin, Murderous Mimic : toutes les capacités activées des créatures que son contrôleur contrôle et qui n'ont pas le même nom. */
function marvinAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || abilitiesLost(db, state, inst) || cardData(db, inst).name !== "Marvin, Murderous Mimic") return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  for (const o of battlefieldOf(state, inst.controller)) {
    if (o.iid === inst.iid || o.isToken || abilitiesLost(db, state, o) || !isCreature(cardData(db, o))) continue;
    const card = cardData(db, o);
    if (card.name === "Marvin, Murderous Mimic") continue;
    scriptFor(db, card).activated.forEach((ab, i) => {
      if ((ab.zone ?? "battlefield") === "battlefield" && !ab.isMana) out.push({ ab, key: `${o.name}#n${i}` });
    });
  }
  return out;
}

/** Agatha's Soul Cauldron : vos créatures avec un marqueur +1/+1 ont les capacités des créatures exilées avec lui. */
function cauldronAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || !(inst.counters["+1/+1"] > 0) || !isCreature(cardData(db, inst))) return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  for (const c of battlefieldOf(state, inst.controller)) {
    if (c.name !== "Agatha's Soul Cauldron" || abilitiesLost(db, state, c)) continue;
    for (const ex of c.linked ?? []) {
      const card = state.cards[ex];
      if (!card || card.zone !== "exile" || !isCreature(cardData(db, card))) continue;
      scriptFor(db, cardData(db, card)).activated.forEach((ab, i) => {
        if ((ab.zone ?? "battlefield") === "battlefield") out.push({ ab, key: `${card.name}#a${i}` });
      });
    }
  }
  return out;
}

/** Agatha's Soul Cauldron : le mana se dépense comme s'il était de n'importe quelle couleur pour les capacités des créatures. */
function anyColorCost(db: CardDb, state: GameState, inst: CardInstance, cost: string): string {
  if (!isCreature(cardData(db, inst)) || !battlefieldOf(state, inst.controller).some((c) => c.name === "Agatha's Soul Cauldron" && !abilitiesLost(db, state, c))) return cost;
  return cost.replace(/\{[WUBRG]\}/g, "{1}");
}

export function activatedAbilities(db: CardDb, state: GameState, inst: CardInstance): ActivatedAbility[] {
  return abilityList(db, state, inst).map((x) => x.ab);
}

/** Raison pour laquelle la capacité ne peut pas être activée maintenant (ou null). */
export function cannotActivate(db: CardDb, state: GameState, player: number, inst: CardInstance, index: number): string | null {
  const ab = activatedAbilities(db, state, inst)[index];
  if (!ab) return "Capacité inconnue.";
  if (state.pending) return "Un choix est en cours.";
  if (!hasPriority(state, player) && !ab.isMana) return "Ce n'est pas à toi d'agir.";
  const zone = ab.zone ?? "battlefield";
  if (inst.zone !== zone) return "La carte n'est pas dans la bonne zone.";
  if (!ab.anyPlayer && (zone === "battlefield" ? inst.controller !== player : inst.owner !== player)) return "Ce n'est pas ta carte.";
  const c = costOf(db, state, ab, inst);
  if (c.tap) {
    if (inst.tapped) return `${inst.name} est déjà engagé.`;
    if (isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste") && !elixir(state, inst.controller)) return `${inst.name} a le mal d'invocation.`;
  }
  if (c.loyalty !== undefined) {
    if (!isSorcerySpeed(state, player)) return "Les capacités de loyauté s'activent pendant ta phase principale, pile vide.";
    if (Object.keys(inst.activations).some((k) => k.startsWith("loyalty"))) return "Une seule capacité de loyauté par tour.";
    if (c.loyalty < 0 && (inst.counters.loyalty ?? 0) < -c.loyalty) return "Pas assez de loyauté.";
  }
  if (ab.sorcery && !isSorcerySpeed(state, player)) return "Seulement pendant ta phase principale, pile vide.";
  if (ab.oncePerTurn && inst.activations[`a${index}`]) return "Une seule fois par tour.";
  if (c.life && (state.players[player].life < c.life || lifeLocked(state, player))) return "Pas assez de points de vie.";
  if (c.removeCounters && (inst.counters[c.removeCounters.kind] ?? 0) < c.removeCounters.n) return "Pas assez de marqueurs.";
  if (c.removeCounterFrom && !battlefieldOf(state, player).some((i) => hasAnyCounter(i))) return "Aucun permanent à toi n'a de marqueur.";
  if (c.sacrificeSelf && !canBeSacrificed(inst)) return `${inst.name} ne peut pas être sacrifié.`;
  if (c.sacrifice) {
    const opts = battlefieldOf(state, player).filter((i) => canBeSacrificed(i) && c.sacrifice!.filter(db, state, i));
    if (opts.length < c.sacrifice.n) return `Il faut sacrifier ${c.sacrifice.label}.`;
  }
  if (c.discard && state.players[player].hand.filter((i) => i !== inst.iid && (!c.discardFilter || c.discardFilter(db, state, state.cards[i]))).length < c.discard) return "Pas assez de cartes à défausser.";
  if (c.tapCreatures) {
    const avail = battlefieldOf(state, player).filter((i) => !i.tapped && i.iid !== (c.tap ? inst.iid : "") && c.tapCreatures!.filter(db, state, i));
    const short = c.tapCreatures.minPower !== undefined ? avail.reduce((n, i) => n + power(db, state, i), 0) < c.tapCreatures.minPower : avail.length < c.tapCreatures.n;
    if (short) return `Il faut engager ${c.tapCreatures.label}.`;
  }
  if (revoked(db, state, inst, !!ab.isMana)) return `Les capacités de ${inst.name} ne peuvent pas être activées (Phyrexian Revoker ou Pithing Needle).`;
  if (c.exileFromGraveyard && state.players[player].graveyard.filter((i) => i !== inst.iid).length < c.exileFromGraveyard) return `Il faut ${c.exileFromGraveyard} cartes dans ton cimetière.`;
  if (ab.restriction) return ab.restriction(db, state, inst);
  return null;
}

/** Retire un marqueur d'un permanent : la sorte est demandée si le permanent en porte plusieurs. */
function removeOneCounter(state: GameState, player: number, iid: string) {
  const inst = state.cards[iid];
  const kinds = Object.keys(inst.counters).filter((k) => inst.counters[k] > 0);
  if (kinds.length === 1) {
    addCounters(state, iid, kinds[0], -1, true);
    log(state, `${playerName(state, player)} retire un marqueur ${kinds[0]} de ${inst.name}.`);
    return;
  }
  const p: Pending = { kind: "chooseMode", player, prompt: `Retirer un marqueur de ${inst.name} : quelle sorte ?`, modes: kinds, key: "removeCounterKind", data: { iid, kinds } };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}
defineChoice("removeCounterKind", (_db, state, player, answer, data) => {
  const kind = (data.kinds as string[])[answer.mode ?? 0];
  const inst = state.cards[data.iid as string];
  if (!inst || !kind) return;
  addCounters(state, inst.iid, kind, -1, true);
  log(state, `${playerName(state, player)} retire un marqueur ${kind} de ${inst.name}.`);
});

/** Le permanent porte-t-il au moins un marqueur (de n'importe quelle sorte) ? */
export const hasAnyCounter = (inst: CardInstance) => Object.values(inst.counters).some((n) => n > 0);

function activateAbility(db: CardDb, state: GameState, action: Extract<Action, { type: "activate" }>) {
  const inst = getCard(state, action.iid);
  const player = action.player;
  const entry = abilityList(db, state, inst)[action.ability];
  const why = cannotActivate(db, state, player, inst, action.ability);
  if (why || !entry) throw new RuleError(why ?? "Capacité inconnue.");
  const ab = entry.ab;
  const targets = action.targets ?? [];
  if (ab.targets?.length) {
    if (targets.length !== ab.targets.length) throw new RuleError(ab.targets.map((t) => t.label).join(" ; "));
    ab.targets.forEach((spec, i) => {
      if (!isValidTarget(state, db, spec, targets[i], player, inst.iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
    });
  }
  const targetProblem = ab.checkTargets?.(db, state, inst, targets, action.x ?? 0);
  if (targetProblem) throw new RuleError(targetProblem);
  const c = costOf(db, state, ab, inst);
  const choices = action.costChoices ?? [];
  if (c.sacrifice) {
    const ok = choices.length === c.sacrifice.n && new Set(choices).size === choices.length && choices.every((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && canBeSacrificed(state.cards[i]) && c.sacrifice!.filter(db, state, state.cards[i]));
    if (!ok) throw new RuleError(`Choisis ${c.sacrifice.label} à sacrifier.`);
  }
  if (c.removeCounterFrom) {
    const t = state.cards[choices[0] ?? ""];
    if (choices.length !== 1 || !t || t.zone !== "battlefield" || t.controller !== player || !hasAnyCounter(t)) throw new RuleError(`${c.removeCounterFrom.label}.`);
  }
  if (c.discard) {
    const ok = choices.length === c.discard && choices.every((i) => state.players[player].hand.includes(i) && i !== inst.iid && (!c.discardFilter || c.discardFilter(db, state, state.cards[i])));
    if (!ok) throw new RuleError(`Choisis ${c.discard} carte(s) à défausser.`);
  }
  if (c.tapCreatures) {
    const minPower = c.tapCreatures.minPower;
    const ok =
      (minPower !== undefined
        ? choices.length > 0 && choices.reduce((n, i) => n + (state.cards[i] ? power(db, state, state.cards[i]) : 0), 0) >= minPower
        : choices.length === c.tapCreatures.n) &&
      new Set(choices).size === choices.length &&
      choices.every((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && !state.cards[i].tapped && !(c.tap && i === inst.iid) && c.tapCreatures!.filter(db, state, state.cards[i]));
    if (!ok) throw new RuleError(`Choisis ${c.tapCreatures.label} à engager.`);
  }
  const costMv = choices.map((i) => (state.cards[i] ? cardData(db, state.cards[i]).cmc : 0));
  // Force des permanents sacrifiés, relevée avant le sacrifice (Altar of Dementia).
  const costPower = choices.map((i) => (state.cards[i] && state.cards[i].zone === "battlefield" && isCreature(cardData(db, state.cards[i])) ? power(db, state, state.cards[i]) : 0));
  const costProblem = ab.checkCost?.(db, state, inst, targets, costMv);
  if (costProblem) throw new RuleError(costProblem);
  const poolBefore = { ...state.players[player].manaPool };
  if (c.mana) payMana(db, state, player, anyColorCost(db, state, inst, c.mana), parseCost(c.mana).x * (action.x ?? 0), inst.name, { abilitySource: inst });
  const spentColors = (Object.keys(poolBefore) as ManaColor[]).filter((k) => poolBefore[k] > state.players[player].manaPool[k]);
  if (c.tap) {
    inst.tapped = true;
    state.events.push({ kind: "tapped", iid: inst.iid, player });
  }
  if (c.life) payLife(state, player, c.life);
  if (c.loyalty !== undefined) {
    inst.counters.loyalty = (inst.counters.loyalty ?? 0) + (c.loyalty > 0 ? loyaltyGain(state, player, c.loyalty) : c.loyalty);
    inst.activations[`loyalty${action.ability}`] = 1;
  }
  if (c.removeCounters) addCounters(state, inst.iid, c.removeCounters.kind, -c.removeCounters.n, true);
  if (c.putCounter) addCounters(state, inst.iid, c.putCounter.kind, c.putCounter.n);
  if (c.tapCreatures) {
    for (const i of choices) {
      state.cards[i].tapped = true;
      state.events.push({ kind: "tapped", iid: i, player });
    }
  }
  if (c.sacrifice) for (const i of choices) moveSacrificed(state, i);
  if (c.removeCounterFrom) removeOneCounter(state, player, choices[0]);
  if (c.discard) for (const i of choices) moveCard(state, i, "graveyard");
  if (c.exileFromGraveyard) {
    const gone = state.players[player].graveyard.filter((i) => i !== inst.iid).slice(0, c.exileFromGraveyard);
    for (const i of gone) moveCard(state, i, "exile");
    log(state, `${playerName(state, player)} exile ${gone.map((i) => state.cards[i]?.name).join(", ")} de son cimetière.`);
  }
  inst.activations[`a${action.ability}`] = (inst.activations[`a${action.ability}`] ?? 0) + 1;

  const item: StackItem = {
    id: `s${state.nextId++}`,
    name: inst.name,
    controller: player,
    targets,
    x: action.x ?? 0,
    label: `${inst.name} : ${ab.label}${targets.length ? ` → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : ""}`,
    ability: entry.key,
    source: inst.iid,
    data: { ...(action.color ? { color: action.color } : {}), ...(choices.length ? { costChoices: choices, costMv, costPower } : {}), spentColors },
  };
  // Badgermole Cub : une créature engagée pour du mana donne {G} de plus.
  if (ab.isMana && c.tap && isCreature(cardData(db, inst))) badgermole(db, state, player);
  if (c.sacrificeSelf) moveSacrificed(state, inst.iid);
  if (c.exileSelf) moveCard(state, inst.iid, "exile");
  if (c.discardSelf) moveCard(state, inst.iid, "graveyard");

  if (ab.isMana || ab.immediate) {
    if (ab.immediate) log(state, `${playerName(state, player)} : ${ab.label}.`);
    const poolMid = { ...state.players[player].manaPool };
    ab.resolve(ctxFor(db, state, item));
    // Mana Flare, Heartbeat of Spring : terrain engagé pour du mana par une capacité de mana écrite à la main.
    if (ab.isMana && c.tap && isLand(cardData(db, inst))) {
      const after = state.players[player].manaPool;
      askLandManaBonus(db, state, player, (Object.keys(poolMid) as ManaColor[]).filter((k) => after[k] > poolMid[k]));
    }
    return;
  }
  state.stack.push(item);
  log(state, `${playerName(state, player)} active ${item.label}${c.discardSelf ? " en se défaussant de la carte" : ""}.`);
  emitTargeted(state, item);
  emit(state, { kind: "activated", iid: inst.iid, player, item: item.id });
}

// ───────────────────────── Combat ─────────────────────────

export function canAttack(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || !isActive(state, inst.controller) || inst.tapped || inst.stolenBy) return false;
  // Troll à deux têtes : un joueur actif qui a déjà déclaré ses attaquants ne peut plus en ajouter.
  if (state.combat?.declaredBy?.includes(inst.controller)) return false;
  if (!isCreature(cardData(db, inst))) return false;
  if (/can't attack unless you control four or more artifacts/.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst)) {
    if (battlefieldOf(state, inst.controller).filter((i) => isArtifact(cardData(db, i))).length < 4) return false;
  }
  if (hasKeyword(db, state, inst, "Defender") && !ignoresDefender(db, state, inst) && !sentinelsMayAttack(db, state, inst).length) return false;
  if (/^This creature can't attack\.?$/m.test(cardData(db, inst).oracleText)) return false;
  // Twisted Caverns : ne peut pas attaquer jusqu'au prochain tour d'un joueur.
  if (inst.lasting?.keywords.includes("CantAttack")) return false;
  if (rhonasHeld(db, state, inst)) return false;
  if (inst.sick && !hasKeyword(db, state, inst, "Haste")) return false;
  // Ensnaring Bridge : les créatures de force supérieure au nombre de cartes en main de son contrôleur ne peuvent pas attaquer.
  for (const iid of state.battlefield) {
    const b = state.cards[iid];
    if (b?.name === "Ensnaring Bridge" && !abilitiesLost(db, state, b) && power(db, state, inst) > state.players[b.controller].hand.length) return false;
  }
  return true;
}

/** Weathered Sentinels : joueurs qu'il peut attaquer malgré le défenseur (ceux qui ont attaqué son contrôleur à leur dernier tour). */
function sentinelsMayAttack(db: CardDb, state: GameState, inst: CardInstance): number[] {
  if (inst.name !== "Weathered Sentinels" || inst.suppressed) return [];
  return state.players.filter((q) => !q.lost && isOpponent(state, q.id, inst.controller) && q.attackedLastTurn?.includes(inst.controller)).map((q) => q.id);
}

/** Orzhov Advokist : les créatures de `attacker` ne peuvent pas attaquer `defender` ni ses planeswalkers. */
export function attackBanned(state: GameState, attacker: number, defender: number): boolean {
  return !!state.attackBans?.some((b) => b.attacker === attacker && b.defender === defender);
}

/** Blazing Archon : « Creatures can't attack you. » (le joueur ; ses planeswalkers peuvent être attaqués). */
export function cantBeAttacked(db: CardDb, state: GameState, defender: number): boolean {
  return battlefieldOf(state, defender).some((i) => /^Creatures can't attack you\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i));
}

/**
 * Coût à payer pour qu'une créature attaque ce joueur (ou l'un de ses planeswalkers) :
 * Ghostly Prison ({2}, le joueur seulement), Sphere of Safety ({X}, X = enchantements de son contrôleur, joueur et planeswalkers).
 */
export function attackTaxFor(db: CardDb, state: GameState, defender: number, planeswalker?: string): number {
  let n = 0;
  for (const i of battlefieldOf(state, defender)) {
    if (abilitiesLost(db, state, i)) continue;
    const text = cardData(db, i).oracleText;
    if (!planeswalker && /^Creatures can't attack you unless their controller pays \{2\} for each creature they control that's attacking you\.$/m.test(text)) n += 2;
    if (/^Creatures can't attack you or planeswalkers you control unless their controller pays \{X\} for each of those creatures, where X is the number of enchantments you control\.$/m.test(text))
      n += battlefieldOf(state, defender).filter((e) => isEnchantment(cardData(db, e))).length;
  }
  return n;
}

/** Xantcha : ne peut pas attaquer son propriétaire ni les planeswalkers qu'il contrôle. */
export function cantAttackOwner(db: CardDb, state: GameState, inst: CardInstance): boolean {
  return /can't attack its owner/.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst);
}

/** Public Enemy : joueurs que toutes les créatures doivent attaquer (contrôleurs des créatures enchantées). */
export function publicEnemies(db: CardDb, state: GameState): number[] {
  const out = new Set<number>();
  for (const iid of state.battlefield) {
    const aura = state.cards[iid];
    if (!aura?.attachedTo || aura.suppressed || cardData(db, aura).name !== "Public Enemy") continue;
    const host = state.cards[aura.attachedTo];
    if (host?.zone === "battlefield" && !state.players[host.controller]?.lost) out.add(host.controller);
  }
  return [...out];
}

/** Joueurs que cette créature doit attaquer si elle le peut (Public Enemy), en tenant compte de ses interdits. */
export function requiredDefenders(db: CardDb, state: GameState, inst: CardInstance): number[] {
  return publicEnemies(db, state).filter(
    (d) => isOpponent(state, d, inst.controller) && !inst.cantAttack?.includes(d) && !(cantAttackOwner(db, state, inst) && d === inst.owner) && !cantBeAttacked(db, state, d) && attackTaxFor(db, state, d) === 0 && !attackBanned(state, inst.controller, d),
  );
}

function declareAttackers(db: CardDb, state: GameState, player: number, attacks: Attack[]) {
  const seen = new Set<string>();
  attacks = attacks.map((a) => ({ ...a }));
  for (const a of attacks) {
    const inst = getCard(state, a.attacker);
    if (a.planeswalker) {
      // Attaquer un planeswalker : le joueur défenseur est son contrôleur.
      const pw = state.cards[a.planeswalker];
      if (!pw || pw.zone !== "battlefield" || !isPlaneswalker(cardData(db, pw))) throw new RuleError("Planeswalker attaqué invalide.");
      if (!isOpponent(state, pw.controller, player)) throw new RuleError(`${inst.name} ne peut pas attaquer ton propre planeswalker ni celui de ton coéquipier.`);
      a.defender = pw.controller;
    } else delete a.planeswalker;
    if (seen.has(a.attacker)) throw new RuleError(`${inst.name} attaque déjà.`);
    seen.add(a.attacker);
    if (inst.controller !== player || !canAttack(db, state, inst)) throw new RuleError(`${inst.name} ne peut pas attaquer.`);
    const def = state.players[a.defender];
    if (!def || def.lost || !isOpponent(state, a.defender, player)) throw new RuleError("Joueur attaqué invalide.");
    if (inst.cantAttack?.includes(a.defender)) throw new RuleError(`${inst.name} ne peut pas attaquer ${def.name} ce combat-ci.`);
    if (cantAttackOwner(db, state, inst) && a.defender === inst.owner) throw new RuleError(`${inst.name} ne peut pas attaquer son propriétaire ni ses planeswalkers.`);
    if (attackBanned(state, player, a.defender)) throw new RuleError(`Tes créatures ne peuvent pas attaquer ${def.name} ni ses planeswalkers jusqu'à son prochain tour (Orzhov Advokist).`);
    if (!a.planeswalker && cantBeAttacked(db, state, a.defender)) throw new RuleError(`Les créatures ne peuvent pas attaquer ${def.name} (Blazing Archon).`);
    if (hasKeyword(db, state, inst, "Defender") && !ignoresDefender(db, state, inst) && !sentinelsMayAttack(db, state, inst).includes(a.defender)) {
      throw new RuleError(`${inst.name} ne peut attaquer que les joueurs qui t'ont attaqué pendant leur dernier tour.`);
    }
    // Provocation : un autre joueur que celui qui a provoqué, s'il y en a un qu'on peut vraiment attaquer (pas protégé par Blazing Archon, Orzhov Advokist, Ghostly Prison…).
    const others = livingPlayers(state).filter(
      (q) => isOpponent(state, q.id, player) && q.id !== inst.goadedBy && !inst.cantAttack?.includes(q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    if (inst.goadedBy === a.defender && others.length) {
      throw new RuleError(`${inst.name} est provoqué : il doit attaquer un autre joueur que ${def.name}.`);
    }
  }
  // Créatures qui attaquent à chaque combat si elles le peuvent (provocation, Chaos Dragon…).
  for (const inst of battlefieldOf(state, player)) {
    if (!canAttack(db, state, inst) || attacks.some((a) => a.attacker === inst.iid)) continue;
    const must =
      inst.goadedBy !== undefined ||
      requiredDefenders(db, state, inst).length > 0 ||
      hasKeyword(db, state, inst, "Attacks each combat if able") ||
      (/attacks each combat if able(?:\.| and)/.test(cardData(db, inst).oracleText.replace(/\([^)]*\)/g, "")) && !/^Delirium/m.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst));
    // Une attaque qui demande de payer un coût (Ghostly Prison) n'est jamais obligatoire.
    const foes = livingPlayers(state).filter(
      (q) => isOpponent(state, q.id, player) && !inst.cantAttack?.includes(q.id) && !(cantAttackOwner(db, state, inst) && q.id === inst.owner) && !cantBeAttacked(db, state, q.id) && attackTaxFor(db, state, q.id) === 0 && !attackBanned(state, player, q.id),
    );
    if (must && foes.length) throw new RuleError(`${inst.name} doit attaquer ce combat-ci.`);
  }
  // Public Enemy : les créatures qui attaquent doivent attaquer le contrôleur de la créature enchantée si elles le peuvent.
  for (const a of attacks) {
    const req = requiredDefenders(db, state, state.cards[a.attacker]);
    if (req.length && !req.includes(a.defender)) throw new RuleError(`${state.cards[a.attacker].name} doit attaquer ${req.map((d) => playerName(state, d)).join(" ou ")} (Public Enemy).`);
  }
  for (const inst of battlefieldOf(state, player)) {
    if (inst.mustAttack === undefined || state.players[inst.mustAttack]?.lost || !canAttack(db, state, inst)) continue;
    if (cantBeAttacked(db, state, inst.mustAttack) || attackTaxFor(db, state, inst.mustAttack) > 0 || attackBanned(state, player, inst.mustAttack)) continue;
    if (!attacks.some((a) => a.attacker === inst.iid && a.defender === inst.mustAttack)) {
      throw new RuleError(`${inst.name} doit attaquer ${playerName(state, inst.mustAttack)} ce tour-ci.`);
    }
  }
  const combat = state.combat!;
  combat.attacks = [...(combat.declaredBy?.length ? combat.attacks : []), ...attacks];
  // Troll à deux têtes : le coéquipier déclare ensuite ses propres attaquants.
  combat.declaredBy = [...(combat.declaredBy ?? []), player];
  const nextAttacker = activeTeam(state).find((id) => !combat.declaredBy!.includes(id));
  combat.attackersDeclared = nextAttacker === undefined;
  state.players[player].attackedLastTurn = [...new Set(attacks.map((a) => a.defender))];
  for (const a of attacks) {
    const inst = state.cards[a.attacker];
    inst.attackedTurn = state.turn;
    if (!hasKeyword(db, state, inst, "Vigilance")) {
      inst.tapped = true;
      state.events.push({ kind: "tapped", iid: a.attacker, player });
    }
    state.events.push({ kind: "attacks", iid: a.attacker, player, defender: a.defender, ...(a.planeswalker ? { target: a.planeswalker } : {}) });
  }
  // Ghostly Prison, Sphere of Safety : le coût des attaques est payé une fois les attaquants engagés.
  const tax = attacks.reduce((n, a) => n + attackTaxFor(db, state, a.defender, a.planeswalker), 0);
  if (tax > 0) {
    if (!autoPay(db, state, player, `{${tax}}`)) throw new RuleError(`Pour attaquer ainsi, il faut payer {${tax}} (Ghostly Prison / Sphere of Safety).`);
    log(state, `${playerName(state, player)} paie {${tax}} pour attaquer (Ghostly Prison / Sphere of Safety).`);
  }
  if (attacks.length) state.events.push({ kind: "attackersDeclared", player, iids: attacks.map((a) => a.attacker) });
  if (attacks.length) {
    const byDef = new Map<string, string[]>();
    for (const a of attacks) {
      const key = a.planeswalker ? `${state.cards[a.planeswalker].name} (${playerName(state, a.defender)})` : playerName(state, a.defender);
      byDef.set(key, [...(byDef.get(key) ?? []), state.cards[a.attacker].name]);
    }
    for (const [def, names] of byDef) log(state, `${playerName(state, player)} attaque ${def} avec ${names.join(", ")}.`);
  } else {
    log(state, `${playerName(state, player)} n'attaque pas.`);
  }
  state.pending = nextAttacker === undefined ? null : { kind: "declareAttackers", player: nextAttacker };
  state.priority = state.activePlayer;
  state.passes = 0;
}

function declareBlockers(db: CardDb, state: GameState, player: number, blocks: { blocker: string; attacker: string }[]) {
  const combat = state.combat!;
  const used = new Set<string>();
  for (const b of blocks) {
    const blocker = getCard(state, b.blocker);
    const attacker = getCard(state, b.attacker);
    if (blocker.controller !== player || blocker.zone !== "battlefield") throw new RuleError(`${blocker.name} n'est pas à toi.`);
    if (used.has(b.blocker)) throw new RuleError(`${blocker.name} bloque déjà.`);
    used.add(b.blocker);
    const attack = combat.attacks.find((a) => a.attacker === b.attacker);
    if (!attack || !sameTeam(state, attack.defender, player)) throw new RuleError(`${attacker.name} ne t'attaque pas.`);
    if (!canBlock(db, state, blocker, attacker)) throw new RuleError(`${blocker.name} ne peut pas bloquer ${attacker.name}.`);
  }
  // Troll à deux têtes : les bloqueurs des deux défenseurs comptent ensemble pour la menace ; le premier peut bloquer seul si son coéquipier n'a pas encore déclaré.
  const teammateLater = defendersToAsk(state).some((d) => d !== player && sameTeam(state, d, player));
  for (const a of combat.attacks) {
    const n = blocks.filter((b) => b.attacker === a.attacker).length + combat.blocks.filter((b) => b.attacker === a.attacker).length;
    if (n !== 1 || teammateLater || !hasKeyword(db, state, state.cards[a.attacker], "Menace")) continue;
    const earlier = combat.blocks.find((b) => b.attacker === a.attacker);
    if (!earlier) throw new RuleError(`${state.cards[a.attacker].name} a la menace : il faut au moins deux bloqueurs.`);
    // Le coéquipier a bloqué seul une créature avec la menace et personne ne l'a rejoint : ce blocage n'est pas permis.
    combat.blocks = combat.blocks.filter((b) => b !== earlier);
    log(state, `${state.cards[earlier.blocker].name} ne peut pas bloquer seul ${state.cards[a.attacker].name} (menace).`);
  }
  combat.blocks.push(...blocks);
  combat.blockersDeclared.push(player);
  for (const b of blocks) log(state, `${state.cards[b.blocker].name} bloque ${state.cards[b.attacker].name}.`);
  for (const b of blocks) state.events.push({ kind: "blocks", iid: b.blocker, player, target: b.attacker });
  if (!blocks.length) log(state, `${playerName(state, player)} ne bloque pas.`);
  const next = defendersToAsk(state);
  if (next.length) {
    state.pending = { kind: "declareBlockers", player: next[0] };
  } else {
    state.pending = null;
    state.priority = state.activePlayer;
    state.passes = 0;
    // Créatures attaquantes non bloquées (frénésie).
    for (const a of combat.attacks) if (!combat.blocks.some((b) => b.attacker === a.attacker)) state.events.push({ kind: "unblocked", iid: a.attacker, player: state.cards[a.attacker]?.controller ?? state.activePlayer, defender: a.defender });
  }
}

function strikesNow(db: CardDb, state: GameState, inst: CardInstance, firstStrikeStep: boolean, struckFirst: string[]): boolean {
  const fs = hasKeyword(db, state, inst, "First strike");
  const ds = hasKeyword(db, state, inst, "Double strike");
  if (firstStrikeStep) return fs || ds;
  return ds || !struckFirst.includes(inst.iid);
}

function combatDamage(db: CardDb, state: GameState, firstStrikeStep: boolean) {
  const combat = state.combat!;
  const struck: string[] = [];
  const events: (() => void)[] = [];

  for (const attack of combat.attacks) {
    const attacker = state.cards[attack.attacker];
    if (!attacker || attacker.zone !== "battlefield") continue;
    const blockers = combat.blocks
      .filter((b) => b.attacker === attack.attacker)
      .map((b) => state.cards[b.blocker])
      .filter((b) => b && b.zone === "battlefield");
    const wasBlocked = combat.blocks.some((b) => b.attacker === attack.attacker);

    for (const blocker of blockers) {
      if (!strikesNow(db, state, blocker, firstStrikeStep, combat.struckFirst)) continue;
      struck.push(blocker.iid);
      const dmg = combatAmount(db, state, blocker);
      if (protectedFrom(db, attacker, cardData(db, blocker).colors, state)) continue;
      events.push(() => dealDamage(state, db, blocker, { kind: "card", iid: attacker.iid }, dmg, true));
    }

    if (!strikesNow(db, state, attacker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(attacker.iid);
    let dmg = combatAmount(db, state, attacker);
    if (dmg <= 0) continue;
    const trample = hasKeyword(db, state, attacker, "Trample");
    // 702.19b/c : le piétinement ordinaire attribue tout l'excédent au planeswalker attaqué ; seul « trample over planeswalkers » peut blesser son contrôleur.
    const overPw = hasKeyword(db, state, attacker, "Trample over planeswalkers");
    // Planeswalker attaqué : s'il a quitté le champ de bataille, seul le piétinement blesse encore son contrôleur.
    const pw = attack.planeswalker ? state.cards[attack.planeswalker] : undefined;
    const pwAlive = !!pw && pw.zone === "battlefield" && pw.controller === attack.defender && isPlaneswalker(cardData(db, pw));
    const hitDefender = (amount: number) => {
      if (amount <= 0) return;
      if (!attack.planeswalker) {
        events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, amount, true));
        return;
      }
      let rest = amount;
      if (pwAlive) {
        const toPw = overPw ? Math.min(rest, Math.max(0, pw!.counters.loyalty ?? 0)) : rest;
        rest -= toPw;
        if (toPw > 0) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: pw!.iid }, toPw, true));
      } else if (!overPw) rest = 0;
      if (rest > 0 && overPw) events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, rest, true));
    };
    if (!wasBlocked) {
      hitDefender(dmg);
      continue;
    }
    const deathtouch = hasKeyword(db, state, attacker, "Deathtouch");
    blockers.forEach((blocker, i) => {
      const lethal = deathtouch ? 1 : Math.max(0, toughness(db, state, blocker) - blocker.damage);
      const last = i === blockers.length - 1;
      const amount = last && !trample ? dmg : Math.min(dmg, lethal);
      dmg -= amount;
      if (!protectedFrom(db, blocker, cardData(db, attacker).colors, state)) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: blocker.iid }, amount, true));
    });
    if (dmg > 0 && trample) hitDefender(dmg);
  }
  for (const e of events) e();
  if (firstStrikeStep) combat.struckFirst = struck;
}

// ───────────────────────── Actions basées sur l'état ─────────────────────────

/** Morts des créatures, planeswalkers sans loyauté, sagas terminées… : vrai si quelque chose a changé. */
function checkPermanents(db: CardDb, state: GameState): boolean {
  let changed = false;
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (!inst || inst.copyPending) continue;
    const card = cardData(db, inst);
    if (isCreature(card)) {
      const t = toughness(db, state, inst);
      const indestructible = hasKeyword(db, state, inst, "Indestructible");
      if (t <= 0 || (!indestructible && (inst.damage >= t || (inst.deathtouched && inst.damage > 0)))) {
        if (t > 0 && regenerate(state, inst)) {
          changed = true;
          continue;
        }
        moveCard(state, iid, "graveyard");
        log(state, `${inst.name} meurt.`);
        changed = true;
        continue;
      }
    }
    if (isPlaneswalker(card) && (inst.counters.loyalty ?? 0) <= 0) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} n'a plus de loyauté.`);
      changed = true;
      continue;
    }
    // Saga terminée (dernier chapitre résolu) : sacrifiée.
    const saga = scriptFor(db, card).etb.saga;
    const sagaBusy = state.stack.some((x) => x.source === iid) || state.triggers.some((x) => x.source === iid) || state.events.some((e) => e.kind === "lore" && e.iid === iid);
    if (saga && (inst.counters.lore ?? 0) >= saga && !sagaBusy) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} : dernier chapitre, la saga est sacrifiée.`);
      changed = true;
      continue;
    }
    if (inst.attachedTo && state.cards[inst.attachedTo]?.zone !== "battlefield") delete inst.attachedTo;
    if (inst.enchantedPlayer !== undefined && (!state.players[inst.enchantedPlayer] || state.players[inst.enchantedPlayer].lost)) delete inst.enchantedPlayer;
    // Une aura qui n'enchante plus rien va au cimetière.
    if (!inst.attachedTo && inst.enchantedPlayer === undefined && card.typeLine.includes("Aura")) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} n'enchante plus rien et va au cimetière.`);
      changed = true;
      continue;
    }
  }
  return changed;
}

/** Mesmeric Orb : repère les permanents qui se sont dégagés (par n'importe quel effet) depuis la dernière vérification. */
function trackUntaps(state: GameState) {
  if (!state.battlefield.some((i) => state.cards[i]?.name === "Mesmeric Orb")) {
    delete state.tappedMemo;
    return;
  }
  const before = new Set(state.tappedMemo ?? []);
  const now: string[] = [];
  for (const iid of state.battlefield) {
    const c = state.cards[iid];
    if (!c) continue;
    if (c.tapped) now.push(iid);
    else if (before.has(iid)) state.events.push({ kind: "permanentUntapped", iid, player: c.controller });
  }
  state.tappedMemo = now;
}

export function checkStateBased(db: CardDb, state: GameState) {
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    for (const p of state.players) {
      if (p.lost) continue;
      const reasons: string[] = [];
      if (p.life <= 0) reasons.push(isTwoHeaded(state) ? "son équipe n'a plus de points de vie" : "n'a plus de points de vie");
      if (p.poison >= (isTwoHeaded(state) ? TWO_HEADED_POISON : 10)) reasons.push(isTwoHeaded(state) ? `son équipe a ${TWO_HEADED_POISON} marqueurs poison` : "a 10 marqueurs poison");
      if (p.drewFromEmpty) reasons.push("a dû piocher dans une bibliothèque vide");
      if (p.lostReason) reasons.push(p.lostReason);
      const cmd = Object.entries(p.commanderDamage).find(([, d]) => d >= 21);
      if (cmd) reasons.push(`a reçu 21 blessures de ${state.cards[cmd[0]]?.name ?? "commandant"}`);
      if (reasons.length && state.step !== "mulligan") {
        p.lost = true;
        changed = true;
        log(state, `${p.name} perd la partie : ${reasons[0]}.`);
        // Troll à deux têtes : une équipe gagne ou perd ensemble (810.8a).
        const mates = teamOf(state, p.id).filter((id) => id !== p.id && !state.players[id].lost);
        for (const id of mates) {
          state.players[id].lost = true;
          log(state, `${state.players[id].name} perd la partie avec son coéquipier.`);
        }
        for (const id of [p.id, ...mates]) removePlayerCards(state, id);
        for (const id of [p.id, ...mates]) afterPlayerLeft(db, state, id);
      }
    }
    trackUntaps(state);
    // Nim Deathmantle : la créature équipée est un Zombie noir tant qu'elle reste équipée.
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      if (!inst) continue;
      const equipped = state.battlefield.some((o) => state.cards[o]?.attachedTo === iid && state.cards[o].name === "Nim Deathmantle" && !state.cards[o].suppressed);
      if (equipped && !inst.nimZombie) inst.nimZombie = true;
      else if (!equipped && inst.nimZombie) delete inst.nimZombie;
    }
    // Contrôle « tant que » : Mind Flayer, Sower of Temptation, Dragonlord Silumgar, Control Magic, Treachery.
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      const cs = inst?.controlSource;
      if (!inst || !cs) continue;
      const src = state.cards[cs.iid];
      const srcIn = src?.zone === "battlefield";
      if (cs.aura) {
        // L'aura décide : son contrôleur actuel contrôle la créature enchantée.
        if (srcIn && src.attachedTo === inst.iid) {
          if (inst.controller !== src.controller) {
            inst.controller = src.controller;
            inst.sick = true;
            cs.player = src.controller;
            log(state, `${inst.name} passe sous le contrôle de ${state.players[src.controller].name} (${src.name}).`);
            changed = true;
          }
          continue;
        }
      } else if (srcIn && (!cs.whileControlled || src.controller === cs.player)) continue;
      delete inst.controlSource;
      if (inst.controller === cs.player || inst.controller === src?.controller) {
        inst.controller = inst.owner;
        inst.sick = true;
        log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
      }
      changed = true;
    }
    // Vedalken Shackles : le contrôle prend fin quand il se dégage ou quitte le champ de bataille.
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      if (!inst?.heldBy) continue;
      const holder = state.cards[inst.heldBy];
      if (holder?.zone === "battlefield" && holder.tapped) continue;
      delete inst.heldBy;
      inst.controller = inst.owner;
      inst.sick = true;
      log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
      changed = true;
    }
    if (withStaticScope(state, () => checkPermanents(db, state))) changed = true;
    const seen = new Map<string, string>();
    for (const iid of [...state.battlefield].reverse()) {
      const inst = state.cards[iid];
      if (!inst || !(isLegendary(cardData(db, inst)) || isRingBearer(state, inst))) continue;
      // Sliver Gravemother : la règle des légendes ne s'applique pas aux Slivers.
      if (isSliverCard(cardData(db, inst)) && battlefieldOf(state, inst.controller).some((i) => i.name === "Sliver Gravemother")) continue;
      // Hall of Echoes : la règle des légendes ne s'applique pas à ses permanents ce tour-ci.
      if (state.players[inst.controller]?.noLegendRuleTurn === state.turn) continue;
      // Nom réel de la carte : une copie (Phyrexian Metamorph…) porte le nom de ce qu'elle copie.
      const key = `${inst.controller}:${cardData(db, inst).name}`;
      if (seen.has(key)) {
        moveCard(state, iid, "graveyard");
        log(state, `${cardData(db, inst).name} : règle des légendes, l'ancien exemplaire va au cimetière.`);
        changed = true;
      } else seen.set(key, iid);
    }
  }
  const alive = livingPlayers(state);
  const aliveTeams = new Set(alive.map((p) => teamOf(state, p.id)[0]));
  if (aliveTeams.size <= 1 && state.winner === null && state.step !== "mulligan") {
    state.winner = alive[0]?.id ?? -1;
    state.step = "gameOver";
    state.pending = null;
    state.queue = [];
    if (alive[0]) log(state, isTwoHeaded(state) ? `${teamName(state, alive[0].id)} gagnent la partie !` : `${alive[0].name} gagne la partie !`);
  }
}

function removePlayerCards(state: GameState, player: number) {
  // Créatures contrôlées par le joueur qui part : elles quittent le combat (changement de contrôle).
  const leavingCtrl = (iid: string) => state.cards[iid]?.controller === player;
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.defender !== player && state.cards[a.attacker]?.owner !== player && !leavingCtrl(a.attacker));
    const attackers = new Set(state.combat.attacks.map((a) => a.attacker));
    state.combat.blocks = state.combat.blocks.filter((b) => attackers.has(b.attacker) && state.cards[b.blocker]?.owner !== player && !leavingCtrl(b.blocker));
  }
  // Ses cartes quittent la partie (règle 800.4a).
  state.battlefield = state.battlefield.filter((iid) => state.cards[iid]?.owner !== player);
  // Cimetière, exil, main, bibliothèque et zone de commandement quittent aussi la partie : on ne peut plus les cibler.
  const gone = state.players[player];
  for (const zone of [gone.graveyard, gone.exile, gone.hand, gone.library, gone.command]) {
    for (const iid of zone.splice(0)) if (state.cards[iid]) state.cards[iid].zone = "gone" as never; // hors partie
  }
  state.stack = state.stack.filter((s) => s.controller !== player);
  state.triggers = state.triggers.filter((s) => s.controller !== player);
  const present = new Set(state.battlefield);
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    if (!inst) continue;
    // Équipements et auras attachés à un permanent qui a quitté la partie.
    if (inst.attachedTo && !present.has(inst.attachedTo)) delete inst.attachedTo;
    if (inst.controller === inst.owner) {
      delete inst.eotControl;
      continue;
    }
    // Les effets de contrôle qu'il a créés prennent fin : le permanent revient à son propriétaire.
    const sourceGone = (src?: string) => !!src && (!present.has(src) || state.cards[src]?.owner === player);
    const back = inst.controller === player || inst.eotControl === player || sourceGone(inst.heldBy) || sourceGone(inst.stolenBy);
    if (!back) continue;
    if (inst.stolenBy) delete inst.suppressed;
    delete inst.stolenBy;
    delete inst.heldBy;
    delete inst.eotControl;
    inst.controller = inst.owner;
    inst.sick = true;
    log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
  }
}

function afterPlayerLeft(db: CardDb, state: GameState, player: number) {
  if (new Set(livingPlayers(state).map((p) => teamOf(state, p.id)[0])).size <= 1) return;
  state.queue = state.queue.filter((q) => q.player !== player);
  if (state.pending?.player === player) {
    state.pending = null;
    if (state.step === "mulligan") {
      keepHand(db, state, player);
      return;
    }
  }
  if (state.activePlayer === player) {
    state.combat = null;
    state.stack = [];
    state.activePlayer = nextTurnPlayer(state, player);
    state.turn++;
    beginTurn(db, state);
    return;
  }
  if (state.priority === player) state.priority = nextPlayer(state, player);
  if (state.step === "declareBlockers" && state.combat && !state.pending) {
    const next = defendersToAsk(state);
    if (next.length) state.pending = { kind: "declareBlockers", player: next[0] };
  }
}

// ───────────────────────── Aides pour l'interface ─────────────────────────

export function whoMustAct(state: GameState): number | null {
  if (state.winner !== null) return null;
  return state.pending ? state.pending.player : state.priority;
}

export function playableLands(db: CardDb, state: GameState, player: number): string[] {
  const p = state.players[player];
  if (state.pending || !hasPriority(state, player) || !isSorcerySpeed(state, player) || p.landsPlayed >= landLimit(db, state, player)) return [];
  const exiled = state.players.flatMap((q) => q.exile).filter((iid) => playableBy(state, player, state.cards[iid]) && !state.cards[iid].playable?.spellOnly);
  const extra = [...p.library.slice(0, 1), ...p.graveyard].filter((iid) => landSourceOk(db, state, player, state.cards[iid]));
  return [...p.hand, ...exiled, ...extra].filter((iid) => landFaces(db, state.cards[iid]).length > 0);
}

/** Cartes en exil que ce joueur peut jouer (aventure, Laelia, complot…). */
export function playableExile(state: GameState, player: number): string[] {
  return state.players
    .flatMap((q) => [...q.exile, ...q.graveyard])
    .filter((iid) => playableBy(state, player, state.cards[iid]) || (state.cards[iid].foretoldTurn !== undefined && state.cards[iid].owner === player && state.cards[iid].zone === "exile"));
}

export function manaSources(db: CardDb, state: GameState, player: number): { iid: string; colors: ManaColor[] }[] {
  return battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) && !revoked(db, state, inst))
    .map((inst) => ({ iid: inst.iid, colors: [...new Set(manaOptions(db, state, inst).flatMap((a) => a.colors))] }))
    .filter((s) => s.colors.length > 0);
}

export function blockersFor(db: CardDb, state: GameState, player: number, attacker: string): string[] {
  const att = state.cards[attacker];
  return battlefieldOf(state, player)
    .filter((inst) => canBlock(db, state, inst, att))
    .map((i) => i.iid);
}

/**
 * Choisit automatiquement les sources de mana à engager pour payer un coût.
 * Renvoie la liste des engagements, ou null si c'est impossible.
 */
export function planManaPayment(
  db: CardDb,
  state: GameState,
  player: number,
  manaCost: string,
  adjustIn: number,
  opts: PayOpts = {},
): { iid: string; color: ManaColor }[] | null {
  const { cost, adjust } = reducedCost(manaCost, adjustIn, opts.colored);
  anyTypeForCreatures(db, state, player, cost, opts.spell);
  const p = state.players[player];
  // Sources utilisables : mana réservé seulement s'il sert à ce sort ; celles qui coûtent des PV en dernier.
  const sources = battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) && !revoked(db, state, inst))
    .map((inst) => {
      const abilities = manaOptions(db, state, inst).filter((a) => (!a.only || manaQualifies(db, a.only, opts.spell, opts.abilitySource)) && !(a.life && lifeLocked(state, player)));
      return { iid: inst.iid, abilities, colors: [...new Set(abilities.flatMap((a) => a.colors))], life: abilities.every((a) => a.life || a.pain) };
    })
    .filter((s) => s.colors.length > 0);
  const plan: { iid: string; color: ManaColor }[] = [];
  const pool = { ...p.manaPool };
  for (const r of p.restricted) if (manaQualifies(db, r.only, opts.spell, opts.abilitySource)) pool[r.color] += r.n;
  const used = new Set<string>();
  // La source de la capacité ne se paie elle-même qu'en dernier recours (Mishra's Factory engagée ne pourrait plus attaquer).
  // À égalité, on garde les sources des couleurs que demandent les autres cartes de la main
  // (Animar payé avec Volcanic Island plutôt qu'avec Taiga quand des elfes à {G} attendent).
  const demand: Partial<Record<ManaColor, number>> = {};
  for (const iid of p.hand) {
    if (iid === opts.spell?.iid) continue;
    const c = state.cards[iid];
    const mc = c ? (() => { try { return cardData(db, c).manaCost ?? ""; } catch { return ""; } })() : "";
    for (const m of mc.matchAll(/\{([WUBRG])\}/g)) demand[m[1] as ManaColor] = (demand[m[1] as ManaColor] ?? 0) + 1;
  }
  const kept = (s: (typeof sources)[number]) => Math.min(0.9, 0.01 * s.colors.reduce((n, c) => n + (demand[c] ?? 0), 0));
  const rank = (s: (typeof sources)[number]) => s.colors.length + kept(s) + (s.life ? 10 : 0) + (s.iid === opts.abilitySource?.iid ? 100 : 0);
  const take = (color: ManaColor): boolean => {
    const s = sources.filter((s) => !used.has(s.iid) && s.colors.includes(color)).sort((a, b) => rank(a) - rank(b))[0];
    if (!s) return false;
    used.add(s.iid);
    plan.push({ iid: s.iid, color });
    pool[color] += s.abilities.find((a) => a.colors.includes(color))?.amount ?? 1;
    return true;
  };
  const need: Partial<Record<ManaColor, number>> = { ...cost.colored };
  for (const [color, n] of Object.entries(need) as [ManaColor, number][]) {
    while (pool[color] < n) if (!take(color)) return null;
  }
  for (const c of cost.phyrexian) {
    need[c] = (need[c] ?? 0) + 1;
    if (pool[c] < need[c]!) take(c);
  }
  for (const options of cost.hybrid) {
    const colors = options.filter((o) => /^[WUBRG]$/.test(o)) as ManaColor[];
    if (!colors.some((c) => pool[c] > (need[c] ?? 0)) && !colors.some((c) => take(c)) && !options.includes("2")) return null;
  }
  // {S} : il faut du mana venu de sources neige.
  const snow: Partial<Record<ManaColor, number>> = { ...(p.snowPool ?? {}) };
  const snowIn = () => (Object.keys(pool) as ManaColor[]).reduce((n, c) => n + Math.min(snow[c] ?? 0, pool[c]), 0);
  while (snowIn() < (cost.snow ?? 0)) {
    const s = sources.filter((s) => !used.has(s.iid) && cardData(db, state.cards[s.iid]).typeLine.includes("Snow")).sort((a, b) => rank(a) - rank(b))[0];
    if (!s) return null;
    const color = s.colors[0];
    const before = pool[color];
    take(color);
    snow[color] = (snow[color] ?? 0) + (pool[color] - before);
  }
  const enough = () => payCost(pool, cost, adjust, p.life, snow) !== null;
  let guard = 0;
  while (!enough() && guard++ < 40) {
    const s = sources
      .filter((s) => !used.has(s.iid))
      .sort((a, b) => (b.colors.includes("C") ? 1 : 0) - (a.colors.includes("C") ? 1 : 0) || rank(a) - rank(b))[0];
    if (!s) return null;
    take(s.colors[0]);
  }
  return enough() ? plan : null;
}

export function planAutoTap(db: CardDb, state: GameState, player: number, iid: string, x = 0, mode?: string): { iid: string; color: ManaColor }[] | null {
  const inst = state.cards[iid];
  return planManaPayment(db, state, player, spellManaCost(db, inst, mode), genericAdjustment(db, state, player, inst, x, mode), {
    spell: inst,
    colored: coloredReduction(db, state, player, inst),
  });
}

export { isCreature, isLand };

// ───────────────────────── Choix communs ─────────────────────────

defineChoice("chooseType", (_db, state, _player, answer, data) => {
  const inst = state.cards[data.iid as string];
  const type = (data.modes as string[])[answer.mode ?? 0];
  if (!inst || !type) return;
  inst.chosenType = type;
  log(state, `${inst.name} : type choisi « ${type} ».`);
});

defineChoice("readAhead", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  const n = (answer.mode ?? 0) + 1;
  inst.counters.lore = n;
  log(state, `${playerName(state, player)} commence ${inst.name} au chapitre ${n}.`);
  state.events.push({ kind: "lore", iid, player, amount: n });
});

defineChoice("scry1", (_db, state, player, answer, data) => {
  if (answer.yes) {
    moveCard(state, data.iid as string, "library", "bottom");
    log(state, `${playerName(state, player)} met une carte au-dessous de sa bibliothèque.`);
  } else log(state, `${playerName(state, player)} laisse la carte sur le dessus.`);
});

defineChoice("replicate", (db, state, player, answer, data) => {
  const n = answer.mode ?? 0;
  const original = state.stack.find((s) => s.id === data.item);
  if (!n || !original) return;
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    if (!autoPay(db, state, player, data.cost as string)) break;
    ids.push(copySpell(state, original, player).id);
  }
  if (ids.length < n) log(state, `Pas assez de mana : seulement ${ids.length} copie(s).`);
  // Réplique : on peut choisir de nouvelles cibles pour les copies.
  offerNewTargets(db, state, player, ids);
});

/**
 * « Tout engager » : engage chaque permanent qui produit du mana sans coût supplémentaire
 * (ni points de vie, ni sacrifice), en prenant la capacité qui donne le plus de mana.
 * Les couleurs sont réparties en donnant à chaque source la couleur la moins présente.
 */
export function planTapAll(db: CardDb, state: GameState, player: number): { iid: string; color: ManaColor }[] {
  const pool = { ...state.players[player].manaPool };
  const plan: { iid: string; color: ManaColor }[] = [];
  for (const inst of battlefieldOf(state, player)) {
    if (inst.tapped || revoked(db, state, inst)) continue;
    if (isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) continue;
    const options = manaOptions(db, state, inst).filter((a) => !a.life && !a.sacrifice && a.colors.length > 0);
    if (!options.length) continue;
    const best = options.sort((a, b) => b.amount - a.amount || (a.only ? 1 : 0) - (b.only ? 1 : 0))[0];
    const color = [...best.colors].sort((a, b) => pool[a] - pool[b])[0];
    plan.push({ iid: inst.iid, color });
    if (best.all) for (const c of best.all) pool[c]++;
    else pool[color] += best.amount;
  }
  return plan;
}

// ───────────────────────── Nouvelles cibles pour les copies ─────────────────────────

/** Indications pour l'IA sur l'effet des copies (ex. Grapeshot : 1 blessure chacune). */
export interface CopyHint {
  damage?: number;
}

/** Les cibles d'une copie : celles du sort ou de la capacité d'origine. */
function copySpecs(db: CardDb, state: GameState, item: StackItem): TargetSpec[] {
  if (item.ability || item.iid) return stackItemSpecs(db, state, item);
  const card = lookupCard(db, item.name);
  const alt = card ? findAlt(db, card, item.data?.castMode as string | undefined) : undefined;
  if (alt) return alt.targets;
  return card ? (scriptFor(db, card).spell?.targets ?? []) : [];
}

/** Nom d'une cible dans un menu : avec les points de vie d'un joueur, le contrôleur d'une carte. */
export function targetChoiceLabel(state: GameState, t: Target): string {
  if (t.kind === "player") return `${playerName(state, t.player)} (${state.players[t.player]?.life ?? 0} PV)`;
  const inst = state.cards[t.iid];
  if (!inst) return "?";
  return `${inst.name} (${inst.zone === "stack" ? "sort de " : ""}${playerName(state, inst.controller)})`;
}

const sameTarget = (a: Target | undefined, b: Target | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

function copyOptions(db: CardDb, state: GameState, player: number, item: StackItem, idx: number): Target[] {
  const spec = copySpecs(db, state, item)[idx];
  if (!spec) return [];
  const current = item.targets[idx];
  return possibleTargets(state, db, spec, player, item.source).filter((t) => !sameTarget(t, current));
}

function retarget(state: GameState, item: StackItem, idx: number, t: Target) {
  item.targets[idx] = t;
  item.label = `${item.label.replace(/ → .*$/, "")} → ${item.targets.map((x) => describeTarget(state, x)).join(", ")}`;
  state.events.push(t.kind === "card" ? { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id } : { kind: "targeted", player: t.player, controller: item.controller, item: item.id });
}

/**
 * « Vous pouvez choisir de nouvelles cibles pour les copies » (tempête, réplique, Narset's Reversal…).
 * Avec plusieurs copies d'un sort à une cible, une première question permet de tout régler d'un coup
 * (toutes gardent la cible, toutes sur une autre cible) ou de choisir copie par copie.
 */
export function offerNewTargets(db: CardDb, state: GameState, player: number, itemIds: string[], hint: CopyHint = {}) {
  const ids = itemIds.filter((id) => state.stack.some((s) => s.id === id));
  if (!ids.length) return;
  const first = state.stack.find((s) => s.id === ids[0])!;
  if (ids.length > 1 && copySpecs(db, state, first).length === 1) {
    const options = copyOptions(db, state, player, first, 0);
    if (!options.length) return;
    const current = first.targets[0];
    const keep = current ? [`Toutes gardent la cible : ${targetChoiceLabel(state, current)}`] : [];
    const p: Pending = {
      kind: "chooseMode",
      player,
      prompt: `${ids.length} copies de ${first.name} : quelles cibles ?`,
      modes: [...keep, "Choisir la cible de chaque copie", ...options.map((t) => `Toutes sur : ${targetChoiceLabel(state, t)}`)],
      key: "copyTargetsAll",
      data: { ids, options, keep: keep.length, hint },
    };
    if (state.pending) state.queue.push(p);
    else state.pending = p;
    return;
  }
  askCopyTarget(db, state, player, ids, 0, 0, hint);
}

/** Question suivante « copie par copie » (copie `pos`, cible `idx`), en sautant celles sans autre cible possible. */
function askCopyTarget(db: CardDb, state: GameState, player: number, ids: string[], pos: number, idx: number, hint: CopyHint) {
  for (; pos < ids.length; pos++, idx = 0) {
    const item = state.stack.find((s) => s.id === ids[pos]);
    if (!item) continue;
    const specs = copySpecs(db, state, item);
    for (; idx < specs.length; idx++) {
      const options = copyOptions(db, state, player, item, idx);
      if (!options.length) continue;
      const current = item.targets[idx];
      const keep = current ? [`Garder la cible : ${targetChoiceLabel(state, current)}`] : [];
      const rest = ids.length - pos - 1;
      const stop = rest > 0 && current ? [`Garder la cible pour celle-ci et les ${rest} suivante${rest > 1 ? "s" : ""}`] : [];
      const which = ids.length > 1 ? ` (copie ${pos + 1}/${ids.length})` : "";
      const what = specs.length > 1 ? ` — ${specs[idx].label.replace(/^Cible : /, "")}` : "";
      const p: Pending = {
        kind: "chooseMode",
        player,
        prompt: `${item.label}${which}${what} : choisir une nouvelle cible ?`,
        modes: [...keep, ...options.map((t) => targetChoiceLabel(state, t)), ...stop],
        key: "newTarget",
        data: { ids, pos, idx, options, keep: keep.length, stop: stop.length, hint },
      };
      if (state.pending) state.queue.push(p);
      else state.pending = p;
      return;
    }
  }
}

defineChoice("copyTargetsAll", (db, state, player, answer, data) => {
  const ids = data.ids as string[];
  const keep = data.keep as number;
  const mode = answer.mode ?? 0;
  if (mode < keep) {
    log(state, `Les copies gardent leur cible.`);
    return;
  }
  if (mode === keep) {
    askCopyTarget(db, state, player, ids, 0, 0, (data.hint ?? {}) as CopyHint);
    return;
  }
  const t = (data.options as Target[])[mode - keep - 1];
  if (!t) return;
  let name = "";
  for (const id of ids) {
    const item = state.stack.find((s) => s.id === id);
    if (!item) continue;
    retarget(state, item, 0, t);
    name = item.name;
  }
  log(state, `Nouvelle cible pour les copies de ${name} : ${describeTarget(state, t)}.`);
});

defineChoice("newTarget", (db, state, player, answer, data) => {
  const ids = (data.ids as string[] | undefined) ?? [data.item as string];
  const pos = (data.pos as number | undefined) ?? 0;
  const idx = (data.idx as number) ?? 0;
  const keep = data.keep as number;
  const options = data.options as Target[];
  const mode = answer.mode ?? 0;
  // « Garder la cible pour celle-ci et les suivantes » : on s'arrête là.
  if ((data.stop as number | undefined) && mode >= keep + options.length) return;
  const item = state.stack.find((s) => s.id === ids[pos]);
  const t = mode >= keep ? options[mode - keep] : undefined;
  if (item && t) {
    retarget(state, item, idx, t);
    log(state, `Nouvelle cible pour ${item.name} : ${describeTarget(state, t)}.`);
  }
  askCopyTarget(db, state, player, ids, pos, idx + 1, (data.hint ?? {}) as CopyHint);
});
