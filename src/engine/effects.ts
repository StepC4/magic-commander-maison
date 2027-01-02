// Effets réutilisables par les scripts de cartes.
import type { Card, CardDb } from "../shared/cards.ts";
import { choiceHandler } from "./cardScripts.ts";
import { cardData, isCreature, isLand } from "./characteristics.ts";
import { addCounters, log, moveCard, playerName, shuffle } from "./ops.ts";
import type { GameState, Pending } from "./types.ts";

/** Ajoute un choix à faire : immédiatement s'il n'y en a pas déjà un, sinon dans la file. */
export function ask(state: GameState, p: Pending) {
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

/**
 * Chercher dans la bibliothèque. Les cartes possibles sont proposées au joueur ;
 * s'il n'y en a aucune, on mélange simplement.
 */
export function searchLibrary(
  db: CardDb,
  state: GameState,
  player: number,
  filter: (card: Card) => boolean,
  opts: { to: "hand" | "battlefield" | "graveyard" | "library-top"; tapped?: boolean; max?: number; prompt: string; reveal?: boolean; counters?: Record<string, number>; then?: { key: string; data: Record<string, unknown> }; slots?: ((card: Card) => boolean)[] },
) {
  const p = state.players[player];
  state.events.push({ kind: "search", player });
  // « une carte Forêt et une carte Plaine » : une recherche unique, une carte par emplacement (slots ; filter est ignoré).
  const slotIids = opts.slots?.map((f) => p.library.filter((iid) => f(cardData(db, state.cards[iid]))));
  const options = slotIids ? [...new Set(slotIids.flat())] : p.library.filter((iid) => filter(cardData(db, state.cards[iid])));
  if (!options.length) {
    log(state, `${playerName(state, player)} ne trouve aucune carte.`);
    shuffle(state, p.library);
    if (opts.then) choiceHandler(opts.then.key)?.(db, state, player, { iids: [] }, opts.then.data);
    return;
  }
  ask(state, {
    kind: "search",
    then: opts.then,
    player,
    prompt: opts.prompt,
    options,
    min: 0,
    max: slotIids ? slotIids.length : opts.max ?? 1,
    slots: slotIids,
    to: opts.to,
    tapped: opts.tapped,
    counters: opts.counters,
    shuffle: true,
    reveal: opts.reveal,
  });
}

/** Les cartes choisies peuvent-elles remplir chacune un emplacement différent (une carte Forêt et une carte Plaine) ? */
export function slotsFeasible(slots: string[][] | undefined, chosen: string[]): boolean {
  if (!slots) return true;
  const fill = (i: number, used: number[]): boolean => i >= chosen.length || slots.some((sl, k) => !used.includes(k) && sl.includes(chosen[i]) && fill(i + 1, [...used, k]));
  return new Set(chosen).size === chosen.length && fill(0, []);
}

/** Applique le résultat d'une recherche (appelé par le moteur après le choix du joueur). */
export function finishSearch(state: GameState, pending: Extract<Pending, { kind: "search" }>, chosen: string[]) {
  const p = state.players[pending.player];
  for (const iid of chosen) {
    const name = state.cards[iid].name;
    if (pending.to === "library-top") {
      moveCard(state, iid, "library", "top");
    } else {
      moveCard(state, iid, pending.to);
      if (pending.to === "battlefield" && pending.tapped) state.cards[iid].tapped = true;
      if (pending.to === "battlefield" && pending.counters) for (const [k, n] of Object.entries(pending.counters)) state.cards[iid].counters[k] = n;
    }
    const hidden = pending.to === "hand" && !pending.reveal;
    log(state, `${p.name} prend ${hidden ? "une carte" : name}${pending.to === "battlefield" ? " (sur le champ de bataille)" : ""}.`);
  }
  if (pending.shuffle) {
    // Si la carte doit aller sur le dessus, on mélange d'abord le reste.
    if (pending.to === "library-top") {
      const top = p.library.filter((i) => chosen.includes(i));
      const rest = p.library.filter((i) => !chosen.includes(i));
      shuffle(state, rest);
      p.library = [...top, ...rest];
    } else shuffle(state, p.library);
  }
}

/** Filtres de recherche courants à partir d'un texte comme "Mountain or Plains" ou "basic land". */
export function landFilter(text: string): (card: Card) => boolean {
  const t = text.trim();
  if (/^basic land$/i.test(t)) return (c) => isLand(c) && c.typeLine.includes("Basic");
  if (/^basic (\w+)$/i.test(t)) {
    const type = /^basic (\w+)$/i.exec(t)![1];
    return (c) => isLand(c) && c.typeLine.includes("Basic") && c.typeLine.includes(type);
  }
  if (/^land$/i.test(t)) return (c) => isLand(c);
  const types = t.split(/,\s*|\s+or\s+|,?\s*or\s+/).map((x) => x.replace(/^(an?|or)\s+/, "").trim()).filter(Boolean);
  return (c) => isLand(c) && types.some((ty) => c.typeLine.includes(ty));
}

export function creatureFilter(card: Card) {
  return isCreature(card);
}

/** Bonus de force/endurance jusqu'à la fin du tour. */
export function pump(state: GameState, iid: string, p: number, t: number) {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  inst.boost = [inst.boost[0] + p, inst.boost[1] + t];
}

export function grantUntilEndOfTurn(state: GameState, iid: string, ...keywords: string[]) {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  inst.grants.push(...keywords);
}

export const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

export function parseNumber(word: string): number {
  const w = word.toLowerCase();
  return NUMBERS[w] ?? (parseInt(w, 10) || 0);
}

/**
 * Adaptation N : N marqueurs +1/+1 si la créature n'en a aucun.
 * Biomancer's Familiar : la prochaine adaptation de ce tour se fait comme si elle n'avait pas de marqueur +1/+1.
 */
export function adapt(state: GameState, iid: string | undefined, n: number) {
  const me = iid ? state.cards[iid] : undefined;
  if (!me || me.zone !== "battlefield") return;
  const fresh = me.adaptFresh === state.turn;
  delete me.adaptFresh;
  if ((me.counters["+1/+1"] ?? 0) > 0 && !fresh) {
    log(state, `${me.name} a déjà des marqueurs +1/+1 : l'adaptation ne fait rien.`);
    return;
  }
  addCounters(state, me.iid, "+1/+1", n);
}
