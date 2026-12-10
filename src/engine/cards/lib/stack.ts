// Bibliothèque commune : choisir des sorts et capacités sur la pile, changer leurs cibles.
import type { CardDb } from "../../../shared/cards.ts";
import { lookupCard } from "../../../shared/cards.ts";
import { scriptFor } from "../../cardScripts.ts";
import { cardData, isInstant, isSorcery } from "../../characteristics.ts";
import { ask } from "../../effects.ts";
import { stackItemSpecs, targetChoiceLabel } from "../../game.ts";
import {
  log
} from "../../ops.ts";
import { possibleTargets } from "../../targets.ts";
import type { GameState, Pending, StackItem } from "../../types.ts";

/** Éléments de la pile (hors celui qui se résout) qui conviennent. */
export function stackChoices(state: GameState, filter: (s: StackItem) => boolean): StackItem[] {
  return state.stack.filter(filter);
}

/** Spécifications des cibles d'un élément de la pile (sort, copie ou capacité). */
export function itemSpecs(db: CardDb, state: GameState, item: StackItem) {
  if (item.ability || item.iid) return stackItemSpecs(db, state, item);
  const card = lookupCard(db, item.name);
  return card ? (scriptFor(db, card).spell?.targets ?? []) : [];
}

export const isInstantOrSorceryItem = (db: CardDb, state: GameState, s: StackItem) => {
  if (s.ability) return false;
  const card = s.iid && state.cards[s.iid] ? cardData(db, state.cards[s.iid]) : lookupCard(db, s.name);
  return !!card && (isInstant(card) || isSorcery(card));
};

/** Changer la cible d'un sort ou d'une capacité à une seule cible (une autre cible valide, s'il y en a une). */
export function changeTarget(db: CardDb, state: GameState, player: number, item: StackItem) {
  const spec = itemSpecs(db, state, item)[0];
  const current = item.targets[0];
  if (!spec) return;
  const options = possibleTargets(state, db, spec, item.controller, item.source ?? item.iid).filter((t) => JSON.stringify(t) !== JSON.stringify(current));
  if (!options.length) {
    log(state, `${item.name} n'a pas d'autre cible possible.`);
    return;
  }
  ask(state, { kind: "chooseMode", player, prompt: `Nouvelle cible pour ${item.label} ?`, modes: options.map((t) => targetChoiceLabel(state, t)), key: "changeTarget", data: { item: item.id, options } });
}
