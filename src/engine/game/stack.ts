// Moteur : lancement des sorts, copies, pile et résolution.
import { type CardDb, lookupCard } from "../../shared/cards.ts";
import { entryLoyalty } from "../ops.ts";
import { scriptFor, choiceHandler, defineChoice, type EffectCtx, type TriggeredAbility } from "../cardScripts.ts";
import { ask } from "../effects.ts";
import { isPhyrexianCard, power, toughness, cardData, hasCreatureType, abilitiesLost, isCreature, grantsFor, subtypes, cardHasType, isInstant, isSorcery, isLand, isSliverCard, battlefieldOf, isPermanentCard, isPlaneswalker } from "../characteristics.ts";
import { emit, abilityByKey, targetedEvent, withMode } from "../events.ts";
import { parseCost, poolTotal } from "../mana.ts";
import { canBeSacrificed, moveSacrificed, lifeLocked, payLife, addCounters, log, moveCard, describeTarget, playerName, createToken } from "../ops.ts";
import { isValidTarget, possibleTargets } from "../targets.ts";
import type { TargetSpec } from "../targets.ts";
import type { GameState, Target, ManaColor, RestrictedMana, CardInstance, StackItem, Pending } from "../types.ts";
import { RuleError } from "./setup.ts";
import { getCard } from "./actions.ts";
import { askYesNo, isSorcerySpeed, applyEtbRules } from "./lands.ts";
import { splitSecond, canCastNow, findAlt, additionalCost, commanderTax, payMana, spellManaCost, genericAdjustment, coloredReduction, barracudaLocked, trinisphere, autoPay, useMuldrotha, paragonFor, useParagon, brisealaLocks } from "./costs.ts";
import { kopalaTax } from "../ward.ts";
import { planManaPayment } from "./queries.ts";

export function castSpell(db: CardDb, state: GameState, player: number, iid: string, x: number, targets: Target[], mode?: string, costChoices: string[] = [], phyLife = 0) {
  // Aventure : la carte a les caractéristiques de l'aventure dès son lancement (coût, réductions, type du sort lancé).
  const inst = getCard(state, iid);
  const adventure = !!mode && canCastNow(db, state, player, inst, mode) && !!findAlt(db, cardData(db, inst), mode)?.adventure;
  if (adventure) inst.adventureCasting = true;
  try {
    castSpellOf(db, state, player, iid, x, targets, mode, costChoices, phyLife);
  } finally {
    delete inst.adventureCasting;
  }
}

function castSpellOf(db: CardDb, state: GameState, player: number, iid: string, x: number, targets: Target[], mode?: string, costChoices: string[] = [], phyLife = 0) {
  const inst = getCard(state, iid);
  const p = state.players[player];
  if (!canCastNow(db, state, player, inst, mode)) throw new RuleError(`Tu ne peux pas lancer ${inst.name} maintenant.`);
  const card = cardData(db, inst);
  const spell = scriptFor(db, card).spell;
  const alt = findAlt(db, card, mode);
  if (mode && !alt) throw new RuleError("Mode de lancement inconnu.");
  // Cibles variables (Fire Covenant) : choisies avant de payer, puis le lancement reprend avec `castPlan`.
  const plan = state.castPlan?.iid === iid ? state.castPlan : undefined;
  const multi = alt ?? spell;
  if (multi?.anyTargets) {
    if (plan) targets = plan.targets;
    else if (multi.askTargets?.(db, state, player, inst, x, { mode, costChoices, phyLife })) return;
  }
  const specs = multi?.anyTargets ? targets.map(() => multi.anyTargets!) : alt ? alt.targets : (spell?.targets ?? []);
  if (targets.length !== specs.length) throw new RuleError(specs.map((t) => t.label).join(" ; "));
  // Open the Way : X ne peut pas dépasser une limite.
  if (spell?.maxX && x > spell.maxX(state)) throw new RuleError(`X ne peut pas dépasser ${spell.maxX(state)}.`);
  const xProblem = (mode ? alt?.checkTargets : spell?.checkTargets)?.(db, state, targets, x) ?? null;
  if (xProblem) throw new RuleError(xProblem);
  // Delve : le joueur choisit les cartes de son cimetière à exiler (une seule fois, avant de payer).
  const delveCards = spell?.delve && !mode ? costChoices.filter((c) => p.graveyard.includes(c) && c !== iid) : [];
  if (spell?.delve && !mode && state.delveAsked !== iid && p.graveyard.filter((c) => c !== iid).length) {
    ask(state, { kind: "choosePermanents", player, prompt: `${inst.name} : choisis les cartes de ton cimetière à exiler (chacune paie {1}).`, options: p.graveyard.filter((c) => c !== iid), min: 0, max: p.graveyard.length, key: "delve", data: { iid, x, targets, plan } });
    return;
  }
  // Évasion (exiler N cartes de son cimetière) et exil facultatif de cartes de la main : choisis avant de payer.
  const exileHand = !mode ? spell?.exileHand : undefined;
  const sacAny = !mode ? spell?.sacrificeAny : undefined;
  const sacPool = sacAny ? Object.values(state.cards).filter((c) => c.zone === "battlefield" && c.controller === player && c.iid !== iid && (sacAny.tap ? !c.tapped : canBeSacrificed(c)) && sacAny.filter(db, state, c)).map((c) => c.iid) : [];
  const sacrificed = costChoices.filter((c) => sacPool.includes(c));
  if (sacPool.length && state.delveAsked !== iid) {
    ask(state, { kind: "choosePermanents", player, prompt: `${inst.name} : choisis ${sacAny!.label} à ${sacAny!.tap ? "engager" : "sacrifier"} (autant que tu veux, aucune possible).`, options: sacPool, min: 0, max: sacPool.length, key: "delve", data: { iid, x, targets, mode, plan } });
    return;
  }
  const pool = alt?.escape ? p.graveyard.filter((c) => c !== iid) : exileHand ? p.hand.filter((c) => c !== iid && exileHand.filter(db, state, state.cards[c])) : [];
  const exiledToCast = alt?.escape || exileHand ? costChoices.filter((c) => pool.includes(c)) : [];
  if ((alt?.escape || (exileHand && pool.length)) && state.delveAsked !== iid) {
    ask(state, { kind: "choosePermanents", player, prompt: `${inst.name} : choisis les ${alt?.escape ? "cartes de ton cimetière à exiler (évasion)" : exileHand!.label}.`, options: pool, min: alt?.escape ?? 0, max: alt?.escape ?? pool.length, key: "delve", data: { iid, x, targets, mode, plan } });
    return;
  }
  // Retirer des marqueurs +1/+1 de ses créatures : chaque marqueur réduit le coût (Hierophant Bio-Titan).
  const counterCost = !mode ? spell?.counterCost : undefined;
  const counterPicks = counterCost && state.counterCostAsked?.iid === iid ? state.counterCostAsked.picks : {};
  if (counterCost && state.counterCostAsked?.iid !== iid) {
    const withCounters = Object.values(state.cards).filter((c) => c.zone === "battlefield" && c.controller === player && isCreature(cardData(db, c)) && (c.counters["+1/+1"] ?? 0) > 0).map((c) => c.iid);
    if (withCounters.length) {
      ask(state, { kind: "choosePermanents", player, prompt: `${inst.name} : retire des marqueurs +1/+1 de tes créatures (chacun réduit le coût de {${counterCost.each}}). Choisis les créatures.`, options: withCounters, min: 0, max: withCounters.length, key: "counterCostPick", data: { iid, x, targets, mode, plan } });
      return;
    }
  }
  const counterTotal = Object.values(counterPicks).reduce((a, b) => a + b, 0);
  if (alt?.escape && exiledToCast.length !== alt.escape) throw new RuleError(`Il faut exiler ${alt.escape} autres cartes de ton cimetière.`);
  specs.forEach((spec, i) => {
    if (!isValidTarget(state, db, spec, targets[i], player, iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
  });
  if (/\{X\}/.test(spellManaCost(db, inst, mode)) && brisealaLocks(state, player) && cardData(db, inst).cmc + x * (spellManaCost(db, inst, mode).match(/\{X\}/g)?.length ?? 0) <= 3) throw new RuleError("Brisela : tu ne peux pas lancer de sorts de valeur de mana 3 ou moins.");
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
    // Blight X : X ne peut pas dépasser la plus grande endurance parmi tes créatures.
    if (spell?.blightX && !mode) {
      const top = Math.max(0, ...battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c))).map((c) => toughness(db, state, c)));
      if (x < 1 || x > top) throw new RuleError(`Blight X : X doit être entre 1 et ${top} (la plus grande endurance de tes créatures).`);
    }
  }
  // Terror of the Peaks : les sorts adverses qui le ciblent coûtent 3 PV de plus.
  const lifeTax = targets.filter((t) => t.kind === "card" && state.cards[t.iid]?.name === "Terror of the Peaks" && state.cards[t.iid].controller !== player && !abilitiesLost(db, state, state.cards[t.iid])).length * 3;
  if (lifeTax && (p.life < lifeTax || lifeLocked(state, p.id))) throw new RuleError(`Il faut payer ${lifeTax} PV pour cibler Terror of the Peaks.`);
  // « Payer X points de vie » en coût supplémentaire (Toxic Deluge).
  const lifeX = (!mode && spell?.lifeX ? Math.max(0, x) : 0) + (alt?.life ?? 0) + (!mode && inst.zone === "exile" && inst.playable?.byLife ? card.cmc : 0);
  if (lifeX && (p.life < lifeX || lifeLocked(state, p.id))) throw new RuleError(`Tu ne peux pas payer ${lifeX} PV.`);

  const tax = commanderTax(state, inst);
  const fromTop = inst.zone === "library";
  const treasureBefore = p.treasureMana ?? 0;
  const barracksBefore = p.barracksMana ?? 0;
  const tecutlanBefore = p.tecutlanMana ?? 0;
  const palaceBefore = p.palaceMana ?? 0;
  const creatureBefore = p.creatureMana ?? 0;
  const growBefore = p.growMana ?? 0;
  const poolBefore = { ...p.manaPool };
  const restrictedBefore = p.restricted.map((r) => ({ ...r }));
  // Delve : chaque carte exilée paie {1} du coût générique.
  // Kopala, Warden of Waves : les sorts adverses qui ciblent un Ondin coûtent {2} de plus.
  const baseAdjust = genericAdjustment(db, state, player, inst, x, mode) + kopalaTax(db, state, player, targets);
  const delveUsed = Math.min(delveCards.length, Math.max(0, parseCost(spellManaCost(db, inst, mode)).generic + baseAdjust));
  const lifePaid = payMana(db, state, player, spellManaCost(db, inst, mode), baseAdjust - delveUsed - (exileHand ? exiledToCast.length * exileHand.each : 0) - (counterCost ? counterTotal * counterCost.each : 0), inst.name, {
    spell: inst,
    colored: coloredReduction(db, state, player, inst),
    phyLife,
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
  p.barracksMana = Math.min(barracksBefore, poolTotal(p.manaPool));
  const usedBarracks = barracksBefore > (p.barracksMana ?? 0);
  p.tecutlanMana = Math.min(tecutlanBefore, poolTotal(p.manaPool));
  const usedTecutlan = tecutlanBefore > (p.tecutlanMana ?? 0);
  // Opal Palace : du mana de ce terrain dépensé pour lancer son commandant → des marqueurs +1/+1 à l'arrivée (applyEtbRules).
  p.palaceMana = Math.min(palaceBefore, poolTotal(p.manaPool));
  if (palaceBefore > (p.palaceMana ?? 0) && inst.isCommander) inst.palaceSpent = true;
  else delete inst.palaceSpent;
  // Mana de créatures dépensé (Inga and Esika) : ce qui manque dans la réserve (mana restreint compris).
  if (creatureBefore) p.creatureMana = Math.min(creatureBefore, poolTotal(p.manaPool) + p.restricted.reduce((n, r) => n + r.n, 0));
  const creatureSpent = creatureBefore - (p.creatureMana ?? 0);
  // Biophagus : chaque mana de Biophagus dépensé pour une créature donne un marqueur +1/+1 de plus à son arrivée.
  if (growBefore) p.growMana = Math.min(growBefore, poolTotal(p.manaPool) + p.restricted.reduce((n, r) => n + r.n, 0));
  const growSpent = isCreature(card) ? growBefore - (p.growMana ?? 0) : 0;
  if (lifeTax) {
    payLife(state, p.id, lifeTax);
    log(state, `${p.name} paie ${lifeTax} PV (Terror of the Peaks).`);
  }
  if (lifeX) {
    payLife(state, p.id, lifeX);
    log(state, `${p.name} paie ${lifeX} PV (${alt?.life ? "coût alternatif" : "coût supplémentaire"} de ${inst.name}).`);
  }
  // Force des permanents sacrifiés, relevée avant le sacrifice (Tend the Pests).
  const costPower = costChoices.map((c) => (state.cards[c]?.zone === "battlefield" && isCreature(cardData(db, state.cards[c])) ? power(db, state, state.cards[c]) : 0));
  for (const [cid, n] of Object.entries(counterPicks)) {
    const c = state.cards[cid];
    if (!c || c.zone !== "battlefield" || n <= 0) continue;
    c.counters["+1/+1"] = Math.max(0, (c.counters["+1/+1"] ?? 0) - n);
    log(state, `${p.name} retire ${n} marqueur(s) +1/+1 de ${c.name} (coût de ${inst.name}).`);
  }
  if (delveUsed) {
    const gone = delveCards.slice(0, delveUsed);
    for (const c of gone) moveCard(state, c, "exile");
    log(state, `${p.name} exile ${gone.map((c) => state.cards[c]?.name).join(", ")} de son cimetière (delve).`);
  }
  if (exiledToCast.length) {
    log(state, `${p.name} exile ${exiledToCast.map((c) => state.cards[c]?.name).join(", ")} (coût de ${inst.name}).`);
    for (const c of exiledToCast) moveCard(state, c, "exile");
  }
  if (sacrificed.length && sacAny?.tap) {
    log(state, `${p.name} engage ${sacrificed.map((c) => state.cards[c]?.name).join(", ")} (coût de ${inst.name}).`);
    for (const c of sacrificed) state.cards[c].tapped = true;
  } else if (sacrificed.length) {
    log(state, `${p.name} sacrifie ${sacrificed.map((c) => state.cards[c]?.name).join(", ")} (coût de ${inst.name}).`);
    for (const c of sacrificed) moveSacrificed(state, c);
  }
  if (extra) {
    for (const id of costChoices) {
      const c = state.cards[id];
      if (extra.tap) {
        c.tapped = true;
        log(state, `${p.name} engage ${c.name} (coût).`);
        continue;
      }
      if (spell?.blightX && !mode) {
        log(state, `${p.name} met ${x} marqueur(s) -1/-1 sur ${c.name} (blight ${x}, coût supplémentaire).`);
        addCounters(state, c.iid, "-1/-1", x, true);
        continue;
      }
      if (extra.toHand) {
        log(state, `${p.name} renvoie ${c.name} dans sa main (coût).`);
        moveCard(state, c.iid, "hand");
        continue;
      }
      log(state, `${p.name} ${extra.zone === "battlefield" && !extra.exile ? "sacrifie" : extra.discard ? "défausse" : "exile"} ${c.name} (coût supplémentaire).`);
      moveCard(state, c.iid, (extra.zone === "battlefield" && !extra.exile) || extra.discard ? "graveyard" : "exile");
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
  // Lancé pendant la résolution d'une capacité (Conduit of Worlds) : la capacité reprend (« si tu le fais… »).
  const during = state.resolutionCast?.iid === iid ? state.resolutionCast : undefined;
  if (during) {
    delete state.resolutionCast;
    if (during.key) choiceHandler(during.key)?.(db, state, player, { yes: true }, during.data ?? {});
  }
  if (haste) item.data = { ...item.data, haste: true };
  if (plan) item.data = { ...item.data, ...plan.data };
  if (lifePaid) item.data = { ...item.data, phyLife: lifePaid };
  if (growSpent > 0) item.data = { ...item.data, grow: growSpent };
  if (costChoices.length && extra) item.data = { ...item.data, costChoices, costMv: costChoices.map((c) => (state.cards[c] ? cardData(db, state.cards[c]).cmc : 0)), costPower };
  if (sacrificed.length) item.data = { ...item.data, sacrificed: sacrificed.length };
  if (usedTreasure) item.data = { ...item.data, treasureSpent: treasureBefore - (p.treasureMana ?? 0) };
  if (usedTreasure) for (const e of state.events) if (e.kind === "cast" && e.iid === iid) e.treasure = true;
  if (p.improviseTurn === state.turn) delete p.improviseTurn;
  if (creatureSpent > 0) for (const e of state.events) if (e.kind === "cast" && e.iid === iid) e.creatureMana = creatureSpent;
  if (usedBarracks) for (const e of state.events) if (e.kind === "cast" && e.iid === iid) e.barracks = true;
  if (usedTecutlan) for (const e of state.events) if (e.kind === "cast" && e.iid === iid) e.discover = true;
  offerReplicate(db, state, player, inst);
  offerSplice(db, state, player, inst, item);
}

defineChoice("delve", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!["hand", "command", "graveyard"].includes(state.cards[iid]?.zone ?? "")) return;
  state.delveAsked = iid;
  if (data.plan) state.castPlan = data.plan as GameState["castPlan"];
  try {
    castSpell(db, state, player, iid, data.x as number, data.targets as Target[], data.mode as string | undefined, answer.iids ?? []);
  } finally {
    delete state.delveAsked;
    if (data.plan) delete state.castPlan;
  }
});

/** Retirer des marqueurs : choix des créatures, puis du nombre de marqueurs de chacune. */
function askCounterCost(state: GameState, player: number, data: Record<string, unknown>, queue: string[], picks: Record<string, number>) {
  const iid = data.iid as string;
  if (!queue.length) {
    state.counterCostAsked = { iid, picks };
    return;
  }
  const c = state.cards[queue[0]];
  const max = c?.counters["+1/+1"] ?? 0;
  ask(state, { kind: "chooseMode", player, prompt: `Combien de marqueurs +1/+1 retirer de ${c?.name} ?`, modes: Array.from({ length: max + 1 }, (_, i) => String(i)), key: "counterCostNum", data: { ...data, queue, picks } });
}
function recastWithCounterCost(db: CardDb, state: GameState, player: number, data: Record<string, unknown>) {
  const iid = data.iid as string;
  if (!["hand", "command", "graveyard"].includes(state.cards[iid]?.zone ?? "")) return;
  if (data.plan) state.castPlan = data.plan as GameState["castPlan"];
  try {
    castSpell(db, state, player, iid, data.x as number, data.targets as Target[], data.mode as string | undefined, []);
  } finally {
    delete state.counterCostAsked;
    if (data.plan) delete state.castPlan;
  }
}
defineChoice("counterCostPick", (db, state, player, answer, data) => {
  const queue = answer.iids ?? [];
  if (!queue.length) {
    state.counterCostAsked = { iid: data.iid as string, picks: {} };
    return recastWithCounterCost(db, state, player, data);
  }
  askCounterCost(state, player, data, queue, {});
});
defineChoice("counterCostNum", (db, state, player, answer, data) => {
  const queue = [...(data.queue as string[])];
  const picks = { ...(data.picks as Record<string, number>) };
  picks[queue.shift()!] = answer.mode ?? 0;
  if (queue.length) return askCounterCost(state, player, data, queue, picks);
  state.counterCostAsked = { iid: data.iid as string, picks };
  recastWithCounterCost(db, state, player, data);
});

/** Met un sort sur la pile (depuis la main, la zone de commandement, la bibliothèque ou l'exil). */
export function putOnStack(db: CardDb, state: GameState, player: number, inst: CardInstance, x: number, targets: Target[], mode: string | undefined, note: string) {
  const p = state.players[player];
  const o = state.players[inst.owner];
  const from = inst.zone === "command" ? o.command : inst.zone === "library" ? o.library : inst.zone === "exile" ? o.exile : inst.zone === "graveyard" ? o.graveyard : o.hand;
  const tomb = !!inst.playable?.tomb;
  const finality = !!inst.playable?.finality;
  if (tomb) for (const g of state.players[inst.owner].graveyard) if (state.cards[g]?.playable?.tomb) delete state.cards[g].playable;
  delete inst.playable;
  // Necromancy : lancé à un moment où l'on n'aurait pas pu lancer un rituel ?
  if (/If you cast it any time a sorcery couldn't have been cast/.test(cardData(db, inst).oracleText)) inst.offTiming = !isSorcerySpeed(state, player);
  const fromHand = inst.zone === "hand";
  // Approach of the Second Sun : sorts lancés pendant la partie, par nom.
  (p.castNames ??= {})[inst.name] = (p.castNames[inst.name] ?? 0) + 1;
  const i = from.indexOf(inst.iid);
  if (i >= 0) from.splice(i, 1);
  if (inst.zone === "graveyard") useMuldrotha(db, state, player, inst);
  inst.castFrom = inst.zone;
  if (inst.zone === "exile") p.exileCast = { turn: state.turn, n: (p.exileCast?.turn === state.turn ? p.exileCast.n : 0) + 1 };
  if (inst.zone === "graveyard" && !mode && paragonFor(db, state, player, inst)) {
    useParagon(db, state, player, inst);
    inst.paragonCast = true;
  }
  inst.zone = "stack";
  inst.castMode = mode;
  // Face arrière d'une carte double jouée comme sort (Harnfel, Horn of Bounty) : la carte est cette face dès la pile.
  if (mode === "back") inst.backFace = true;
  p.spellsCast++;
  const spellCard = cardData(db, inst);
  p.castMv = { turn: state.turn, total: (p.castMv?.turn === state.turn ? p.castMv.total : 0) + spellCard.cmc };
  if (!isPhyrexianCard(spellCard)) p.nonPhyrexianCast = state.turn;
  if (isInstant(spellCard) || isSorcery(spellCard)) p.instantSorceryCast = p.instantSorceryCast?.turn === state.turn ? { turn: state.turn, n: p.instantSorceryCast.n + 1 } : { turn: state.turn, n: 1 };
  if (/\{X\}/.test(spellCard.manaCost.split(" // ")[0])) p.xSpellCast = { turn: state.turn, n: (p.xSpellCast?.turn === state.turn ? p.xSpellCast.n : 0) + 1 };
  if (isCreature(spellCard)) p.creatureCast = { turn: state.turn, n: (p.creatureCast?.turn === state.turn ? p.creatureCast.n : 0) + 1 };
  if (!isCreature(spellCard)) p.noncreatureCast = { turn: state.turn, n: (p.noncreatureCast?.turn === state.turn ? p.noncreatureCast.n : 0) + 1 };
  if (isCreature(spellCard) && hasCreatureType(db, state, inst, "Human")) p.humanCast = { turn: state.turn, n: (p.humanCast?.turn === state.turn ? p.humanCast.n : 0) + 1 };
  delete p.affinityTurn;
  // World War Hulk : le prochain sort de créature rouge ou verte de ce tour (lancé sans payer ou non) épuise l'effet.
  if (p.hulkFree && (p.hulkFree.turn !== state.turn || (isCreature(spellCard) && (spellCard.colors.includes("R" as never) || spellCard.colors.includes("G" as never))))) delete p.hulkFree;
  // Quicken et Progenitor's Icon : le flash accordé ne sert qu'au prochain sort concerné.
  if (isSorcery(spellCard)) delete p.quickenTurn;
  if (p.flashType?.turn === state.turn && p.flashType.types.some((t) => hasCreatureType(db, state, inst, t))) delete p.flashType;
  const item: StackItem = {
    id: `s${state.nextId++}`,
    iid: inst.iid,
    name: inst.name,
    controller: player,
    targets,
    x,
    label: inst.name + (mode ? ` (${findAlt(db, cardData(db, inst), mode)?.label ?? mode})` : "") + (x ? ` (X=${x})` : "") + (targets.length ? ` → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : ""),
    ...(fromHand || tomb || finality ? { data: { ...(fromHand ? { fromHand: true } : {}), ...(tomb ? { tomb: true } : {}), ...(finality ? { finality: true } : {}) } } : {}),
  };
  if (spellCard.colors.length >= 2) p.multicolorCast = { turn: state.turn, n: (p.multicolorCast?.turn === state.turn ? p.multicolorCast.n : 0) + 1 };
  const shield = p.nextUncounterable;
  if (shield?.turn === state.turn && (shield.any || isInstant(spellCard) || isSorcery(spellCard))) {
    item.data = { ...item.data, uncounterable: true };
    delete p.nextUncounterable;
  }
  // Domri, Anarch of Bolas : les sorts de créature de ce tour-ci ne peuvent pas être contrecarrés.
  if (p.creatureUncounterableTurn === state.turn && isCreature(spellCard)) item.data = { ...item.data, uncounterable: true };
  state.stack.push(item);
  log(state, `${p.name} lance ${item.label}${note}.`);
  emit(state, { kind: "cast", iid: inst.iid, player });
  emitTargeted(state, item);
}

/** Signale les permanents ciblés (Diffusion Sliver…). */
export function emitTargeted(state: GameState, item: StackItem) {
  for (const t of item.targets) {
    const ev = targetedEvent(item, t);
    if (ev) emit(state, ev);
  }
}

/** Lance un sort sans payer son coût de mana (cascade, Descendants' Path). Renvoie false s'il n'a pas de cible. */
export function castWithoutPaying(db: CardDb, state: GameState, player: number, iid: string, mode?: string, modesChosen = false): boolean {
  const inst = state.cards[iid];
  const card = cardData(db, inst);
  if (isLand(card)) return false;
  if (barracudaLocked(db, state, player)) {
    log(state, `${inst.name} n'est pas lancé : Tidal Barracuda empêche ${playerName(state, player)} de lancer des sorts pendant ce tour.`);
    return false;
  }
  // Deafening Silence et fraction de seconde valent aussi pour les sorts lancés sans payer.
  const spent = state.players[player].noncreatureCast;
  if (splitSecond(db, state) || (!isCreature(card) && spent?.turn === state.turn && spent.n >= 1 && state.battlefield.some((i) => state.cards[i]?.name === "Deafening Silence" && !state.cards[i].suppressed))) return false;
  // Le mode de lancement d'un sort précédent (rebond après un mode « modes2 ») ne compte plus : les modes se rechoisissent.
  if (inst.castMode && inst.castMode !== "transformed") delete inst.castMode;
  const spell = scriptFor(db, card).spell;
  const altOf = (key?: string) => (key ? findAlt(db, card, key) : undefined);
  // Sort à modes : le lanceur choisit ses modes (règle 700.2), parmi les combinaisons qui ont des cibles.
  if (spell?.modal && !mode && !modesChosen) {
    const legal = (key?: string) => ((key ? altOf(key)?.targets : spell.targets) ?? []).every((spec) => possibleTargets(state, db, spec, player, iid).length > 0);
    const entries = spell.modal.entries.filter((e) => legal(e.key));
    if (!entries.length) {
      log(state, `${inst.name} n'a aucune cible possible : il n'est pas lancé.`);
      return false;
    }
    if (entries.length > 1) {
      const names = spell.modal.modes;
      const single = entries.every((e) => e.combo.length <= 1);
      const data: Record<string, unknown> = { iid, keys: entries.map((e) => e.key ?? "") };
      if (!single && entries.length > 2) Object.assign(data, { checks: names, masks: entries.map((e) => e.combo.reduce((m, k) => m | (1 << k), 0)) });
      const p: Pending = { kind: "chooseMode", player, prompt: `${inst.name} (sans payer son coût) : choisissez ${single ? "un mode" : "les modes"}`, modes: entries.map((e) => e.combo.map((k) => names[k]).join(" + ")), key: "freeCastModes", data };
      if (state.pending) state.queue.push(p);
      else state.pending = p;
      return true;
    }
    mode = entries[0].key;
  }
  const specs = freeCastSpecs(db, state, iid, mode);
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
    putOnStack(db, state, player, inst, 0, [], mode, mode === "transformed" ? " transformé, sans payer son coût" : " sans payer son coût");
    return true;
  }
  // Le joueur choisit lui-même les cibles (ses propres créatures comprises).
  const p: Pending = { kind: "spellTargets", player, iid, ...(mode ? { mode } : {}) };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
  return true;
}

/** Cibles d'un sort lancé sans payer (pending spellTargets), selon le mode de lancement choisi. */
export function freeCastSpecs(db: CardDb, state: GameState, iid: string, mode?: string): TargetSpec[] {
  const card = cardData(db, state.cards[iid]);
  return findAlt(db, card, mode)?.targets ?? scriptFor(db, card).spell?.targets ?? [];
}

defineChoice("freeCastModes", (db, state, player, answer, data) => {
  const keys = data.keys as string[];
  const key = keys[answer.mode ?? 0];
  if (key === undefined) throw new RuleError("Choisis un mode.");
  if (state.cards[data.iid as string]) castWithoutPaying(db, state, player, data.iid as string, key || undefined, true);
});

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
export function setCopyDb(db: CardDb) {
  opsDbForCopy = db;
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
  // Torrential Gearhulk : « si ce sort devait être mis dans votre cimetière, exilez-le à la place ».
  if (inst.exileInstead && to === "graveyard") to = "exile";
  delete inst.exileInstead;
  inst.zone = "hand";
  state.players[inst.owner].hand.push(inst.iid);
  const seen = state.events.length;
  moveCard(state, inst.iid, to);
  // La carte vient de la pile, pas de la main : ce n'est pas une défausse.
  for (const e of state.events.slice(seen)) if (e.iid === inst.iid && (e.kind === "toGraveyard" || e.kind === "exiled") && e.from === "hand") e.from = "stack";
}

export function ctxFor(db: CardDb, state: GameState, item: StackItem): EffectCtx {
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
  if (item.ability) {
    const ab = abilityByKey(db, state, item.ability, item.source);
    return (ab && "event" in ab ? withMode(ab, item) : ab)?.targets ?? [];
  }
  const inst = item.iid ? state.cards[item.iid] : undefined;
  if (!inst) return [];
  const script = scriptFor(db, cardData(db, inst));
  const alt = inst.castMode ? findAlt(db, cardData(db, inst), inst.castMode) : undefined;
  const multi = inst.castMode ? alt : script.spell;
  if (multi?.anyTargets) return item.targets.map(() => multi.anyTargets!);
  if (inst.castMode) return alt?.targets ?? [];
  return script.spell?.targets ?? [];
}

export function resolveTop(db: CardDb, state: GameState) {
  const item = state.stack.pop()!;
  state.priority = state.activePlayer;

  // Capacité (activée ou déclenchée)
  if (item.ability) {
    const raw = abilityByKey(db, state, item.ability, item.source);
    if (!raw) return;
    const ability = "event" in raw ? withMode(raw, item) : raw;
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
      // Copie qui gagne la célérité et/ou est sacrifiée à la fin du tour (Nalfeshnee, Spider-Verse).
      if (item.data?.copyHaste) state.cards[tok].grants.push("Haste");
      if (item.data?.copySacEnd) state.cards[tok].sacrificeAtEnd = true;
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
  const multi = inst.castMode ? alt : script.spell;
  const specs = multi?.anyTargets ? item.targets.map(() => multi.anyTargets!) : inst.castMode ? (alt?.targets ?? []) : (script.spell?.targets ?? []);
  if (specs.length) {
    const stillValid = item.targets.filter((t, i) => isValidTarget(state, db, specs[i], t, item.controller, inst.iid));
    if (stillValid.length === 0 && inst.castMode !== "bestow") {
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
      leaveStack(state, after, alt.adventure || (alt.fromGraveyard && !alt.escape) ? "exile" : "graveyard");
      if (alt.adventure) {
        after.playable = { player: item.controller, creatureOnly: true };
        const land = isLand(cardData(db, after));
        log(state, `${inst.name} part à l'aventure : ${land ? "le terrain pourra être joué" : "la créature pourra être lancée"} depuis l'exil.`);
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
  const backCast = inst.castMode === "back";
  const mode = inst.castMode;
  const bestowOn = mode === "bestow" && item.targets[0]?.kind === "card" ? state.cards[item.targets[0].iid] : undefined;
  const castFrom = inst.castFrom;
  const paragon = inst.paragonCast;
  leaveStack(state, inst, "battlefield");
  inst.castFrom = castFrom;
  if (paragon) inst.paragon = true;
  if (bestowOn?.zone === "battlefield" && isCreature(cardData(db, bestowOn))) {
    inst.bestowed = true;
    inst.attachedTo = bestowOn.iid;
  }
  if (mode === "impending") {
    inst.impending = true;
    addCounters(state, inst.iid, "time", 5, true);
  }
  if (backCast) inst.backFace = true; // face arrière jouée comme sort (Harnfel) : le permanent reste cette face
  if (mode === "transformed") inst.transformed = true; // Siège vaincu lancé transformé : il arrive sur sa face arrière

  if (offTiming) inst.offTiming = true;
  inst.controller = item.controller;
  inst.sick = true;
  inst.wasCast = true;
  if (item.x) inst.castX = item.x;
  if (item.data?.haste) inst.grants.push("Haste");
  // Intrepid Paleontologist : un Dinosaure lancé depuis l'exil arrive avec un marqueur de finalité.
  if (item.data?.finality) inst.counters.finality = 1;
  // Osteomancer Adept : lancée en fourrageant, la créature arrive avec un marqueur de finalité.
  if (mode?.startsWith("forage")) inst.counters.finality = 1;
  // The Tomb of Aclazotz : un marqueur de finalité, et c'est un Vampire en plus de ses autres types.
  if (item.data?.tomb) {
    inst.counters.finality = 1;
    inst.extraTypes = [...new Set([...(inst.extraTypes ?? []), "Vampire"])];
  }
  if (isPlaneswalker(card)) inst.counters.loyalty = entryLoyalty(state, inst.controller, parseInt(card.loyalty ?? "0", 10) || 0);
  // Compleated (Vraska, Betrayal's Sting) : si l'on a payé des PV pour un symbole phyrexian, elle arrive avec deux marqueurs de moins.
  if (isPlaneswalker(card) && item.data?.phyLife && /Compleated/.test(card.oracleText)) inst.counters.loyalty = Math.max(0, (inst.counters.loyalty ?? 0) - 2);
  if (mode === "compleat") inst.counters.loyalty = Math.max(0, (inst.counters.loyalty ?? 0) - 2);
  applyEtbRules(db, state, inst.iid, item.x);
  // Torgal, A Fine Hound : le Humain arrive avec un marqueur +1/+1 de plus par Chien et/ou Loup que l'on contrôle.
  if (typeof item.data?.grow === "number") addCounters(state, inst.iid, "+1/+1", item.data.grow);
  // Kalain : un marqueur +1/+1 de plus par mana de Trésor dépensé pour le lancer.
  if (typeof item.data?.treasureSpent === "number" && isCreature(cardData(db, inst)) && state.battlefield.some((i) => i !== inst.iid && state.cards[i]?.name === "Kalain, Reclusive Painter" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i])))
    addCounters(state, inst.iid, "+1/+1", item.data.treasureSpent);
  if (item.data?.torgal) {
    const n = battlefieldOf(state, inst.controller).filter((i) => isCreature(cardData(db, i)) && (hasCreatureType(db, state, i, "Dog") || hasCreatureType(db, state, i, "Wolf"))).length;
    if (n > 0) addCounters(state, inst.iid, "+1/+1", n);
  }
  if (script.spell) script.spell.resolve(ctxFor(db, state, item));
}
