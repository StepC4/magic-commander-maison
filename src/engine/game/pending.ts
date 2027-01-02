// Moteur : choix en attente (mulligan, réponses aux questions) et choix communs à plusieurs cartes.
import { findAlt } from "./costs.ts";
import { freeCastSpecs } from "./stack.ts";
import type { CardDb } from "../../shared/cards.ts";
import { scriptFor, choiceHandler, defineChoice } from "../cardScripts.ts";
import { cardData } from "../characteristics.ts";
import { finishSearch, slotsFeasible } from "../effects.ts";
import { abilityOf, pushTrigger, flushTriggers, applyTriggerOrder } from "../events.ts";
import { moveCard, shuffle, drawCards, log, describeTarget, playerName } from "../ops.ts";
import { isValidTarget } from "../targets.ts";
import { isActive } from "../teams.ts";
import type { GameState, Action } from "../types.ts";
import { RuleError } from "./setup.ts";
import { getCard } from "./actions.ts";
import { cleanupDiscards, beginTurn } from "./turns.ts";
import { applyEtbRules, askYesNo } from "./lands.ts";
import { autoPay } from "./costs.ts";
import { putOnStack, copySpell, castSpell } from "./stack.ts";
import { tapForMana } from "./lands.ts";
import { declareAttackers, declareBlockers, assignDamage } from "./combat.ts";
import { offerNewTargets } from "./copies.ts";

// ───────────────────────── Choix en attente ─────────────────────────

export function handlePending(db: CardDb, state: GameState, action: Action) {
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
    case "assignDamage":
      if (action.type === "assignDamage") {
        assignDamage(db, state, p.id, action.assign);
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
        cleanupDiscards(db, state);
        return;
      }
      break;
    case "search":
      if (action.type === "choose") {
        const chosen = action.iids ?? [];
        if (chosen.length < pending.min || chosen.length > pending.max || chosen.some((i) => !pending.options.includes(i))) {
          throw new RuleError(`Choisis entre ${pending.min} et ${pending.max} carte(s).`);
        }
        if (!slotsFeasible(pending.slots, chosen)) throw new RuleError("Choisis au plus une carte pour chaque partie de la recherche.");
        state.pending = null;
        finishSearch(state, pending, chosen);
        // Les terrains mis sur le champ de bataille suivent leurs règles d'arrivée (shockland, engagé…).
        if (pending.to === "battlefield") for (const iid of chosen) if (state.cards[iid]?.zone === "battlefield") applyEtbRules(db, state, iid, 0, !!pending.tapped);
        if (pending.then) choiceHandler(pending.then.key)?.(db, state, pending.player, { iids: chosen }, pending.then.data);
        return;
      }
      break;
    case "spellTargets":
      if (action.type === "choose") {
        const inst = getCard(state, pending.iid);
        const spell = scriptFor(db, cardData(db, inst)).spell;
        const alt = findAlt(db, cardData(db, inst), pending.mode);
        const specs = freeCastSpecs(db, state, inst.iid, pending.mode);
        const targets = action.targets ?? [];
        if (targets.length !== specs.length) throw new RuleError("Choisis les cibles.");
        specs.forEach((spec, i) => {
          if (!isValidTarget(state, db, spec, targets[i], pending.player, inst.iid)) throw new RuleError(`Cible invalide : ${spec.label}`);
        });
        const problem = (alt ?? spell)?.checkTargets?.(db, state, targets, 0);
        if (problem) throw new RuleError(problem);
        state.pending = null;
        // Siège vaincu : la face arrière reste lancée transformée.
        const mode = inst.castMode === "transformed" ? "transformed" : pending.mode;
        putOnStack(db, state, pending.player, inst, 0, targets, mode, mode === "transformed" ? " transformé, sans payer son coût" : " sans payer son coût");
        return;
      }
      break;
    case "castNow":
      // Capacités de mana : permises pendant qu'on lance le sort.
      if (action.type === "tapForMana" && action.player === pending.player) {
        tapForMana(db, state, action.player, action.iid, action.color, action.mix);
        return;
      }
      if (action.type === "cast" && action.iid === pending.iid && action.player === pending.player) {
        state.pending = null;
        state.payingCost = true;
        try {
          castSpell(db, state, action.player, action.iid, action.x ?? 0, action.targets ?? [], action.mode, action.costChoices, action.phyLife);
        } finally {
          delete state.payingCost;
        }
        return;
      }
      if (action.type === "choose" && !action.yes) {
        state.pending = null;
        const rc = state.resolutionCast;
        delete state.resolutionCast;
        if (rc?.key) choiceHandler(rc.key)?.(db, state, pending.player, { yes: false }, rc.data ?? {});
        return;
      }
      break;
    case "triggerTargets":
      if (action.type === "choose") {
        const ability = abilityOf(db, state, pending.item);
        const targets = action.targets ?? [];
        if (!ability?.targets || (targets.length !== ability.targets.length && !(ability.upTo && !targets.length))) throw new RuleError("Choisis les cibles.");
        targets.forEach((t, i) => {
          const spec = ability.targets![i];
          if (!isValidTarget(state, db, spec, t, pending.item.controller, pending.item.source)) throw new RuleError(`Cible invalide : ${spec.label}`);
        });
        const problem = ability.checkTargets?.(db, state, targets);
        if (problem) throw new RuleError(problem);
        state.pending = null;
        pushTrigger(state, { ...pending.item, targets, label: targets.length ? `${pending.item.label} → ${targets.map((t) => describeTarget(state, t)).join(", ")}` : `${pending.item.label} (aucune cible)` });
        flushTriggers(db, state);
        return;
      }
      break;
    case "orderTriggers":
      if (action.type === "choose") {
        const order = action.order ?? pending.items.map((t) => t.id);
        state.pending = null;
        if (!applyTriggerOrder(state, pending.player, pending.items.map((t) => t.id), order)) {
          state.pending = pending;
          throw new RuleError("Range tous tes déclenchements, chacun une fois.");
        }
        flushTriggers(db, state);
        return;
      }
      break;
    case "yesNo":
    case "chooseMode":
    case "choosePermanents":
      if (action.type === "cancelCast" && pending.kind === "choosePermanents" && pending.data.precast) {
        state.pending = null;
        log(state, `${p.name} abandonne le lancement.`);
        return;
      }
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

export function keepHand(db: CardDb, state: GameState, player: number) {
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
  // Gemstone Caverns : un joueur qui ne commence pas peut le mettre en jeu depuis sa main de départ.
  for (const q of state.players) {
    const gem = !isActive(state, q.id) ? q.hand.find((i) => state.cards[i].name === "Gemstone Caverns") : undefined;
    if (gem) askYesNo(state, q.id, "Gemstone Caverns : le mettre sur le champ de bataille avec un marqueur de chance (en exilant une carte de ta main) ?", "gemstone", { iid: gem });
    // Devourer of Destiny : le révéler depuis sa main de départ (effet au premier entretien).
    for (const dev of q.hand.filter((i) => /^You may reveal this card from your opening hand\. If you do, at the beginning of your first upkeep/m.test(cardData(db, state.cards[i]).oracleText))) {
      askYesNo(state, q.id, `${state.cards[dev].name} : le révéler depuis ta main de départ ?`, "ulDevReveal", { iid: dev });
    }
    // Leyline : un joueur peut commencer la partie avec elle sur le champ de bataille.
    for (const ley of q.hand.filter((i) => /^If this card is in your opening hand, you may begin the game with it on the battlefield\./m.test(cardData(db, state.cards[i]).oracleText))) {
      askYesNo(state, q.id, `${state.cards[ley].name} : commencer la partie avec elle sur le champ de bataille ?`, "leylineStart", { iid: ley });
    }
  }
}

// ───────────────────────── Choix communs ─────────────────────────

defineChoice("chooseType", (_db, state, _player, answer, data) => {
  const inst = state.cards[data.iid as string];
  const type = (data.modes as string[])[answer.mode ?? 0];
  if (!inst || !type) return;
  inst.chosenType = type;
  log(state, `${inst.name} : type choisi « ${type} ».`);
  choiceHandler(`typeChosen:${inst.name}`)?.(_db, state, _player, {}, { iid: inst.iid });
});

defineChoice("readAhead", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  const n = (answer.mode ?? 0) + 1;
  inst.counters.lore = n;
  log(state, `${playerName(state, player)} commence ${inst.name} au chapitre ${n}.`);
  state.events.push({ kind: "lore", iid, player, amount: n });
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
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    if (!autoPay(db, state, player, data.cost as string)) break;
    ids.push(copySpell(state, original, player).id);
  }
  if (ids.length < n) log(state, `Pas assez de mana : seulement ${ids.length} copie(s).`);
  // Réplique : on peut choisir de nouvelles cibles pour les copies.
  offerNewTargets(db, state, player, ids);
});
