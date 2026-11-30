// Cœur du moteur : création de la partie et application des actions des joueurs.
// applyAction ne modifie jamais l'état reçu : il renvoie un nouvel état.
import { lookupCard, type CardDb } from "../shared/cards.ts";
import { STARTING_LIFE, type Format } from "../shared/deckValidation.ts";
import {
  battlefieldOf,
  canBlock,
  cardData,
  hasFlash,
  hasKeyword,
  isCreature,
  isInstant,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  power,
  toughness,
} from "./characteristics.ts";
import { emptyPool, manaAbilities, parseCost, payCost } from "./mana.ts";
import {
  dealDamage,
  describeTarget,
  drawCards,
  livingPlayers,
  log,
  moveCard,
  nextPlayer,
  playerName,
  random,
  shuffle,
} from "./ops.ts";
import { getScript, isValidTarget } from "./scripts.ts";
import type { Action, CardInstance, GameState, ManaColor, PlayerSetup, StackItem, Step, Target } from "./types.ts";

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
    });
    const add = (name: string, commander: boolean) => {
      const iid = `c${state.nextId++}`;
      state.cards[iid] = {
        iid,
        name,
        owner: id,
        controller: id,
        zone: commander ? "command" : "library",
        tapped: false,
        sick: false,
        damage: 0,
        deathtouched: false,
        counters: {},
        boost: [0, 0],
        isCommander: commander,
        isToken: false,
      };
      if (!lookupCard(db, name)) throw new RuleError(`Carte inconnue : ${name}`);
      (commander ? state.players[id].command : state.players[id].library).push(iid);
    };
    for (const c of setup.deck.commanders) add(c, true);
    for (const e of setup.deck.cards) for (let i = 0; i < e.count; i++) add(e.name, false);
  });

  // Le premier joueur est tiré au sort.
  state.activePlayer = Math.floor(random(state) * state.players.length);
  for (const p of state.players) {
    shuffle(state, p.library);
    drawCards(state, p.id, 7);
  }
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

  // Actions possibles à tout moment.
  switch (action.type) {
    case "concede":
      p.lost = true;
      log(state, `${p.name} abandonne.`);
      checkStateBased(db, state);
      if (state.pending?.player === p.id || state.priority === p.id) afterPlayerLeft(db, state, p.id);
      return state;
    case "manualLife":
      state.players[action.target].life += action.delta;
      log(state, `${p.name} ajuste la vie de ${playerName(state, action.target)} (${action.delta > 0 ? "+" : ""}${action.delta}).`, true);
      checkStateBased(db, state);
      return state;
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
      if (action.to === "library-top" || action.to === "library-bottom") moveCard(state, inst.iid, "library", action.to === "library-top" ? "top" : "bottom");
      else moveCard(state, inst.iid, action.to);
      if (action.to === "battlefield") state.cards[inst.iid].sick = isCreature(cardData(db, inst));
      const hidden = from === "library" || from === "hand";
      const name = hidden && action.to !== "battlefield" && action.to !== "graveyard" && action.to !== "exile" ? "une carte" : inst.name;
      log(state, `${p.name} met ${name} ${labels[action.to]}.`, true);
      checkStateBased(db, state);
      return state;
    }
    case "manualCounter": {
      const inst = getCard(state, action.iid);
      inst.counters[action.counter] = Math.max(0, (inst.counters[action.counter] ?? 0) + action.delta);
      log(state, `${p.name} ${action.delta > 0 ? "ajoute" : "retire"} un marqueur ${action.counter} sur ${inst.name}.`, true);
      checkStateBased(db, state);
      return state;
    }
    case "manualTap": {
      const inst = getCard(state, action.iid);
      inst.tapped = !inst.tapped;
      log(state, `${p.name} ${inst.tapped ? "engage" : "dégage"} ${inst.name}.`, true);
      return state;
    }
    case "manualDraw":
      drawCards(state, p.id, 1);
      log(state, `${p.name} pioche une carte.`, true);
      checkStateBased(db, state);
      return state;
    case "manualShuffle":
      shuffle(state, p.library);
      log(state, `${p.name} mélange sa bibliothèque.`, true);
      return state;
  }

  // Choix en attente : seul le joueur concerné peut agir.
  if (state.pending) {
    if (state.pending.player !== action.player) throw new RuleError(`On attend ${playerName(state, state.pending.player)}.`);
    handlePending(db, state, action);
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
      return state;
    case "playLand":
      playLand(db, state, action.player, action.iid);
      break;
    case "tapForMana":
      tapForMana(db, state, action.player, action.iid, action.color);
      return state; // une capacité de mana ne change pas la priorité
    case "cast":
      castSpell(db, state, action.player, action.iid, action.x ?? 0, action.targets ?? []);
      break;
    default:
      throw new RuleError("Action impossible maintenant.");
  }
  state.passes = 0;
  checkStateBased(db, state);
  return state;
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

  if (pending.kind === "mulligan") {
    if (action.type === "mulligan") {
      for (const iid of [...p.hand]) moveCard(state, iid, "library");
      shuffle(state, p.library);
      drawCards(state, p.id, 7);
      p.mulligans++;
      log(state, `${p.name} fait un mulligan.`);
      return;
    }
    if (action.type === "keep") {
      // Le premier mulligan est gratuit en Commander.
      const toBottom = Math.max(0, p.mulligans - 1);
      if (toBottom > 0) {
        state.pending = { kind: "bottom", player: p.id, count: toBottom };
        return;
      }
      keepHand(db, state, p.id);
      return;
    }
  }
  if (pending.kind === "bottom" && action.type === "bottom") {
    if (action.iids.length !== pending.count || action.iids.some((i) => !p.hand.includes(i))) {
      throw new RuleError(`Choisis ${pending.count} carte(s) de ta main.`);
    }
    for (const iid of action.iids) moveCard(state, iid, "library", "bottom");
    keepHand(db, state, p.id);
    return;
  }
  if (pending.kind === "declareAttackers" && action.type === "declareAttackers") {
    declareAttackers(db, state, p.id, action.attacks);
    return;
  }
  if (pending.kind === "declareBlockers" && action.type === "declareBlockers") {
    declareBlockers(db, state, p.id, action.blocks);
    return;
  }
  if (pending.kind === "discard" && action.type === "discard") {
    if (action.iids.length !== pending.count || action.iids.some((i) => !p.hand.includes(i))) {
      throw new RuleError(`Défausse ${pending.count} carte(s).`);
    }
    for (const iid of action.iids) moveCard(state, iid, "graveyard");
    log(state, `${p.name} se défausse de ${action.iids.map((i) => state.cards[i].name).join(", ")}.`);
    state.pending = null;
    finishCleanup(db, state);
    return;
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
  state.turn = 1;
  beginTurn(db, state);
}

// ───────────────────────── Tours et étapes ─────────────────────────

function beginTurn(db: CardDb, state: GameState) {
  const p = state.players[state.activePlayer];
  p.landsPlayed = 0;
  log(state, `— Tour ${state.turn} : ${p.name} —`);
  enterStep(db, state, "untap");
}

function enterStep(db: CardDb, state: GameState, step: Step) {
  state.step = step;
  state.passes = 0;
  state.priority = state.activePlayer;
  for (const p of state.players) p.manaPool = emptyPool();
  const active = state.players[state.activePlayer];

  switch (step) {
    case "untap":
      for (const inst of battlefieldOf(state, active.id)) {
        inst.tapped = false;
        inst.sick = false;
      }
      return enterStep(db, state, "upkeep");
    case "draw": {
      // En duel, le premier joueur ne pioche pas à son premier tour.
      const skip = state.turn === 1 && state.players.length === 2;
      if (!skip) drawCards(state, active.id, 1);
      checkStateBased(db, state);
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
        return inst?.zone === "battlefield" && (hasKeyword(db, inst, "First strike") || hasKeyword(db, inst, "Double strike"));
      });
      if (!anyFirst) return enterStep(db, state, "combatDamage");
      combatDamage(db, state, true);
      checkStateBased(db, state);
      return;
    }
    case "combatDamage":
      combatDamage(db, state, false);
      checkStateBased(db, state);
      return;
    case "endCombat":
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
  }
  state.combat = null;
  state.activePlayer = nextPlayer(state, state.activePlayer);
  state.turn++;
  beginTurn(db, state);
}

function advanceStep(db: CardDb, state: GameState) {
  let i = STEP_ORDER.indexOf(state.step) + 1;
  // Sans attaquant, on saute les étapes de bloqueurs et de dégâts.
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

function isSorcerySpeed(state: GameState, player: number): boolean {
  return state.activePlayer === player && (state.step === "main1" || state.step === "main2") && state.stack.length === 0;
}

function playLand(db: CardDb, state: GameState, player: number, iid: string) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (inst.zone !== "hand" || inst.owner !== player) throw new RuleError("Cette carte n'est pas dans ta main.");
  if (!isLand(cardData(db, inst))) throw new RuleError("Ce n'est pas un terrain.");
  if (!isSorcerySpeed(state, player)) throw new RuleError("Un terrain se joue pendant ta phase principale, pile vide.");
  if (p.landsPlayed >= 1) throw new RuleError("Tu as déjà joué un terrain ce tour-ci.");
  moveCard(state, iid, "battlefield");
  state.cards[iid].sick = false;
  if (/enters (the battlefield )?tapped\./i.test(cardData(db, inst).oracleText) && !/unless/i.test(cardData(db, inst).oracleText)) {
    state.cards[iid].tapped = true;
  }
  p.landsPlayed++;
  log(state, `${p.name} joue ${inst.name}.`);
}

function tapForMana(db: CardDb, state: GameState, player: number, iid: string, color: ManaColor) {
  const inst = getCard(state, iid);
  if (inst.zone !== "battlefield" || inst.controller !== player) throw new RuleError("Tu ne contrôles pas ce permanent.");
  if (inst.tapped) throw new RuleError(`${inst.name} est déjà engagé.`);
  const card = cardData(db, inst);
  if (isCreature(card) && inst.sick && !hasKeyword(db, inst, "Haste")) throw new RuleError(`${inst.name} vient d'arriver (mal d'invocation).`);
  const ability = manaAbilities(card).find((a) => a.colors.includes(color));
  if (!ability) throw new RuleError(`${inst.name} ne produit pas ce mana.`);
  inst.tapped = true;
  state.players[player].manaPool[color] += ability.amount;
}

// ───────────────────────── Sorts et pile ─────────────────────────

export function commanderTax(state: GameState, inst: CardInstance): number {
  return inst.zone === "command" ? 2 * (state.players[inst.owner].commanderCasts[inst.iid] ?? 0) : 0;
}

export function canCastNow(db: CardDb, state: GameState, player: number, inst: CardInstance): boolean {
  if (state.pending || state.priority !== player) return false;
  if (!(inst.zone === "hand" || (inst.zone === "command" && inst.isCommander)) || inst.owner !== player) return false;
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  return isInstant(card) || hasFlash(db, inst) || isSorcerySpeed(state, player);
}

function castSpell(db: CardDb, state: GameState, player: number, iid: string, x: number, targets: Target[]) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!canCastNow(db, state, player, inst)) throw new RuleError(`Tu ne peux pas lancer ${inst.name} maintenant.`);
  const card = cardData(db, inst);
  const script = getScript(card.name);

  // Cibles
  if (script) {
    if (targets.length !== script.targets.length) throw new RuleError(script.targets.map((t) => t.label).join(" ; "));
    script.targets.forEach((spec, i) => {
      if (!isValidTarget(state, db, spec, targets[i], player)) throw new RuleError(`Cible invalide : ${spec.label}`);
    });
  }

  // Coût
  const cost = parseCost(card.manaCost);
  const tax = commanderTax(state, inst);
  const payment = payCost(p.manaPool, cost, tax + cost.x * x, p.life);
  if (!payment) throw new RuleError(`Pas assez de mana pour ${inst.name}. Engage tes terrains d'abord.`);
  p.manaPool = payment.pool;
  p.life -= payment.lifePaid;

  const fromCommand = inst.zone === "command";
  if (fromCommand) p.commanderCasts[iid] = (p.commanderCasts[iid] ?? 0) + 1;
  // On retire la carte de sa zone et on la met sur la pile.
  const list = fromCommand ? p.command : p.hand;
  list.splice(list.indexOf(iid), 1);
  inst.zone = "stack";

  const item: StackItem = {
    id: `s${state.nextId++}`,
    iid,
    name: inst.name,
    controller: player,
    targets,
    x,
    label: inst.name + (targets.length ? ` → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : ""),
  };
  state.stack.push(item);
  log(state, `${p.name} lance ${item.label}${tax ? ` (taxe de commandant : ${tax})` : ""}${payment.lifePaid ? ` en payant ${payment.lifePaid} PV` : ""}.`);
}

function resolveTop(db: CardDb, state: GameState) {
  const item = state.stack.pop()!;
  const inst = item.iid ? state.cards[item.iid] : null;
  log(state, `${item.name} se résout.`);
  if (inst) {
    const card = cardData(db, inst);
    const script = getScript(card.name);
    if (script && script.targets.length) {
      const stillValid = item.targets.filter((t, i) => isValidTarget(state, db, script.targets[i], t, item.controller));
      if (stillValid.length === 0) {
        log(state, `${item.name} est contrecarré : sa cible n'est plus valide.`);
        inst.zone = "hand"; // pour que moveCard la retire proprement
        state.players[inst.owner].hand.push(inst.iid);
        moveCard(state, inst.iid, "graveyard");
        state.priority = state.activePlayer;
        return;
      }
    }
    if (isPermanentCard(card)) {
      inst.zone = "hand";
      state.players[inst.owner].hand.push(inst.iid);
      moveCard(state, inst.iid, "battlefield");
      inst.controller = item.controller;
      inst.sick = true;
      if (isPlaneswalker(card)) inst.counters.loyalty = parseInt(card.loyalty ?? "0", 10) || 0;
      if (!script && card.oracleText && !isCreature(card) && !manaAbilities(card).length) {
        log(state, `Note : l'effet de ${card.name} n'est pas encore programmé (outils manuels disponibles).`);
      }
    } else {
      if (script) script.resolve(state, db, item);
      else log(state, `Note : l'effet de ${card.name} n'est pas encore programmé : appliquez-le avec les outils manuels.`);
      const after = state.cards[item.iid!];
      if (after && after.zone === "stack") {
        after.zone = "hand";
        state.players[after.owner].hand.push(after.iid);
        moveCard(state, after.iid, "graveyard");
      }
    }
  }
  state.priority = state.activePlayer;
  checkStateBased(db, state);
}

// ───────────────────────── Combat ─────────────────────────

export function canAttack(db: CardDb, state: GameState, inst: CardInstance): boolean {
  if (inst.zone !== "battlefield" || inst.controller !== state.activePlayer || inst.tapped) return false;
  if (!isCreature(cardData(db, inst))) return false;
  if (hasKeyword(db, inst, "Defender")) return false;
  if (inst.sick && !hasKeyword(db, inst, "Haste")) return false;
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
  const combat = state.combat!;
  combat.attacks = attacks;
  combat.attackersDeclared = true;
  for (const a of attacks) {
    const inst = state.cards[a.attacker];
    if (!hasKeyword(db, inst, "Vigilance")) inst.tapped = true;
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
    if (!canBlock(db, blocker, attacker)) throw new RuleError(`${blocker.name} ne peut pas bloquer ${attacker.name}.`);
  }
  // Menace : il faut au moins deux bloqueurs.
  for (const a of combat.attacks) {
    const n = blocks.filter((b) => b.attacker === a.attacker).length;
    if (n === 1 && hasKeyword(db, state.cards[a.attacker], "Menace")) throw new RuleError(`${state.cards[a.attacker].name} a la menace : il faut au moins deux bloqueurs.`);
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

function strikesNow(db: CardDb, inst: CardInstance, firstStrikeStep: boolean, struckFirst: string[]): boolean {
  const fs = hasKeyword(db, inst, "First strike");
  const ds = hasKeyword(db, inst, "Double strike");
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

    // Les bloqueurs frappent l'attaquant.
    for (const blocker of blockers) {
      if (!strikesNow(db, blocker, firstStrikeStep, combat.struckFirst)) continue;
      struck.push(blocker.iid);
      const dmg = power(db, blocker);
      events.push(() => dealDamage(state, db, blocker, { kind: "card", iid: attacker.iid }, dmg, true));
    }

    if (!strikesNow(db, attacker, firstStrikeStep, combat.struckFirst)) continue;
    struck.push(attacker.iid);
    let dmg = power(db, attacker);
    if (dmg <= 0) continue;
    if (!wasBlocked) {
      events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, dmg, true));
      continue;
    }
    // Répartition automatique : blessures mortelles à chaque bloqueur dans l'ordre, le reste au dernier
    // (ou au joueur avec le piétinement).
    const deathtouch = hasKeyword(db, attacker, "Deathtouch");
    const trample = hasKeyword(db, attacker, "Trample");
    blockers.forEach((blocker, i) => {
      const lethal = deathtouch ? 1 : Math.max(0, toughness(db, blocker) - blocker.damage);
      const last = i === blockers.length - 1;
      const amount = last && !trample ? dmg : Math.min(dmg, lethal);
      dmg -= amount;
      events.push(() => dealDamage(state, db, attacker, { kind: "card", iid: blocker.iid }, amount, true));
    });
    if (dmg > 0 && (trample || blockers.length === 0)) {
      const rest = dmg;
      if (trample) events.push(() => dealDamage(state, db, attacker, { kind: "player", player: attack.defender }, rest, true));
    }
  }
  // Toutes les blessures de combat sont infligées en même temps.
  for (const e of events) e();
  if (firstStrikeStep) combat.struckFirst = struck;
}

// ───────────────────────── Actions basées sur l'état ─────────────────────────

export function checkStateBased(db: CardDb, state: GameState) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of state.players) {
      if (p.lost) continue;
      const reasons: string[] = [];
      if (p.life <= 0) reasons.push("n'a plus de points de vie");
      if (p.poison >= 10) reasons.push("a 10 marqueurs poison");
      if (p.drewFromEmpty) reasons.push("a dû piocher dans une bibliothèque vide");
      const cmd = Object.entries(p.commanderDamage).find(([, d]) => d >= 21);
      if (cmd) reasons.push(`a reçu 21 blessures de ${state.cards[cmd[0]]?.name ?? "commandant"}`);
      if (reasons.length) {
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
        const t = toughness(db, inst);
        const indestructible = hasKeyword(db, inst, "Indestructible");
        if (t <= 0 || (!indestructible && (inst.damage >= t || (inst.deathtouched && inst.damage > 0)))) {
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
      }
    }
    // Règle des légendes : on garde le plus récent.
    const seen = new Map<string, string>();
    for (const iid of [...state.battlefield].reverse()) {
      const inst = state.cards[iid];
      if (!isLegendary(cardData(db, inst))) continue;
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
    if (alive[0]) log(state, `${alive[0].name} gagne la partie !`);
  }
}

function removePlayerCards(state: GameState, player: number) {
  // Un joueur qui quitte la partie emporte ses cartes.
  state.battlefield = state.battlefield.filter((iid) => state.cards[iid].owner !== player);
  state.stack = state.stack.filter((s) => s.controller !== player);
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.defender !== player && state.cards[a.attacker]?.owner !== player);
  }
}

function afterPlayerLeft(db: CardDb, state: GameState, player: number) {
  if (state.winner !== null) return;
  if (state.pending?.player === player) {
    state.pending = null;
    if (state.step === "mulligan") {
      keepHand(db, state, player);
      return;
    }
  }
  if (state.activePlayer === player) {
    state.combat = null;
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
  if (state.pending || state.priority !== player || !isSorcerySpeed(state, player) || p.landsPlayed >= 1) return [];
  return p.hand.filter((iid) => isLand(cardData(db, state.cards[iid])));
}

export function manaSources(db: CardDb, state: GameState, player: number): { iid: string; colors: ManaColor[] }[] {
  return battlefieldOf(state, player)
    .filter((inst) => !inst.tapped && !(isCreature(cardData(db, inst)) && inst.sick && !hasKeyword(db, inst, "Haste")))
    .map((inst) => ({ iid: inst.iid, colors: [...new Set(manaAbilities(cardData(db, inst)).flatMap((a) => a.colors))] }))
    .filter((s) => s.colors.length > 0);
}

export function blockersFor(db: CardDb, state: GameState, player: number, attacker: string): string[] {
  const att = state.cards[attacker];
  return battlefieldOf(state, player)
    .filter((inst) => canBlock(db, inst, att))
    .map((i) => i.iid);
}

/**
 * Choisit automatiquement les sources de mana à engager pour lancer une carte.
 * Renvoie la liste des engagements, ou null si c'est impossible.
 */
export function planAutoTap(db: CardDb, state: GameState, player: number, iid: string, x = 0): { iid: string; color: ManaColor }[] | null {
  const inst = state.cards[iid];
  const card = cardData(db, inst);
  const cost = parseCost(card.manaCost);
  const p = state.players[player];
  const sources = manaSources(db, state, player);
  const plan: { iid: string; color: ManaColor }[] = [];
  const pool = { ...p.manaPool };
  const used = new Set<string>();
  const take = (color: ManaColor): boolean => {
    // Source la moins polyvalente qui produit cette couleur.
    const s = sources.filter((s) => !used.has(s.iid) && s.colors.includes(color)).sort((a, b) => a.colors.length - b.colors.length)[0];
    if (!s) return false;
    used.add(s.iid);
    plan.push({ iid: s.iid, color });
    const amount = manaAbilities(cardData(db, state.cards[s.iid])).find((a) => a.colors.includes(color))?.amount ?? 1;
    pool[color] += amount;
    return true;
  };
  const need: Partial<Record<ManaColor, number>> = { ...cost.colored };
  for (const [color, n] of Object.entries(need) as [ManaColor, number][]) {
    while (pool[color] < n) if (!take(color)) return null;
  }
  // Mana phyrexian : en mana si possible, sinon le moteur paiera 2 PV.
  for (const c of cost.phyrexian) {
    need[c] = (need[c] ?? 0) + 1;
    if (pool[c] < need[c]!) take(c);
  }
  for (const options of cost.hybrid) {
    const colors = options.filter((o) => /^[WUBRG]$/.test(o)) as ManaColor[];
    if (!colors.some((c) => pool[c] > (need[c] ?? 0)) && !colors.some((c) => take(c))) return null;
  }
  const generic = cost.generic + cost.x * x + commanderTax(state, inst);
  const already = () => {
    const r = payCost(pool, cost, cost.x * x + commanderTax(state, inst), p.life);
    return r !== null;
  };
  let guard = 0;
  while (!already() && guard++ < generic + 20) {
    // Pour le générique : d'abord l'incolore, puis les sources les plus polyvalentes en dernier.
    const s = sources.filter((s) => !used.has(s.iid)).sort((a, b) => (a.colors.includes("C") ? -1 : 0) - (b.colors.includes("C") ? -1 : 0) || a.colors.length - b.colors.length)[0];
    if (!s) return null;
    take(s.colors[0]);
  }
  return already() ? plan : null;
}

export { isCreature, isLand };
