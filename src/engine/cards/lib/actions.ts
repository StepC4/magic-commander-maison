// Bibliothèque commune : actions de mots-clés (proliférer, terre-pliage, dévotion, amasser, l'Anneau, copier des jetons, conspirer…).
import type { Card, CardDb } from "../../../shared/cards.ts";
import { lookupCard } from "../../../shared/cards.ts";
import { choiceHandler, defineChoice, scriptFor } from "../../cardScripts.ts";
import {
  battlefieldOf,
  cardData,
  hasCreatureType,
  isCreature,
  isLand,
  isPlaneswalker
} from "../../characteristics.ts";
import { applyEtbRules, castWithoutPaying, newInstance } from "../../game.ts";
import { addCounters, addPoison, createToken, drawCards, log, opponents, playerName, tokenDef } from "../../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../../types.ts";
import { alive, choose, creaturesOf } from "./base.ts";

/** Proliférer : le joueur choisit les permanents ; les adversaires empoisonnés reçoivent un marqueur de plus. */
export function proliferate(state: GameState, player: number) {
  // Tekuthal, Inquiry Dominus : « si vous deviez proliférer, proliférez deux fois ».
  const times = 2 ** state.battlefield.filter((i) => state.cards[i]?.controller === player && state.cards[i].name === "Tekuthal, Inquiry Dominus" && !state.cards[i].suppressed).length;
  for (let k = 0; k < times; k++) proliferateOnce(state, player);
}

function proliferateOnce(state: GameState, player: number) {
  state.events.push({ kind: "proliferated", player });
  for (const o of opponents(state, player)) {
    if (state.players[o].poison > 0) {
      addPoison(state, o, player, 1);
      log(state, `${playerName(state, o)} reçoit un marqueur poison de plus.`);
    }
  }
  for (const q of state.players) if (!q.lost && q.id !== player && (q.rad ?? 0) > 0 && opponents(state, player).includes(q.id)) q.rad! += 1;
  const options = state.battlefield.filter((i) => Object.values(state.cards[i].counters).some((n) => n > 0));
  choose(state, player, "Proliférer : choisis les permanents qui reçoivent un marqueur de chaque sorte.", options, 0, options.length, "proliferate");
}

/** Earthbend N : un terrain que vous contrôlez devient une créature 0/0 avec la célérité et N marqueurs. */
export function earthbend(db: CardDb, state: GameState, player: number, n: number) {
  const lands = battlefieldOf(state, player).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
  choose(state, player, `Earthbend ${n} : quel terrain devient une créature ?`, lands, 1, 1, "earthbend", { n });
}

/** Dévotion d'un joueur à une couleur : symboles de cette couleur dans les coûts de mana de ses permanents. */
export function devotion(db: CardDb, state: GameState, player: number, color: ManaColor): number {
  return battlefieldOf(state, player).reduce((n, c) => n + ((cardData(db, c).manaCost.split(" // ")[0].match(/\{[^}]*\}/g) ?? []).filter((sym) => sym.includes(color)).length), 0);
}

/** Noms de cartes de la partie ayant des capacités activées (Pithing Needle). */
export function namesWithAbilities(db: CardDb, state: GameState, includeMana: boolean): string[] {
  const names = new Set<string>();
  for (const c of Object.values(state.cards)) {
    const card = cardData(db, { ...c, animated: undefined, backFace: undefined });
    if (isLand(card) && !includeMana) continue;
    const script = scriptFor(db, card);
    if (script.activated.some((a) => includeMana || !a.isMana) || isPlaneswalker(card)) names.add(card.name);
  }
  return [...names].sort();
}

const ORC_ARMY = tokenDef("Orc Army", "Token Creature — Orc Army", 0, 0, ["B"]);

/** Amasser des Orcs N : un marqueur +1/+1 sur une Armée (créée 0/0 si on n'en a pas). */
export function amassOrcs(db: CardDb, state: GameState, player: number, n: number) {
  let army = battlefieldOf(state, player).find((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Army"));
  if (!army) army = state.cards[createToken(state, player, ORC_ARMY, 1)[0]];
  else if (!hasCreatureType(db, state, army, "Orc")) army.grants.push("Orc");
  addCounters(state, army.iid, "+1/+1", n);
  log(state, `${playerName(state, player)} amasse des Orcs ${n}.`);
}

// ───────────────────────── L'Anneau ─────────────────────────

/** L'Anneau tente le joueur : son niveau monte (4 au plus) et il choisit un porteur parmi ses créatures. */
export function ringTempts(db: CardDb, state: GameState, player: number, then?: { key: string; data: Record<string, unknown> }) {
  const p = state.players[player];
  p.ringLevel = Math.min(4, (p.ringLevel ?? 0) + 1);
  log(state, `L'Anneau tente ${p.name} (niveau ${p.ringLevel}).`);
  state.events.push({ kind: "ringTempts", player });
  const creatures = creaturesOf(db, state, player).map((i) => i.iid);
  if (creatures.length) {
    choose(state, player, "L'Anneau te tente : choisis ton porteur de l'Anneau.", creatures, 1, 1, "ringBearer", { then });
    return;
  }
  if (then) choiceHandler(then.key)?.(db, state, player, {}, then.data);
}

defineChoice("ringBearer", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c && c.controller === player) {
    state.players[player].ringBearer = c.iid;
    log(state, `${c.name} est le porteur de l'Anneau de ${playerName(state, player)}.`);
  }
  const then = data.then as { key: string; data: Record<string, unknown> } | undefined;
  if (then) choiceHandler(then.key)?.(db, state, player, {}, then.data);
});

/** Copie d'une carte (pas d'un sort) lancée sans payer son coût de mana : elle cesse d'exister en quittant la pile. */
export function castCardCopy(db: CardDb, state: GameState, player: number, name: string) {
  const card = lookupCard(db, name);
  if (!card) return;
  const iid = `t${state.nextId++}`;
  state.cards[iid] = { ...newInstance(iid, card.name, player, "exile", false), isToken: true, token: { ...structuredClone(card), layout: "copy" } };
  state.players[player].exile.push(iid);
  log(state, `${playerName(state, player)} copie ${card.name}.`);
  if (!castWithoutPaying(db, state, player, iid)) {
    state.players[player].exile = state.players[player].exile.filter((i) => i !== iid);
    delete state.cards[iid];
  }
}

/** Jetons copies d'un permanent (jeton ou carte), éventuellement non légendaires. */
export function copyTokens(db: CardDb, state: GameState, controller: number, inst: CardInstance, n: number, notLegendary = false): string[] {
  const card = structuredClone(cardData(db, { ...inst, animated: undefined }));
  const def: Card = { ...card, typeLine: notLegendary ? card.typeLine.replace("Legendary ", "") : card.typeLine, layout: card.layout === "token" ? "token" : "copy" };
  const ids = createToken(state, controller, def, n);
  for (const iid of ids) applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, controller)} crée ${ids.length} jeton(s) copie(s) de ${inst.name}.`);
  return ids;
}

/** Conniver : piocher, défausser, marqueur +1/+1 si la carte défaussée n'est pas un terrain. */
export function connive(state: GameState, player: number, iid: string) {
  drawCards(state, player, 1);
  choose(state, player, "Conniver : quelle carte défausser ?", [...state.players[player].hand], 1, 1, "connive", { iid });
}
