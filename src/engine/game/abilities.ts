// Moteur : capacités activées.
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { loyaltyGain } from "../ops.ts";
import { type ActivatedAbility, scriptFor, emblemAbility, costOf, defineChoice } from "../cardScripts.ts";
import { subtypes, abilitiesLost, hasCreatureType, cardData, grantsFor, battlefieldOf, isCreature, hasKeyword, power, isLand, isPlaneswalker, nameOf } from "../characteristics.ts";
import { kopalaTax } from "../ward.ts";
import { anyMax, anyMin, emit } from "../events.ts";
import { parseCost } from "../mana.ts";
import { lifeLocked, canBeSacrificed, addCounters, log, playerName, payLife, moveSacrificed, moveCard, describeTarget } from "../ops.ts";
import { isValidTarget, possibleTargets } from "../targets.ts";
import { hasPriority } from "../teams.ts";
import type { GameState, CardInstance, Pending, Action, ManaColor, StackItem } from "../types.ts";
import { RuleError } from "./setup.ts";
import { getCard } from "./actions.ts";
import { elixir } from "./turns.ts";
import { isSorcerySpeed, revoked, badgermole, askLandManaBonus, reflectMana, monumentBonus } from "./lands.ts";
import { splitSecond, payMana } from "./costs.ts";
import { ctxFor, emitTargeted } from "./stack.ts";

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
  // Face cachée : on peut la retourner face visible en payant son coût (action spéciale, définie dans cards/lib/facedown.ts).
  const faceUp = inst.zone === "battlefield" && inst.faceDown?.cost && emblemAbility("faceUp") ? [{ ab: emblemAbility("faceUp").ability, key: "@emblem:faceUp" }] : [];
  // Archway of Innovation : le prochain sort lancé ce tour-ci a l'improvisation.
  const improviseNext = inst.zone === "hand" && state.players[inst.owner]?.improviseTurn === state.turn && emblemAbility("improviseNext") ? [{ ab: emblemAbility("improviseNext").ability, key: "@emblem:improviseNext" }] : [];
  return [...own, ...merged, ...granted, ...brewmasterAbilities(db, state, inst), ...dragonGodAbilities(db, state, inst), ...improviseNext, ...cauldronAbilities(db, state, inst), ...emblems, ...tempEmblems, ...marvinAbilities(db, state, inst), ...(inst.zone === "battlefield" && inst.copied?.oracleText.includes("except it has flying and this ability") ? [{ ab: scriptFor(db, lookupCard(db, "Likeness Looter")!).activated[1], key: "Likeness Looter#a1" }] : []), ...snoopAbilities(db, state, inst), ...copyLineAbilities(db, inst), ...faceUp];
}

/** Nicol Bolas, Dragon-God : toutes les capacités de loyauté des autres planeswalkers sur le champ de bataille. */
function dragonGodAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || abilitiesLost(db, state, inst) || cardData(db, inst).name !== "Nicol Bolas, Dragon-God") return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  for (const o of state.battlefield.map((i) => state.cards[i])) {
    if (!o || o.iid === inst.iid || abilitiesLost(db, state, o) || !isPlaneswalker(cardData(db, o)) || cardData(db, o).name === "Nicol Bolas, Dragon-God") continue;
    scriptFor(db, cardData(db, o)).activated.forEach((ab, i) => {
      if (ab.cost.loyalty !== undefined || ab.costFor) out.push({ ab, key: `${o.name}#n${i}` });
    });
  }
  return out;
}

/** Marvin, Murderous Mimic : toutes les capacités activées des créatures que son contrôleur contrôle et qui n'ont pas le même nom. */
function marvinAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || abilitiesLost(db, state, inst) || cardData(db, inst).name !== "Marvin, Murderous Mimic") return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  for (const o of battlefieldOf(state, inst.controller)) {
    if (o.iid === inst.iid || o.isToken || abilitiesLost(db, state, o) || !isCreature(cardData(db, o))) continue;
    const card = cardData(db, o);
    if (nameOf(db, o) === nameOf(db, inst)) continue;
    scriptFor(db, card).activated.forEach((ab, i) => {
      if ((ab.zone ?? "battlefield") === "battlefield" && !ab.isMana) out.push({ ab, key: `${o.name}#n${i}` });
    });
  }
  return out;
}

/** Conspicuous Snoop : tant que la carte du dessus est un Gobelin, elle a toutes ses capacités activées. */
function snoopAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || abilitiesLost(db, state, inst) || cardData(db, inst).name !== "Conspicuous Snoop") return [];
  const top = state.cards[state.players[inst.controller].library[0]];
  if (!top || !hasCreatureType(db, state, top, "Goblin")) return [];
  const card = cardData(db, top);
  return scriptFor(db, card).activated.map((ab, i) => ({ ab, key: `${card.name}#n${i}` })).filter((x) => (x.ab.zone ?? "battlefield") === "battlefield");
}

/** Hazel's Brewmaster : les Nourritures de son contrôleur ont les capacités activées des cartes de créature exilées avec lui. */
function brewmasterAbilities(db: CardDb, state: GameState, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || !subtypes(cardData(db, inst)).includes("Food")) return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  for (const c of battlefieldOf(state, inst.controller)) {
    if (c.name !== "Hazel's Brewmaster" || abilitiesLost(db, state, c)) continue;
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
    if (!isSorcerySpeed(state, player) && !(ab.loyaltyInstant?.(db, state, inst))) return "Les capacités de loyauté s'activent pendant ta phase principale, pile vide.";
    if (loyaltyUsed(inst) >= loyaltyAllowed(state, inst)) return "Une seule capacité de loyauté par tour.";
    if (c.loyalty < 0 && (inst.counters.loyalty ?? 0) + carthExtra(db, state, player) < -c.loyalty) return "Pas assez de loyauté.";
  }
  if (!ab.isMana && splitSecond(db, state)) return "Fraction de seconde : seules les capacités de mana sont permises.";
  if (ab.sorcery && !isSorcerySpeed(state, player)) return "Seulement pendant ta phase principale, pile vide.";
  // Birgi, God of Storytelling : les créatures peuvent se vanter (boast) deux fois par tour au lieu d'une.
  const timesPerTurn = ab.label.startsWith("Vantardise") && battlefieldOf(state, inst.controller).some((o) => o.name.startsWith("Birgi, God of Storytelling") && !o.backFace && !abilitiesLost(db, state, o)) ? 2 : 1;
  if (ab.exhaust && inst.exhausted) return "Épuisement : cette capacité a déjà été activée.";
  if (ab.oncePerTurn && (inst.activations[`a${index}`] ?? 0) >= timesPerTurn) return "Une seule fois par tour.";
  if (c.life && (state.players[player].life < c.life || lifeLocked(state, player))) return "Pas assez de points de vie.";
  if (c.energy && (state.players[player].energy ?? 0) < c.energy) return "Pas assez d'énergie.";
  if (c.removeCounters && (inst.counters[c.removeCounters.kind] ?? 0) < c.removeCounters.n) return "Pas assez de marqueurs.";
  if (c.removeCounterFrom && !c.removeCounterFrom.n && !battlefieldOf(state, player).some((i) => hasAnyCounter(i, c.removeCounterFrom!.kind))) return "Aucun permanent à toi n'a de marqueur.";
  if (c.removeCounterFrom?.n && battlefieldOf(state, player).filter((i) => i.iid !== inst.iid && (c.removeCounterFrom!.filter?.(db, state, i) ?? true)).reduce((n, i) => n + counterTotal(i), 0) < c.removeCounterFrom.n) return "Pas assez de marqueurs.";
  if (c.sacrificeSelf && !canBeSacrificed(inst)) return `${inst.name} ne peut pas être sacrifié.`;
  if (c.sacrifice) {
    const opts = battlefieldOf(state, player).filter((i) => (c.sacrifice!.toHand || canBeSacrificed(i)) && c.sacrifice!.filter(db, state, i, inst));
    if (opts.length < c.sacrifice.n) return `Il faut sacrifier ${c.sacrifice.label}.`;
  }
  if (c.discard && state.players[player].hand.filter((i) => i !== inst.iid && (!c.discardFilter || c.discardFilter(db, state, state.cards[i]))).length < c.discard) return "Pas assez de cartes à défausser.";
  if (c.tapCreatures) {
    const avail = battlefieldOf(state, player).filter((i) => !i.tapped && i.iid !== (c.tap ? inst.iid : "") && c.tapCreatures!.filter(db, state, i, inst));
    const short = c.tapCreatures.minPower !== undefined ? avail.reduce((n, i) => n + crewPower(db, state, i), 0) < c.tapCreatures.minPower : avail.length < c.tapCreatures.n;
    if (short) return `Il faut engager ${c.tapCreatures.label}.`;
  }
  if (revoked(db, state, inst, !!ab.isMana)) return `Les capacités de ${inst.name} ne peuvent pas être activées (Phyrexian Revoker ou Pithing Needle).`;
  if (c.exileFromGraveyard && state.players[player].graveyard.filter((i) => i !== inst.iid && (!c.exileFromGraveyardFilter || c.exileFromGraveyardFilter(db, state, state.cards[i]))).length < c.exileFromGraveyard) return `Il faut ${c.exileFromGraveyard} cartes dans ton cimetière.`;
  if (ab.restriction) return ab.restriction(db, state, inst);
  return null;
}

/** Force comptée pour piloter ou seller (les jetons Pilote comptent pour 2 de plus). */
function crewPower(db: CardDb, state: GameState, inst: CardInstance): number {
  return power(db, state, inst) + (/as though its power were 2 greater/.test(cardData(db, inst).oracleText) ? 2 : 0);
}

/** Retire un marqueur d'un permanent : la sorte est demandée si le permanent en porte plusieurs. */
function removeOneCounter(state: GameState, player: number, iid: string, only?: string) {
  const inst = state.cards[iid];
  const kinds = Object.keys(inst.counters).filter((k) => inst.counters[k] > 0 && (!only || k === only));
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
export const hasAnyCounter = (inst: CardInstance, kind?: string) => (kind ? (inst.counters[kind] ?? 0) > 0 : Object.values(inst.counters).some((n) => n > 0));
const counterTotal = (inst: CardInstance) => Object.values(inst.counters).reduce((k, v) => k + Math.max(0, v), 0);

/** Retire n marqueurs, un à un à tour de rôle sur les permanents choisis (de la sorte la plus nombreuse). */
function removeSpread(state: GameState, player: number, iids: string[], n: number) {
  for (let left = n, i = 0; left > 0 && i < n * (iids.length + 1); i++) {
    const inst = state.cards[iids[i % iids.length]];
    const kind = Object.entries(inst.counters).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!kind) continue;
    addCounters(state, inst.iid, kind, -1, true);
    log(state, `${playerName(state, player)} retire un marqueur ${kind} de ${inst.name}.`);
    left--;
  }
}

defineChoice("activateAnyTargets", (db, state, _player, answer, data) => {
  const action = data.activate as Extract<Action, { type: "activate" }>;
  activateAbility(db, state, { ...action, targets: (answer.iids ?? []).map((iid) => ({ kind: "card" as const, iid })), targetsChosen: true });
});

export function activateAbility(db: CardDb, state: GameState, action: Extract<Action, { type: "activate" }>) {
  const inst = getCard(state, action.iid);
  const player = action.player;
  const entry = abilityList(db, state, inst)[action.ability];
  const why = cannotActivate(db, state, player, inst, action.ability);
  if (why || !entry) throw new RuleError(why ?? "Capacité inconnue.");
  const ab = entry.ab;
  let targets = action.targets ?? [];
  // Nombre variable de cibles (« jusqu'à deux cibles ») : choisies avant de payer (601.2c), puis l'activation reprend avec `targetsChosen`.
  if (ab.anyTargets) {
    const any = ab.anyTargets;
    const spec = any.specFor?.({ x: action.x ?? 0, data: {} } as StackItem) ?? any.spec;
    const options = possibleTargets(state, db, spec, player, inst.iid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
    if (!action.targetsChosen && options.length) {
      state.pending = { kind: "choosePermanents", player, prompt: any.prompt, options, min: anyMin(any, state, player, options.length, inst.iid, action.x), max: anyMax(any, state, player, options.length, inst.iid, action.x), key: "activateAnyTargets", data: { activate: { ...action, targets: undefined }, precast: true } };
      return;
    }
    if (!options.length) targets = [];
    else {
      const iids = targets.flatMap((t) => (t.kind === "card" ? [t.iid] : []));
      if (iids.length !== targets.length || new Set(iids).size !== iids.length || iids.length < anyMin(any, state, player, options.length, inst.iid, action.x) || iids.length > anyMax(any, state, player, options.length, inst.iid, action.x)) throw new RuleError(any.prompt);
      if (iids.some((i) => !isValidTarget(state, db, spec, { kind: "card", iid: i }, player, inst.iid))) throw new RuleError(`Cible invalide : ${spec.label}`);
      const problem = any.check?.(db, state, iids, player, inst.iid);
      if (problem) throw new RuleError(problem);
    }
  } else if (ab.targets?.length) {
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
    const ok = (c.sacrifice.any ? choices.length >= c.sacrifice.n : choices.length === c.sacrifice.n) && new Set(choices).size === choices.length && choices.every((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && (c.sacrifice!.toHand || canBeSacrificed(state.cards[i])) && c.sacrifice!.filter(db, state, state.cards[i], inst));
    if (!ok) throw new RuleError(`Choisis ${c.sacrifice.label} à sacrifier.`);
  }
  if (c.removeCounterFrom?.n) {
    const { n, filter } = c.removeCounterFrom;
    const ok = new Set(choices).size === choices.length && choices.every((i) => i !== inst.iid && state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && (filter?.(db, state, state.cards[i]) ?? true)) && choices.reduce((k, i) => k + counterTotal(state.cards[i]), 0) >= n;
    if (!ok) throw new RuleError(`${c.removeCounterFrom.label}.`);
  } else if (c.removeCounterFrom) {
    const t = state.cards[choices[0] ?? ""];
    if (choices.length !== 1 || !t || t.zone !== "battlefield" || t.controller !== player || !hasAnyCounter(t, c.removeCounterFrom.kind) || !(c.removeCounterFrom.filter?.(db, state, t) ?? true)) throw new RuleError(`${c.removeCounterFrom.label}.`);
  }
  if (c.discard) {
    const ok = choices.length === c.discard && choices.every((i) => state.players[player].hand.includes(i) && i !== inst.iid && (!c.discardFilter || c.discardFilter(db, state, state.cards[i])));
    if (!ok) throw new RuleError(`Choisis ${c.discard} carte(s) à défausser.`);
  }
  if (c.tapCreatures) {
    const minPower = c.tapCreatures.minPower;
    const ok =
      (minPower !== undefined
        ? choices.length > 0 && choices.reduce((n, i) => n + (state.cards[i] ? crewPower(db, state, state.cards[i]) : 0), 0) >= minPower
        : c.tapCreatures.any ? choices.length >= c.tapCreatures.n : choices.length === c.tapCreatures.n) &&
      new Set(choices).size === choices.length &&
      choices.every((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && !state.cards[i].tapped && !(c.tap && i === inst.iid) && c.tapCreatures!.filter(db, state, state.cards[i], inst));
    if (!ok) throw new RuleError(`Choisis ${c.tapCreatures.label} à engager.`);
  }
  const costMv = choices.map((i) => (state.cards[i] ? cardData(db, state.cards[i]).cmc : 0));
  // Force des permanents sacrifiés, relevée avant le sacrifice (Altar of Dementia).
  const costPower = choices.map((i) => (state.cards[i] && state.cards[i].zone === "battlefield" && isCreature(cardData(db, state.cards[i])) ? power(db, state, state.cards[i]) : 0));
  const costTypes = choices.map((i) => (state.cards[i] ? (cardData(db, state.cards[i]).keywords.includes("Changeling") ? ["*"] : subtypes(cardData(db, state.cards[i]))) : []));
  const costProblem = ab.checkCost?.(db, state, inst, targets, costMv, choices);
  if (costProblem) throw new RuleError(costProblem);
  const poolBefore = { ...state.players[player].manaPool };
  // Kopala, Warden of Waves : les capacités adverses qui ciblent un Ondin coûtent {2} de plus.
  const wardens = kopalaTax(db, state, player, targets);
  if (c.mana) payMana(db, state, player, anyColorCost(db, state, inst, c.mana), parseCost(c.mana).x * (action.x ?? 0) + wardens, inst.name, { abilitySource: inst, abilityX: parseCost(c.mana).x > 0 });
  else if (wardens) payMana(db, state, player, "{0}", wardens, inst.name, { abilitySource: inst });
  if (ab.exhaust) inst.exhausted = true;
  const spentColors = (Object.keys(poolBefore) as ManaColor[]).filter((k) => poolBefore[k] > state.players[player].manaPool[k]);
  if (c.tap) {
    inst.tapped = true;
    state.events.push({ kind: "tapped", iid: inst.iid, player });
  }
  if (c.life) payLife(state, player, c.life);
  if (c.energy) state.players[player].energy = (state.players[player].energy ?? 0) - c.energy;
  if (c.loyalty !== undefined) {
    // Carth the Lion : les capacités de loyauté coûtent un [+1] supplémentaire.
    const extra = carthExtra(db, state, player);
    inst.counters.loyalty = (inst.counters.loyalty ?? 0) + (extra ? loyaltyGain(state, player, extra) : 0) + (c.loyalty > 0 ? loyaltyGain(state, player, c.loyalty) : c.loyalty);
    inst.activations[`loyalty${action.ability}`] = (inst.activations[`loyalty${action.ability}`] ?? 0) + 1;
    state.players[player].loyaltyTurn = state.turn;
  }
  if (c.removeCounters) addCounters(state, inst.iid, c.removeCounters.kind, -c.removeCounters.n, true);
  if (c.putCounter) addCounters(state, inst.iid, c.putCounter.kind, c.putCounter.n);
  if (c.tapCreatures) {
    for (const i of choices) {
      state.cards[i].tapped = true;
      state.events.push({ kind: "tapped", iid: i, player });
    }
  }
  // Ninjutsu : on retient qui l'attaquant renvoyé attaquait, avant qu'il quitte le combat.
  const ninjaSpot = c.sacrifice?.toHand ? state.combat?.attacks.find((a) => a.attacker === choices[0]) : undefined;
  if (c.sacrifice?.toHand) for (const i of choices) {
    log(state, `${playerName(state, player)} renvoie ${state.cards[i].name} dans sa main.`);
    moveCard(state, i, "hand");
  }
  else if (c.sacrifice) for (const i of choices) moveSacrificed(state, i);
  if (c.removeCounterFrom?.n) removeSpread(state, player, choices, c.removeCounterFrom.n);
  else if (c.removeCounterFrom) removeOneCounter(state, player, choices[0], c.removeCounterFrom.kind);
  if (c.discard) for (const i of choices) moveCard(state, i, "graveyard");
  if (c.discardHand) {
    const hand = [...state.players[player].hand];
    for (const i of hand) moveCard(state, i, "graveyard");
    if (hand.length) log(state, `${playerName(state, player)} se défausse de sa main (${hand.length} carte(s)).`);
  }
  if (c.exileFromGraveyard) {
    const gone = state.players[player].graveyard.filter((i) => i !== inst.iid && (!c.exileFromGraveyardFilter || c.exileFromGraveyardFilter(db, state, state.cards[i]))).slice(0, c.exileFromGraveyard);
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
    data: { ...(ab.anyTargets ? { anyCount: targets.length } : {}), ...(action.color ? { color: action.color } : {}), ...(choices.length ? { costChoices: choices, costMv, costPower, costTypes } : {}), spentColors, ...(ninjaSpot ? { ninja: { defender: ninjaSpot.defender, planeswalker: ninjaSpot.planeswalker } } : {}) },
  };
  // Badgermole Cub : une créature engagée pour du mana donne {G} de plus.
  if (ab.isMana && c.tap && isCreature(cardData(db, inst))) badgermole(db, state, player);
  if (c.sacrificeSelf) {
    // Marqueurs gardés pour la résolution (Crowded Crypt).
    // selfPower : Mausoleum Wanderer (sa force au moment du sacrifice).
    item.data = { ...item.data, selfCounters: { ...inst.counters }, selfPower: power(db, state, inst) };
    moveSacrificed(state, inst.iid);
  }
  if (c.exileSelf) moveCard(state, inst.iid, "exile");
  if (c.bottomSelf) moveCard(state, inst.iid, "library", "bottom");
  if (c.returnSelf) moveCard(state, inst.iid, "hand");
  if (c.discardSelf) moveCard(state, inst.iid, "graveyard");

  if (ab.isMana || ab.immediate) {
    if (ab.immediate) log(state, `${playerName(state, player)} : ${ab.label}.`);
    const poolMid = { ...state.players[player].manaPool };
    ab.resolve(ctxFor(db, state, item));
    if (ab.isMana && c.tap) reflectMana(db, state, player, poolMid);
    // Forsaken Monument.
    if (ab.isMana && c.tap && state.players[player].manaPool.C > poolMid.C) state.players[player].manaPool.C += monumentBonus(db, state, player);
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
  emit(state, { kind: "activated", iid: inst.iid, player, item: item.id, ...(c.loyalty !== undefined ? { loyalty: true } : {}) });
}

/** Nombre de capacités de loyauté déjà activées ce tour par ce planeswalker. */
export function loyaltyUsed(inst: CardInstance): number {
  return Object.entries(inst.activations).reduce((n, [k, v]) => (k.startsWith("loyalty") ? n + v : n), 0);
}

/** Capacités de loyauté permises par tour : une, deux avec Oath of Teferi, plus celles données par Comet. */
export function loyaltyAllowed(state: GameState, inst: CardInstance): number {
  const oath = battlefieldOf(state, inst.controller).some((o) => o.name === "Oath of Teferi" && !o.suppressed);
  return 1 + (oath ? 1 : 0) + (inst.activations.bonusLoyalty ?? 0);
}

/** Carth the Lion : chaque capacité de loyauté de son contrôleur coûte un [+1] de plus. */
export function carthExtra(_db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((o) => o.name === "Carth the Lion" && !o.suppressed).length;
}

/** Copies qui gardent une capacité de la carte d'origine : Thespian's Stage (« avec cette capacité »). */
function copyLineAbilities(db: CardDb, inst: CardInstance): { ab: ActivatedAbility; key: string }[] {
  if (inst.zone !== "battlefield" || !inst.copied) return [];
  const out: { ab: ActivatedAbility; key: string }[] = [];
  const text = inst.copied.oracleText;
  if (text.includes("{2}, {T}: This land becomes a copy of target land, except it has this ability.")) out.push({ ab: scriptFor(db, lookupCard(db, "Thespian's Stage")!).activated[0], key: "Thespian's Stage#a0" });
  return out;
}
