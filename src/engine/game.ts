// Cœur du moteur : création de la partie et application des actions des joueurs.
// applyAction ne modifie jamais l'état reçu : il renvoie un nouvel état.
import { lookupCard, type CardDb } from "../shared/cards.ts";
import { STARTING_LIFE, type Format } from "../shared/deckValidation.ts";
import "./compile.ts";
import "./cards/index.ts";
import { choiceHandler, costOf, defineChoice, scriptFor, type ActivatedAbility, type EffectCtx, type TriggeredAbility } from "./cardScripts.ts";
import {
  battlefieldOf,
  canBlock,
  cardData,
  cardHasType,
  grantsFor,
  isSliverCard,
  subtypes,
  hasFlash,
  hasKeyword,
  isCreature,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  power,
  protectedFrom,
  toughness,
} from "./characteristics.ts";
import { finishSearch } from "./effects.ts";
import { abilityByKey, abilityOf, emit, flushTriggers, processEvents, pushTrigger } from "./events.ts";
import { emptyPool, manaAbilities, parseCost, payCost, type ManaAbility, type ParsedCost } from "./mana.ts";
import { addCounters, createToken, dealDamage, regenerate, describeTarget, drawCards, livingPlayers, log, moveCard, nextPlayer, playerName, random, shuffle } from "./ops.ts";
import { isValidTarget, possibleTargets } from "./targets.ts";
import type { Action, CardInstance, GameState, ManaColor, Pending, PlayerSetup, RestrictedMana, StackItem, Step, Target } from "./types.ts";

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
      life: STARTING_LIFE[format],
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

  state.activePlayer = Math.floor(random(state) * state.players.length);
  for (const p of state.players) {
    shuffle(state, p.library);
    drawCards(state, p.id, 7);
  }
  state.events = [];
  log(state, `${playerName(state, state.activePlayer)} commence.`);
  state.pending = { kind: "mulligan", player: state.activePlayer };
  state.priority = state.activePlayer;
  return state;
}

// ───────────────────────── Actions ─────────────────────────

export function applyAction(db: CardDb, prev: GameState, action: Action): GameState {
  const state: GameState = structuredClone(prev);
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

  if (state.priority !== action.player) throw new RuleError(`Ce n'est pas à ${p.name} d'agir.`);

  switch (action.type) {
    case "pass":
      state.passes++;
      if (state.passes >= livingPlayers(state).length) {
        state.passes = 0;
        if (state.stack.length) resolveTop(db, state);
        else advanceStep(db, state);
      } else {
        state.priority = nextPlayer(state, state.priority);
      }
      settle(db, state);
      return state;
    case "playLand":
      playLand(db, state, action.player, action.iid);
      break;
    case "tapForMana":
      tapForMana(db, state, action.player, action.iid, action.color);
      settle(db, state);
      return state;
    case "cast":
      castSpell(db, state, action.player, action.iid, action.x ?? 0, action.targets ?? [], action.mode);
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
    case "concede":
      p.lost = true;
      log(state, `${p.name} abandonne.`);
      removePlayerCards(state, p.id);
      afterPlayerLeft(db, state, p.id);
      return true;
    case "manualLife":
      state.players[action.target].life += action.delta;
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
      addCounters(state, inst.iid, action.counter, action.delta);
      log(state, `${p.name} ${action.delta > 0 ? "ajoute" : "retire"} un marqueur ${action.counter} sur ${inst.name}.`, true);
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
        finishCleanup(db, state);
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
}

// ───────────────────────── Tours et étapes ─────────────────────────

function beginTurn(db: CardDb, state: GameState) {
  const p = state.players[state.activePlayer];
  if (p.protectedUntilNextTurn) {
    p.protectedUntilNextTurn = false;
    log(state, `La protection de ${p.name} prend fin.`);
  }
  p.landsPlayed = 0;
  p.extraLands = 0;
  for (const q of state.players) q.spellsCast = 0;
  for (const inst of Object.values(state.cards)) inst.activations = {};
  log(state, `— Tour ${state.turn} : ${p.name} —`);
  enterStep(db, state, "untap");
}

function enterStep(db: CardDb, state: GameState, step: Step) {
  state.step = step;
  state.passes = 0;
  state.priority = state.activePlayer;
  for (const p of state.players) {
    p.manaPool = emptyPool();
    p.restricted = [];
    p.ancestry = 0;
  }
  const active = state.players[state.activePlayer];

  switch (step) {
    case "untap":
      // Les permanents hors phase reviennent avant le dégagement.
      for (const iid of [...state.phased]) {
        if (state.cards[iid]?.controller !== active.id) continue;
        state.phased.splice(state.phased.indexOf(iid), 1);
        state.battlefield.push(iid);
      }
      for (const inst of battlefieldOf(state, active.id)) {
        if (!/doesn't untap during your untap step/i.test(cardData(db, inst).oracleText)) inst.tapped = false;
        inst.sick = false;
      }
      return enterStep(db, state, "upkeep");
    case "upkeep":
      state.events.push({ kind: "upkeep", player: active.id });
      return;
    case "draw": {
      const skip = state.turn === 1 && state.players.length === 2;
      if (!skip) drawCards(state, active.id, 1);
      return;
    }
    case "beginCombat":
      state.combat = { attacks: [], blocks: [], blockersDeclared: [], attackersDeclared: false, struckFirst: [] };
      return;
    case "declareAttackers":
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
    case "end":
      for (const inst of state.battlefield.map((i) => state.cards[i])) {
        if (inst?.sacrificeAtEnd) {
          log(state, `${inst.name} est sacrifié à la fin du tour.`);
          moveCard(state, inst.iid, "graveyard");
        }
      }
      state.events.push({ kind: "endStep", player: active.id });
      return;
    case "cleanup": {
      const excess = active.hand.length - 7;
      if (excess > 0) {
        state.pending = { kind: "discard", player: active.id, count: excess };
        return;
      }
      return finishCleanup(db, state);
    }
  }
}

function finishCleanup(db: CardDb, state: GameState) {
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    inst.damage = 0;
    inst.deathtouched = false;
    inst.boost = [0, 0];
    inst.grants = [];
    inst.regen = 0;
    delete inst.mustAttack;
  }
  state.combat = null;
  state.activePlayer = nextPlayer(state, state.activePlayer);
  state.turn++;
  beginTurn(db, state);
}

function advanceStep(db: CardDb, state: GameState) {
  let i = STEP_ORDER.indexOf(state.step) + 1;
  if (state.step === "declareAttackers" && !state.combat?.attacks.length) i = STEP_ORDER.indexOf("endCombat");
  enterStep(db, state, STEP_ORDER[i]);
}

function defendersToAsk(state: GameState): number[] {
  const combat = state.combat!;
  const attacked = [...new Set(combat.attacks.map((a) => a.defender))];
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
  return state.activePlayer === player && (state.step === "main1" || state.step === "main2") && state.stack.length === 0;
}

/** Règles d'arrivée sur le champ de bataille (engagé, shockland, marqueurs). */
function applyEtbRules(db: CardDb, state: GameState, iid: string, x: number, forcedTapped = false) {
  const inst = state.cards[iid];
  const rules = scriptFor(db, cardData(db, inst)).etb;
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
  if (rules.tapped && !(rules.untappedIf && rules.untappedIf(db, state, inst.controller))) inst.tapped = true;
}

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

function playLand(db: CardDb, state: GameState, player: number, iid: string) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (inst.zone !== "hand" || inst.owner !== player) throw new RuleError("Cette carte n'est pas dans ta main.");
  if (!isLand(cardData(db, inst))) throw new RuleError("Ce n'est pas un terrain.");
  if (!isSorcerySpeed(state, player)) throw new RuleError("Un terrain se joue pendant ta phase principale, pile vide.");
  if (p.landsPlayed >= 1 + p.extraLands) throw new RuleError("Tu as déjà joué un terrain ce tour-ci.");
  moveCard(state, iid, "battlefield");
  state.cards[iid].sick = false;
  p.landsPlayed++;
  log(state, `${p.name} joue ${inst.name}.`);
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
  const card = cardData(db, inst);
  const out: ManaAbility[] = [...manaAbilities(card)];
  const text = card.faces ? card.faces[0].oracleText : card.oracleText;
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
    } else if (/^\{T\}, Pay 1 life: Add one mana of any color\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, life: 1 });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a Sliver spell\./.test(line)) {
      out.push({ colors: WUBRG, amount: 1, only: "sliver" });
    } else if (/^\{T\}: Add one mana of any color\. Spend this mana only to cast a creature spell of the chosen type/.test(line) && inst.chosenType) {
      out.push({ colors: WUBRG, amount: 1, only: `type:${inst.chosenType}` });
    }
  }
  if (inst.zone === "battlefield" && grantsFor(db, state, inst).some((g) => g.st.manaAny)) out.push({ colors: WUBRG, amount: 1 });
  return out.filter((a) => a.colors.length > 0);
}

/** Le mana réservé `only` peut-il servir à lancer ce sort ? */
export function manaQualifies(db: CardDb, only: string, spell: CardInstance | undefined): boolean {
  if (!spell) return false;
  const card = cardData(db, spell);
  if (only === "sliver") return isSliverCard(card);
  if (only.startsWith("type:")) return isCreature(card) && cardHasType(card, only.slice(5));
  return false;
}

function tapForMana(db: CardDb, state: GameState, player: number, iid: string, color: ManaColor) {
  const inst = getCard(state, iid);
  if (inst.zone !== "battlefield" || inst.controller !== player) throw new RuleError("Tu ne contrôles pas ce permanent.");
  if (inst.tapped) throw new RuleError(`${inst.name} est déjà engagé.`);
  const card = cardData(db, inst);
  if (isCreature(card) && inst.sick && !hasKeyword(db, state, inst, "Haste")) throw new RuleError(`${inst.name} vient d'arriver (mal d'invocation).`);
  // On préfère une capacité sans restriction ni coût en points de vie.
  const ability = manaOptions(db, state, inst)
    .filter((a) => a.colors.includes(color))
    .sort((a, b) => (a.only ? 1 : 0) + (a.life ? 2 : 0) - ((b.only ? 1 : 0) + (b.life ? 2 : 0)))[0];
  if (!ability) throw new RuleError(`${inst.name} ne produit pas ce mana.`);
  const p = state.players[player];
  if (ability.life) {
    if (p.protectedUntilNextTurn) throw new RuleError("Ton total de points de vie ne peut pas changer.");
    p.life -= ability.life;
  }
  inst.tapped = true;
  if (ability.only) {
    const entry = p.restricted.find((r) => r.color === color && r.only === ability.only);
    if (entry) entry.n += ability.amount;
    else p.restricted.push({ color, n: ability.amount, only: ability.only });
  } else p.manaPool[color] += ability.amount;
  if (inst.name === "Path of Ancestry") p.ancestry = (p.ancestry ?? 0) + 1;
  state.events.push({ kind: "tapped", iid, player });
}

// ───────────────────────── Sorts et pile ─────────────────────────

export function commanderTax(state: GameState, inst: CardInstance): number {
  return inst.zone === "command" ? 2 * (state.players[inst.owner].commanderCasts[inst.iid] ?? 0) : 0;
}

/** Réductions de coût (Etherium Sculptor, Animar…) pour ce sort. */
export function costReduction(db: CardDb, state: GameState, player: number, spell: CardInstance): number {
  let n = 0;
  for (const src of state.battlefield.map((i) => state.cards[i])) {
    if (!src) continue;
    for (const r of scriptFor(db, cardData(db, src)).costReductions) {
      if (src.controller === player || r.global) n += r.amount(db, state, src, spell);
    }
  }
  const self = scriptFor(db, cardData(db, spell)).selfReduction;
  if (self) n += self(db, state, player, spell);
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

/** Coût de lancement d'un sort, selon le mode choisi (surcharge…). */
export function spellManaCost(db: CardDb, inst: CardInstance, mode?: string): string {
  const card = cardData(db, inst);
  const alt = mode ? scriptFor(db, card).spell?.alt?.find((a) => a.key === mode) : undefined;
  return alt ? alt.cost : card.manaCost;
}

/** Ajustement du mana générique (taxe de commandant, X, réductions). Peut être négatif. */
export function genericAdjustment(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, mode?: string): number {
  const cost = parseCost(spellManaCost(db, inst, mode));
  return commanderTax(state, inst) + cost.x * x - costReduction(db, state, player, inst);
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

export function canCastNow(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (state.pending || state.priority !== player) return false;
  const fromTop = castableFromTop(db, state, player, inst);
  if (!(inst.zone === "hand" || (inst.zone === "command" && inst.isCommander) || fromTop) || inst.owner !== player) return false;
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  return isInstant(card) || hasFlash(db, state, inst) || isSorcerySpeed(state, player);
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
  colored?: ManaColor[];
}

function payMana(db: CardDb, state: GameState, player: number, manaCost: string, adjustIn: number, what: string, opts: PayOpts = {}) {
  const p = state.players[player];
  const { cost, adjust } = reducedCost(manaCost, adjustIn, opts.colored);
  // Le mana réservé utilisable pour ce sort s'ajoute à la réserve ; il est dépensé en premier.
  const usable = p.restricted.filter((r) => manaQualifies(db, r.only, opts.spell));
  const pool = { ...p.manaPool };
  for (const r of usable) pool[r.color] += r.n;
  const payment = payCost(pool, cost, adjust, p.life);
  if (!payment) throw new RuleError(`Pas assez de mana pour ${what}. Engage tes terrains d'abord.`);
  if (payment.lifePaid && p.protectedUntilNextTurn) throw new RuleError("Ton total de points de vie ne peut pas changer.");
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
  p.life -= payment.lifePaid;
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

function castSpell(db: CardDb, state: GameState, player: number, iid: string, x: number, targets: Target[], mode?: string) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!canCastNow(db, state, player, inst)) throw new RuleError(`Tu ne peux pas lancer ${inst.name} maintenant.`);
  const card = cardData(db, inst);
  const spell = scriptFor(db, card).spell;
  const alt = mode ? spell?.alt?.find((a) => a.key === mode) : undefined;
  if (mode && !alt) throw new RuleError("Mode de lancement inconnu.");
  const specs = alt ? alt.targets : (spell?.targets ?? []);
  if (targets.length !== specs.length) throw new RuleError(specs.map((t) => t.label).join(" ; "));
  specs.forEach((spec, i) => {
    if (!isValidTarget(state, db, spec, targets[i], player, iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
  });

  const tax = commanderTax(state, inst);
  const lifePaid = payMana(db, state, player, spellManaCost(db, inst, mode), genericAdjustment(db, state, player, inst, x, mode), inst.name, {
    spell: inst,
    colored: coloredReduction(db, state, player, inst),
  });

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
  offerReplicate(db, state, player, inst);
}

/** Met un sort sur la pile (depuis la main, la zone de commandement, la bibliothèque ou l'exil). */
function putOnStack(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, targets: Target[], mode: string | undefined, note: string) {
  const p = state.players[player];
  const from = inst.zone === "command" ? p.command : inst.zone === "library" ? p.library : inst.zone === "exile" ? p.exile : p.hand;
  const i = from.indexOf(inst.iid);
  if (i >= 0) from.splice(i, 1);
  inst.zone = "stack";
  inst.castMode = mode;
  p.spellsCast++;
  const item: StackItem = {
    id: `s${state.nextId++}`,
    iid: inst.iid,
    name: inst.name,
    controller: player,
    targets,
    x,
    label: inst.name + (mode ? ` (${scriptFor(db, cardData(db, inst)).spell?.alt?.find((a) => a.key === mode)?.label ?? mode})` : "") + (x ? ` (X=${x})` : "") + (targets.length ? ` → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : ""),
  };
  state.stack.push(item);
  log(state, `${p.name} lance ${item.label}${note}.`);
  emit(state, { kind: "cast", iid: inst.iid, player });
  emitTargeted(state, item);
}

/** Signale les permanents ciblés (Diffusion Sliver…). */
export function emitTargeted(state: GameState, item: StackItem) {
  for (const t of item.targets) if (t.kind === "card") emit(state, { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id });
}

/** Choisit des cibles automatiquement pour un sort lancé sans choix possible (cascade) : d'abord chez les adversaires. */
function autoTargets(db: CardDb, state: GameState, player: number, inst: CardInstance): Target[] | null {
  const specs = scriptFor(db, cardData(db, inst)).spell?.targets ?? [];
  const out: Target[] = [];
  for (const spec of specs) {
    const options = possibleTargets(state, db, spec, player, inst.iid).filter((t) => !out.some((o) => JSON.stringify(o) === JSON.stringify(t)));
    const theirs = options.filter((t) => (t.kind === "player" ? t.player !== player : state.cards[t.iid].controller !== player));
    const pick = theirs[0] ?? options[0];
    if (!pick) return null;
    out.push(pick);
  }
  return out;
}

/** Lance un sort sans payer son coût de mana (cascade, Descendants' Path). Renvoie false s'il n'a pas de cible. */
export function castWithoutPaying(db: CardDb, state: GameState, player: number, iid: string): boolean {
  const inst = state.cards[iid];
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  const targets = autoTargets(db, state, player, inst);
  if (!targets) {
    log(state, `${inst.name} n'a aucune cible possible : il n'est pas lancé.`);
    return false;
  }
  putOnStack(db, state, player, inst, 0, targets, undefined, " sans payer son coût");
  if (targets.length) log(state, `Cibles choisies automatiquement : ${targets.map((t) => describeTarget(state, t)).join(", ")}.`);
  return true;
}

/** Copie d'un sort sur la pile (réplique, Reflections of Littjara). Une copie de permanent devient un jeton. */
export function copySpell(state: GameState, original: StackItem, controller: number) {
  const copy: StackItem = {
    ...structuredClone(original),
    id: `s${state.nextId++}`,
    iid: undefined,
    controller,
    copy: true,
    label: `Copie de ${original.name}`,
  };
  state.stack.push(copy);
  log(state, `${playerName(state, controller)} copie ${original.name}.`);
}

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
    if (script.spell) script.spell.resolve({ ...ctxFor(db, state, item), source: undefined });
    return;
  }

  const inst = item.iid ? state.cards[item.iid] : null;
  if (!inst) return;
  const card = cardData(db, inst);
  const script = scriptFor(db, card);
  log(state, `${item.name} se résout.`);
  const specs = inst.castMode ? (script.spell?.alt?.find((a) => a.key === inst.castMode)?.targets ?? []) : (script.spell?.targets ?? []);
  if (specs.length) {
    const stillValid = item.targets.filter((t, i) => isValidTarget(state, db, specs[i], t, item.controller, inst.iid));
    if (stillValid.length === 0) {
      log(state, `${item.name} est contrecarré : sa cible n'est plus valide.`);
      leaveStack(state, inst, "graveyard");
      return;
    }
  }
  if (isPermanentCard(card)) {
    leaveStack(state, inst, "battlefield");
    inst.controller = item.controller;
    inst.sick = true;
    if (isPlaneswalker(card)) inst.counters.loyalty = parseInt(card.loyalty ?? "0", 10) || 0;
    applyEtbRules(db, state, inst.iid, item.x);
    if (script.spell) script.spell.resolve(ctxFor(db, state, item));
  } else {
    if (script.spell) script.spell.resolve(ctxFor(db, state, item));
    else log(state, `Note : l'effet de ${card.name} n'est pas encore programmé : appliquez-le avec les outils manuels.`);
    const after = state.cards[inst.iid];
    if (after && after.zone === "stack") leaveStack(state, after, "graveyard");
  }
}

// ───────────────────────── Capacités activées ─────────────────────────

/** Capacités activées d'une carte : les siennes, puis celles que lui donnent d'autres permanents. */
export function abilityList(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  const own = scriptFor(db, cardData(db, inst)).activated.map((ab, i) => ({ ab, key: `${inst.name}#a${i}` }));
  const granted = grantsFor(db, state, inst).flatMap((g) => (g.st.activated ?? []).map((ab, j) => ({ ab, key: `${g.grantor.name}#gA${g.si}.${j}` })));
  return [...own, ...granted];
}

export function activatedAbilities(db: CardDb, state: GameState, inst: CardInstance): ActivatedAbility[] {
  return abilityList(db, state, inst).map((x) => x.ab);
}

/** Raison pour laquelle la capacité ne peut pas être activée maintenant (ou null). */
export function cannotActivate(db: CardDb, state: GameState, player: number, inst: CardInstance, index: number): string | null {
  const ab = activatedAbilities(db, state, inst)[index];
  if (!ab) return "Capacité inconnue.";
  if (state.pending) return "Un choix est en cours.";
  if (state.priority !== player && !ab.isMana) return "Ce n'est pas à toi d'agir.";
  const zone = ab.zone ?? "battlefield";
  if (inst.zone !== zone) return "La carte n'est pas dans la bonne zone.";
  if (zone === "battlefield" ? inst.controller !== player : inst.owner !== player) return "Ce n'est pas ta carte.";
  const c = costOf(db, state, ab, inst);
  if (c.tap) {
    if (inst.tapped) return `${inst.name} est déjà engagé.`;
    if (isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")) return `${inst.name} a le mal d'invocation.`;
  }
  if (c.loyalty !== undefined) {
    if (!isSorcerySpeed(state, player)) return "Les capacités de loyauté s'activent pendant ta phase principale, pile vide.";
    if (Object.keys(inst.activations).some((k) => k.startsWith("loyalty"))) return "Une seule capacité de loyauté par tour.";
    if (c.loyalty < 0 && (inst.counters.loyalty ?? 0) < -c.loyalty) return "Pas assez de loyauté.";
  }
  if (ab.sorcery && !isSorcerySpeed(state, player)) return "Seulement pendant ta phase principale, pile vide.";
  if (ab.oncePerTurn && inst.activations[`a${index}`]) return "Une seule fois par tour.";
  if (c.life && (state.players[player].life < c.life || state.players[player].protectedUntilNextTurn)) return "Pas assez de points de vie.";
  if (c.removeCounters && (inst.counters[c.removeCounters.kind] ?? 0) < c.removeCounters.n) return "Pas assez de marqueurs.";
  if (c.sacrifice) {
    const opts = battlefieldOf(state, player).filter((i) => c.sacrifice!.filter(db, state, i));
    if (opts.length < c.sacrifice.n) return `Il faut sacrifier ${c.sacrifice.label}.`;
  }
  if (c.discard && state.players[player].hand.length < c.discard) return "Pas assez de cartes en main.";
  if (ab.restriction) return ab.restriction(db, state, inst);
  return null;
}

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
  const c = costOf(db, state, ab, inst);
  const choices = action.costChoices ?? [];
  if (c.sacrifice) {
    const ok = choices.length === c.sacrifice.n && choices.every((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && c.sacrifice!.filter(db, state, state.cards[i]));
    if (!ok) throw new RuleError(`Choisis ${c.sacrifice.label} à sacrifier.`);
  }
  if (c.discard) {
    const ok = choices.length === c.discard && choices.every((i) => state.players[player].hand.includes(i));
    if (!ok) throw new RuleError(`Choisis ${c.discard} carte(s) à défausser.`);
  }
  if (c.mana) payMana(db, state, player, c.mana, parseCost(c.mana).x * (action.x ?? 0), inst.name);
  if (c.tap) {
    inst.tapped = true;
    state.events.push({ kind: "tapped", iid: inst.iid, player });
  }
  if (c.life) state.players[player].life -= c.life;
  if (c.loyalty !== undefined) {
    inst.counters.loyalty = (inst.counters.loyalty ?? 0) + c.loyalty;
    inst.activations[`loyalty${action.ability}`] = 1;
  }
  if (c.removeCounters) addCounters(state, inst.iid, c.removeCounters.kind, -c.removeCounters.n);
  if (c.sacrifice) for (const i of choices) moveCard(state, i, "graveyard");
  if (c.discard) for (const i of choices) moveCard(state, i, "graveyard");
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
    data: action.color ? { color: action.color } : undefined,
  };
  if (c.sacrificeSelf) moveCard(state, inst.iid, "graveyard");
  if (c.exileSelf) moveCard(state, inst.iid, "exile");
  if (c.discardSelf) moveCard(state, inst.iid, "graveyard");

  if (ab.isMana) {
    ab.resolve(ctxFor(db, state, item));
    return;
  }
  state.stack.push(item);
  log(state, `${playerName(state, player)} active ${item.label}${c.discardSelf ? " en se défaussant de la carte" : ""}.`);
  emitTargeted(state, item);
}

// ───────────────────────── Combat ─────────────────────────

export function canAttack(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || inst.controller !== state.activePlayer || inst.tapped) return false;
  if (!isCreature(cardData(db, inst))) return false;
  if (hasKeyword(db, state, inst, "Defender")) return false;
  if (/^This creature can't attack\.?$/m.test(cardData(db, inst).oracleText)) return false;
  if (inst.sick && !hasKeyword(db, state, inst, "Haste")) return false;
  return true;
}

function declareAttackers(db: CardDb, state: GameState, player: number, attacks: { attacker: string; defender: number }[]) {
  const seen = new Set<string>();
  for (const a of attacks) {
    const inst = getCard(state, a.attacker);
    if (seen.has(a.attacker)) throw new RuleError(`${inst.name} attaque déjà.`);
    seen.add(a.attacker);
    if (!canAttack(db, state, inst)) throw new RuleError(`${inst.name} ne peut pas attaquer.`);
    const def = state.players[a.defender];
    if (!def || def.lost || a.defender === player) throw new RuleError("Joueur attaqué invalide.");
  }
  for (const inst of battlefieldOf(state, player)) {
    if (inst.mustAttack === undefined || state.players[inst.mustAttack]?.lost || !canAttack(db, state, inst)) continue;
    if (!attacks.some((a) => a.attacker === inst.iid && a.defender === inst.mustAttack)) {
      throw new RuleError(`${inst.name} doit attaquer ${playerName(state, inst.mustAttack)} ce tour-ci.`);
    }
  }
  const combat = state.combat!;
  combat.attacks = attacks;
  combat.attackersDeclared = true;
  for (const a of attacks) {
    const inst = state.cards[a.attacker];
    if (!hasKeyword(db, state, inst, "Vigilance")) inst.tapped = true;
    state.events.push({ kind: "attacks", iid: a.attacker, player, defender: a.defender });
  }
  if (attacks.length) {
    const byDef = new Map<number, string[]>();
    for (const a of attacks) byDef.set(a.defender, [...(byDef.get(a.defender) ?? []), state.cards[a.attacker].name]);
    for (const [def, names] of byDef) log(state, `${playerName(state, player)} attaque ${playerName(state, def)} avec ${names.join(", ")}.`);
  } else {
    log(state, `${playerName(state, player)} n'attaque pas.`);
  }
  state.pending = null;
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
    if (!attack || attack.defender !== player) throw new RuleError(`${attacker.name} ne t'attaque pas.`);
    if (!canBlock(db, state, blocker, attacker)) throw new RuleError(`${blocker.name} ne peut pas bloquer ${attacker.name}.`);
  }
  for (const a of combat.attacks) {
    const n = blocks.filter((b) => b.attacker === a.attacker).length;
    if (n === 1 && hasKeyword(db, state, state.cards[a.attacker], "Menace")) throw new RuleError(`${state.cards[a.attacker].name} a la menace : il faut au moins deux bloqueurs.`);
  }
  combat.blocks.push(...blocks);
  combat.blockersDeclared.push(player);
  for (const b of blocks) log(state, `${state.cards[b.blocker].name} bloque ${state.cards[b.attacker].name}.`);
  if (!blocks.length) log(state, `${playerName(state, player)} ne bloque pas.`);
  const next = defendersToAsk(state);
  if (next.length) {
    state.pending = { kind: "declareBlockers", player: next[0] };
  } else {
    state.pending = null;
    state.priority = state.activePlayer;
    state.passes = 0;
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
      const dmg = power(db, state, blocker);
      if (protectedFrom(db, attacker, cardData(db, blocker).colors)) continue;
      events.push(() => dealDamage(state, db, blocker, { kind: "card", iid: attacker.iid }, dmg, true));
    }

    if (!strikesNow(db, state, attacker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(attacker.iid);
    let dmg = power(db, state, attacker);
    if (dmg <= 0) continue;
    if (!wasBlocked) {
      events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, dmg, true));
      continue;
    }
    const deathtouch = hasKeyword(db, state, attacker, "Deathtouch");
    const trample = hasKeyword(db, state, attacker, "Trample");
    blockers.forEach((blocker, i) => {
      const lethal = deathtouch ? 1 : Math.max(0, toughness(db, state, blocker) - blocker.damage);
      const last = i === blockers.length - 1;
      const amount = last && !trample ? dmg : Math.min(dmg, lethal);
      dmg -= amount;
      if (!protectedFrom(db, blocker, cardData(db, attacker).colors)) events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: blocker.iid }, amount, true));
    });
    if (dmg > 0 && trample) {
      const rest = dmg;
      events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, rest, true));
    }
  }
  for (const e of events) e();
  if (firstStrikeStep) combat.struckFirst = struck;
}

// ───────────────────────── Actions basées sur l'état ─────────────────────────

export function checkStateBased(db: CardDb, state: GameState) {
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    for (const p of state.players) {
      if (p.lost) continue;
      const reasons: string[] = [];
      if (p.life <= 0) reasons.push("n'a plus de points de vie");
      if (p.poison >= 10) reasons.push("a 10 marqueurs poison");
      if (p.drewFromEmpty) reasons.push("a dû piocher dans une bibliothèque vide");
      const cmd = Object.entries(p.commanderDamage).find(([, d]) => d >= 21);
      if (cmd) reasons.push(`a reçu 21 blessures de ${state.cards[cmd[0]]?.name ?? "commandant"}`);
      if (reasons.length && state.step !== "mulligan") {
        p.lost = true;
        changed = true;
        log(state, `${p.name} perd la partie : ${reasons[0]}.`);
        removePlayerCards(state, p.id);
        afterPlayerLeft(db, state, p.id);
      }
    }
    for (const iid of [...state.battlefield]) {
      const inst = state.cards[iid];
      if (!inst) continue;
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
      if (inst.attachedTo && state.cards[inst.attachedTo]?.zone !== "battlefield") delete inst.attachedTo;
      // Une aura qui n'enchante plus rien va au cimetière.
      if (!inst.attachedTo && card.typeLine.includes("Aura")) {
        moveCard(state, iid, "graveyard");
        log(state, `${inst.name} n'enchante plus rien et va au cimetière.`);
        changed = true;
        continue;
      }
    }
    const seen = new Map<string, string>();
    for (const iid of [...state.battlefield].reverse()) {
      const inst = state.cards[iid];
      if (!inst || !isLegendary(cardData(db, inst))) continue;
      // Sliver Gravemother : la règle des légendes ne s'applique pas aux Slivers.
      if (isSliverCard(cardData(db, inst)) && battlefieldOf(state, inst.controller).some((i) => i.name === "Sliver Gravemother")) continue;
      const key = `${inst.controller}:${inst.name}`;
      if (seen.has(key)) {
        moveCard(state, iid, "graveyard");
        log(state, `${inst.name} : règle des légendes, l'ancien exemplaire va au cimetière.`);
        changed = true;
      } else seen.set(key, iid);
    }
  }
  const alive = livingPlayers(state);
  if (alive.length <= 1 && state.winner === null && state.step !== "mulligan") {
    state.winner = alive[0]?.id ?? -1;
    state.step = "gameOver";
    state.pending = null;
    state.queue = [];
    if (alive[0]) log(state, `${alive[0].name} gagne la partie !`);
  }
}

function removePlayerCards(state: GameState, player: number) {
  state.battlefield = state.battlefield.filter((iid) => state.cards[iid]?.owner !== player);
  state.stack = state.stack.filter((s) => s.controller !== player);
  state.triggers = state.triggers.filter((s) => s.controller !== player);
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.defender !== player && state.cards[a.attacker]?.owner !== player);
  }
}

function afterPlayerLeft(db: CardDb, state: GameState, player: number) {
  if (livingPlayers(state).length <= 1) return;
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
    state.activePlayer = nextPlayer(state, player);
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
  if (state.pending || state.priority !== player || !isSorcerySpeed(state, player) || p.landsPlayed >= 1 + p.extraLands) return [];
  return p.hand.filter((iid) => isLand(cardData(db, state.cards[iid])));
}

export function manaSources(db: CardDb, state: GameState, player: number): { iid: string; colors: ManaColor[] }[] {
  return battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")))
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
  const p = state.players[player];
  // Sources utilisables : mana réservé seulement s'il sert à ce sort ; celles qui coûtent des PV en dernier.
  const sources = battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, state, inst, "Haste")))
    .map((inst) => {
      const abilities = manaOptions(db, state, inst).filter((a) => (!a.only || manaQualifies(db, a.only, opts.spell)) && !(a.life && p.protectedUntilNextTurn));
      return { iid: inst.iid, abilities, colors: [...new Set(abilities.flatMap((a) => a.colors))], life: abilities.every((a) => a.life) };
    })
    .filter((s) => s.colors.length > 0);
  const plan: { iid: string; color: ManaColor }[] = [];
  const pool = { ...p.manaPool };
  for (const r of p.restricted) if (manaQualifies(db, r.only, opts.spell)) pool[r.color] += r.n;
  const used = new Set<string>();
  const rank = (s: (typeof sources)[number]) => s.colors.length + (s.life ? 10 : 0);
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
  const enough = () => payCost(pool, cost, adjust, p.life) !== null;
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
  let made = 0;
  for (let i = 0; i < n; i++) {
    if (!autoPay(db, state, player, data.cost as string)) break;
    copySpell(state, original, player);
    made++;
  }
  if (made < n) log(state, `Pas assez de mana : seulement ${made} copie(s).`);
});
