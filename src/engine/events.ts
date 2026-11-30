// Événements de partie et capacités déclenchées.
import type { CardDb } from "../shared/cards.ts";
import { scriptFor, type GameEvent, type TriggeredAbility } from "./cardScripts.ts";
import { cardData, isLand } from "./characteristics.ts";
import { log, nextPlayer } from "./ops.ts";
import { possibleTargets } from "./targets.ts";
import type { CardInstance, GameState, StackItem } from "./types.ts";

export function emit(state: GameState, event: GameEvent) {
  state.events.push(event);
}

function triggerItem(state: GameState, source: CardInstance, ability: TriggeredAbility, index: number, event: GameEvent): StackItem {
  return {
    id: `s${state.nextId++}`,
    name: source.name,
    controller: source.controller,
    targets: [],
    x: 0,
    label: `${source.name} : ${ability.label}`,
    ability: `${source.name}#t${index}`,
    source: source.iid,
    data: { event },
  };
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
    const check = (inst: CardInstance) => {
      if (seen.has(inst.iid)) return;
      seen.add(inst.iid);
      const script = scriptFor(db, cardData(db, inst));
      script.triggered.forEach((ab, i) => {
        if (ab.event !== event.kind) return;
        if (inst.zone !== "battlefield" && !ab.fromGraveyard) return;
        try {
          if (!ab.condition(db, state, inst, event)) return;
        } catch {
          return;
        }
        state.triggers.push(triggerItem(state, inst, ab, i, event));
      });
    };
    for (const iid of [...state.battlefield]) if (state.cards[iid]) check(state.cards[iid]);
    // La carte qui vient de quitter le champ de bataille voit aussi l'événement (« quand cette créature meurt »).
    if ((event.kind === "dies" || event.kind === "leaves") && event.snapshot) {
      const now = state.cards[event.iid!];
      const snap = { ...event.snapshot, zone: now?.zone ?? "graveyard" } as CardInstance;
      seen.delete(snap.iid);
      const script = scriptFor(db, cardData(db, snap));
      script.triggered.forEach((ab, i) => {
        if (ab.event !== event.kind || !ab.fromGraveyard) return;
        if (!ab.condition(db, state, snap, event)) return;
        state.triggers.push(triggerItem(state, snap, ab, i, event));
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
      if (options.length === 1 && ability.targets.length === 1) {
        item.targets = options;
      } else {
        // On demande les cibles ; les déclenchements suivants attendent.
        state.pending = { kind: "triggerTargets", player: item.controller, item };
        state.triggers = sorted.slice(i + 1);
        return;
      }
    }
    pushTrigger(state, item);
  }
}

export function pushTrigger(state: GameState, item: StackItem) {
  state.stack.push(item);
  log(state, `Déclenchement : ${item.label}.`);
  state.priority = state.activePlayer;
  state.passes = 0;
}

export function abilityOf(db: CardDb, state: GameState, item: StackItem): TriggeredAbility | undefined {
  if (!item.ability) return undefined;
  const [name, key] = item.ability.split("#");
  if (!key?.startsWith("t")) return undefined;
  const src = item.source ? state.cards[item.source] : undefined;
  const card = src ? cardData(db, src) : cardData(db, { name, token: undefined } as CardInstance);
  return scriptFor(db, card).triggered[parseInt(key.slice(1), 10)];
}
