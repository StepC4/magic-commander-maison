// Événements de partie et capacités déclenchées.
import type { CardDb } from "../shared/cards.ts";
import { lookupCard, type Card } from "../shared/cards.ts";
import { keywordAbility, scriptFor, type ActivatedAbility, type GameEvent, type TriggeredAbility } from "./cardScripts.ts";
import { abilitiesLost, cardData, grantsFor, isCreature, isLand, isPermanentCard } from "./characteristics.ts";
import { moveCard } from "./ops.ts";
import { log, nextPlayer } from "./ops.ts";
import { possibleTargets } from "./targets.ts";
import type { CardInstance, GameState, StackItem } from "./types.ts";

export function emit(state: GameState, event: GameEvent) {
  state.events.push(event);
}

function triggerItem(state: GameState, source: CardInstance, ability: TriggeredAbility, key: string, event: GameEvent): StackItem {
  return {
    id: `s${state.nextId++}`,
    name: source.name,
    controller: source.controller,
    targets: [],
    x: 0,
    label: `${source.name} : ${ability.label}`,
    ability: key,
    source: source.iid,
    data: { event },
  };
}

/** Capacité sans permanent source (initiative, emblème…), désignée par "@nom". */
export function keywordTrigger(state: GameState, name: string, controller: number, label: string, event: GameEvent, source?: string): StackItem {
  return { id: `s${state.nextId++}`, name: label, controller, targets: [], x: 0, label, ability: `@${name}`, source, data: { event } };
}

/** Transforme les événements en attente en capacités déclenchées. */
export function processEvents(db: CardDb, state: GameState) {
  while (state.events.length) {
    const event = state.events.shift()!;
    // Atterrissage : un terrain arrive.
    if (event.kind === "etb" && event.iid && state.cards[event.iid] && isLand(cardData(db, state.cards[event.iid]))) {
      state.events.unshift({ kind: "landfall", iid: event.iid, player: state.cards[event.iid].controller });
    }
    const seen = new Set<string>();
    // Règles générales liées à l'événement : « descendre », créatures mortes, initiative, emblèmes.
    if (event.kind === "toGraveyard" && event.iid && state.cards[event.iid] && event.player !== undefined) {
      if (isPermanentCard(cardData(db, state.cards[event.iid]))) state.players[event.player].descended = state.turn;
    }
    if (event.kind === "dies" && event.snapshot && !event.snapshot.isToken && isCreature(cardData(db, event.snapshot))) {
      state.diedThisTurn = (state.diedThisTurn ?? 0) + 1;
    }
    if (event.kind === "upkeep" && event.player !== undefined && state.initiative === event.player) {
      state.triggers.push(keywordTrigger(state, "undercity", event.player, "Initiative : s'aventurer dans l'Undercity", event));
    }
    if (event.kind === "combatDamagePlayer" && event.player !== undefined && state.initiative === event.player && event.iid) {
      const who = state.cards[event.iid]?.controller;
      if (who !== undefined && who !== event.player) {
        state.initiative = who;
        log(state, `${state.players[who].name} prend l'initiative.`);
        state.triggers.push(keywordTrigger(state, "undercity", who, "Initiative : s'aventurer dans l'Undercity", event));
      }
    }
    if (event.kind === "cast" && event.player !== undefined && state.players[event.player].emblems?.includes("chandra")) {
      state.triggers.push(keywordTrigger(state, "chandraEmblem", event.player, "Emblème de Chandra : 5 blessures", event));
    }
    // Exil « jusqu'à ce que ce permanent quitte le champ de bataille » : la carte revient.
    if (event.kind === "leaves" && event.iid) {
      for (const p of state.players) {
        for (const iid of [...p.exile]) {
          const c = state.cards[iid];
          if (c?.exiledBy !== event.iid) continue;
          delete c.exiledBy;
          moveCard(state, iid, "battlefield");
          log(state, `${c.name} revient sur le champ de bataille.`);
        }
      }
      // Contrôle « tant que ce permanent reste en jeu » : il revient à son propriétaire.
      for (const iid of state.battlefield) {
        const c = state.cards[iid];
        if (c?.stolenBy !== event.iid) continue;
        delete c.stolenBy;
        delete c.suppressed;
        c.controller = c.owner;
        c.sick = true;
        log(state, `${c.name} revient sous le contrôle de ${state.players[c.owner].name}.`);
      }
    }
    const fire = (inst: CardInstance, ab: TriggeredAbility, key: string) => {
      if (ab.event !== event.kind) return;
      if (inst.zone !== "battlefield" && !ab.fromGraveyard) return;
      try {
        if (!ab.condition(db, state, inst, event)) return;
      } catch {
        return;
      }
      state.triggers.push(triggerItem(state, inst, ab, key, event));
    };
    const check = (inst: CardInstance) => {
      if (seen.has(inst.iid)) return;
      seen.add(inst.iid);
      if (abilitiesLost(db, state, inst)) return;
      const script = scriptFor(db, cardData(db, inst));
      script.triggered.forEach((ab, i) => fire(inst, ab, `${inst.name}#t${i}`));
      // Capacités données par d'autres permanents (slivers…).
      for (const g of grantsFor(db, state, inst)) g.st.triggered?.forEach((ab, j) => fire(inst, ab, `${g.grantor.name}#gT${g.si}.${j}`));
    };
    for (const iid of [...state.battlefield]) if (state.cards[iid]) check(state.cards[iid]);
    // Cascade d'un sort qui a ce mot-clé lui-même.
    if (event.kind === "cast" && event.iid && state.cards[event.iid]) {
      const spell = state.cards[event.iid];
      if (cardData(db, spell).keywords.includes("Cascade")) {
        state.triggers.push({
          id: `s${state.nextId++}`,
          name: spell.name,
          controller: spell.controller,
          targets: [],
          x: 0,
          label: `${spell.name} : cascade`,
          ability: "@cascade",
          source: spell.iid,
          data: { event },
        });
      }
    }
    // La carte qui vient de quitter le champ de bataille voit aussi l'événement (« quand cette créature meurt »).
    if ((event.kind === "dies" || event.kind === "leaves") && event.snapshot) {
      const now = state.cards[event.iid!];
      const snap = { ...event.snapshot, zone: now?.zone ?? "graveyard" } as CardInstance;
      seen.delete(snap.iid);
      const script = scriptFor(db, cardData(db, snap));
      script.triggered.forEach((ab, i) => {
        if (ab.event !== event.kind || !ab.fromGraveyard) return;
        if (!ab.condition(db, state, snap, event)) return;
        state.triggers.push(triggerItem(state, snap, ab, `${snap.name}#t${i}`, event));
      });
    }
  }
}

/**
 * Met les capacités déclenchées sur la pile, joueur actif d'abord (APNAP).
 * Celles qui ont des cibles demandent un choix au joueur.
 */
export function flushTriggers(db: CardDb, state: GameState) {
  if (!state.triggers.length || state.pending) return;
  const order: number[] = [];
  let id = state.activePlayer;
  for (let i = 0; i < state.players.length; i++) {
    order.push(id);
    id = nextPlayer(state, id);
  }
  const sorted = [...state.triggers].sort((a, b) => order.indexOf(a.controller) - order.indexOf(b.controller));
  state.triggers = [];
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const ability = abilityOf(db, state, item);
    if (ability?.targets?.length) {
      const options = possibleTargets(state, db, ability.targets[0], item.controller, item.source);
      if (!options.length) {
        log(state, `${item.label} : aucune cible possible, la capacité est retirée.`);
        continue;
      }
      // On demande toujours les cibles au joueur ; les déclenchements suivants attendent.
      state.pending = { kind: "triggerTargets", player: item.controller, item };
      state.triggers = sorted.slice(i + 1);
      return;
    }
    pushTrigger(state, item);
  }
}

export function pushTrigger(state: GameState, item: StackItem) {
  state.stack.push(item);
  log(state, `Déclenchement : ${item.label}.`);
  for (const t of item.targets) if (t.kind === "card") emit(state, { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id });
  state.priority = state.activePlayer;
  state.passes = 0;
}

/** Retrouve la carte qui porte une capacité, à partir de son nom (jeton compris). */
function cardNamed(db: CardDb, state: GameState, name: string, source?: CardInstance): Card | undefined {
  if (source && source.name === name) return cardData(db, source);
  const card = lookupCard(db, name);
  if (card) return card;
  const tok = Object.values(state.cards).find((c) => c.name === name && c.token);
  return tok?.token;
}

/** Capacité (activée ou déclenchée) désignée par la clé d'un élément de la pile. */
export function abilityByKey(db: CardDb, state: GameState, key: string, sourceIid?: string): ActivatedAbility | TriggeredAbility | undefined {
  if (key.startsWith("@")) return keywordAbility(key.slice(1));
  const [name, k] = key.split("#");
  if (!k) return undefined;
  const card = cardNamed(db, state, name, sourceIid ? state.cards[sourceIid] : undefined);
  if (!card) return undefined;
  const script = scriptFor(db, card);
  if (k.startsWith("t")) return script.triggered[parseInt(k.slice(1), 10)];
  if (k.startsWith("a")) return script.activated[parseInt(k.slice(1), 10)];
  const m = /^g([AT])(\d+)\.(\d+)$/.exec(k);
  if (!m) return undefined;
  const st = script.statics[parseInt(m[2], 10)];
  return (m[1] === "A" ? st?.activated : st?.triggered)?.[parseInt(m[3], 10)];
}

export function abilityOf(db: CardDb, state: GameState, item: StackItem): TriggeredAbility | undefined {
  if (!item.ability) return undefined;
  const ab = abilityByKey(db, state, item.ability, item.source);
  return ab && "event" in ab ? ab : undefined;
}
