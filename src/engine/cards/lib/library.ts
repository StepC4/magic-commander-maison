// Bibliothèque commune : regarder et ranger le dessus de sa bibliothèque (regard, surveillance, explorer).
import type { CardDb } from "../../../shared/cards.ts";
import { choiceHandler, defineChoice } from "../../cardScripts.ts";
import {
  cardData,
  isLand
} from "../../characteristics.ts";
import { askYesNo } from "../../game.ts";
import { addCounters, drawCards, log, moveCard, playerName } from "../../ops.ts";
import type { GameState } from "../../types.ts";
import { alive, choose } from "./base.ts";

/** Regard N : le joueur choisit les cartes à mettre au-dessous. */
export function scry(state: GameState, player: number, n: number, then: Record<string, unknown> = {}) {
  const top = state.players[player].library.slice(0, n);
  if (!top.length) return afterLook(state, player, then);
  choose(state, player, `Regard ${n} : choisis les cartes à mettre au-dessous de ta bibliothèque (les autres restent dessus).`, top, 0, top.length, "scryBottom", { top, then });
}

/** Surveillance N : le joueur choisit les cartes à mettre au cimetière. */
export function surveil(state: GameState, player: number, n: number) {
  const top = state.players[player].library.slice(0, n);
  choose(state, player, `Surveillance ${n} : choisis les cartes à mettre au cimetière (les autres restent dessus).`, top, 0, top.length, "surveilYard", { top });
}

defineChoice("scryBottom", (_db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  if (chosen.length > 1) orderCards(state, player, chosen, "bottom", data.then as Record<string, unknown>, (data.top as string[] | undefined) ?? []);
  else {
    for (const iid of chosen) moveCard(state, iid, "library", "bottom");
    orderTop(state, player, ((data.top as string[] | undefined) ?? []).filter((i) => !chosen.includes(i)), (data.then as Record<string, unknown>) ?? {});
  }
  log(state, `${playerName(state, player)} met ${chosen.length} carte(s) au-dessous de sa bibliothèque.`);
});

defineChoice("surveilYard", (_db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  for (const iid of chosen) moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} met ${answer.iids?.map((i) => state.cards[i]?.name).join(", ") || "aucune carte"} au cimetière.`);
  orderTop(state, player, ((data.top as string[] | undefined) ?? []).filter((i) => !chosen.includes(i)), {});
});

/**
 * Le joueur range les cartes regardées : une par une, de la plus haute à la plus basse.
 * `where` = "top" : elles restent sur le dessus ; "bottom" : elles vont au-dessous, dans l'ordre choisi.
 */
export function orderCards(state: GameState, player: number, cards: string[], where: "top" | "bottom", then: Record<string, unknown> = {}, top: string[] = [], placed: string[] = []) {
  const lib = state.players[player].library;
  const left = cards.filter((i) => lib.includes(i) && !placed.includes(i));
  if (left.length <= 1) {
    const order = [...placed, ...left].filter((i) => lib.includes(i));
    for (const iid of order) lib.splice(lib.indexOf(iid), 1);
    if (where === "top") lib.unshift(...order);
    else lib.push(...order);
    // Après le dessous (regard) : ranger aussi celles qui restent dessus.
    if (where === "bottom") return orderTop(state, player, top.filter((i) => !cards.includes(i)), then);
    return afterLook(state, player, then);
  }
  const prompt =
    where === "top"
      ? placed.length ? "Quelle carte juste en dessous ?" : "Quelle carte mettre tout en haut de ta bibliothèque ?"
      : placed.length ? "Quelle carte ensuite (vers le bas) ?" : "Au-dessous de ta bibliothèque : quelle carte en premier (la plus haute des cartes du dessous) ?";
  choose(state, player, prompt, left, 1, 1, "orderLook", { cards, where, then, top, placed });
}

function orderTop(state: GameState, player: number, cards: string[], then: Record<string, unknown>) {
  orderCards(state, player, cards, "top", then);
}

defineChoice("orderLook", (_db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  const placed = [...(data.placed as string[]), ...(pick ? [pick] : [])];
  orderCards(state, player, data.cards as string[], data.where as "top" | "bottom", data.then as Record<string, unknown>, data.top as string[], placed);
});

/** Suite d'un regard (Omen of the Sea : on pioche après avoir regardé). */
function afterLook(state: GameState, player: number, then: Record<string, unknown> = {}) {
  if (typeof then.draw === "number" && then.draw > 0) drawCards(state, player, then.draw);
  // Suite propre à une carte (Lim-Dûl's Vault).
  if (typeof then.after === "string") choiceHandler(then.after)?.(null as never, state, player, {}, then);
}

// ───────────────────────── Explorer (jeton Carte) ─────────────────────────

export function explore(db: CardDb, state: GameState, iid: string) {
  exploreAll(db, state, [iid]);
}

/** Plusieurs explorations à la suite (Hakbal) : la suivante attend la réponse sur la carte révélée. */
export function exploreAll(db: CardDb, state: GameState, iids: string[]) {
  const queue: string[] = [];
  for (const iid of iids) {
    const inst = alive(state, iid);
    if (!inst) continue;
    // Topography Tracker : « à la place, elle explore, puis elle explore de nouveau ».
    const extra = state.battlefield.filter((i) => state.cards[i]?.name === "Topography Tracker" && state.cards[i].controller === inst.controller && !state.cards[i].suppressed).length;
    for (let n = 0; n <= extra; n++) queue.push(iid);
  }
  runExplore(db, state, queue);
}

function runExplore(db: CardDb, state: GameState, queue: string[]) {
  const [iid, ...rest] = queue;
  if (iid === undefined) return;
  const inst = alive(state, iid);
  const p = inst ? state.players[inst.controller] : undefined;
  if (!inst || !p) return runExplore(db, state, rest);
  const top = p.library[0];
  if (!top) {
    addCounters(state, iid, "+1/+1", 1);
    state.events.push({ kind: "explored", iid, player: inst.controller, amount: 0 });
    return runExplore(db, state, rest);
  }
  const card = cardData(db, state.cards[top]);
  log(state, `${inst.name} explore : ${card.name}.`);
  state.events.push({ kind: "explored", iid, player: inst.controller, amount: isLand(card) ? 1 : 0 });
  if (isLand(card)) {
    moveCard(state, top, "hand");
    return runExplore(db, state, rest);
  }
  addCounters(state, iid, "+1/+1", 1);
  askYesNo(state, inst.controller, `Explorer : mettre ${card.name} au cimetière (sinon elle reste sur le dessus) ?`, "exploreYard", { iid: top, rest });
}

defineChoice("exploreYard", (db, state, _p, answer, data) => {
  if (answer.yes && state.cards[data.iid as string]?.zone === "library") moveCard(state, data.iid as string, "graveyard");
  runExplore(db, state, (data.rest as string[] | undefined) ?? []);
});
