// Moteur : actions basées sur l'état et départ d'un joueur.
import type { CardDb } from "../../shared/cards.ts";
import { scriptFor } from "../cardScripts.ts";
import { cardData, isCreature, toughness, hasKeyword, isPlaneswalker, isBattle, isSiege, withStaticScope, isLegendary, isRingBearer, isSliverCard, battlefieldOf, protectedFrom, hasCreatureType, nameOf } from "../characteristics.ts";
import { regenerate, moveCard, log, livingPlayers, nextPlayer, cantLose, umbraSaves, playerName, createToken, tokenDef, sacrifice } from "../ops.ts";
import { keywordTrigger } from "../events.ts";
import { defaultProtector, hasValidProtector, protectorOptions } from "../battles.ts";
import { isActive, isTwoHeaded, TWO_HEADED_POISON, teamOf, teamName } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { isLand, isEnchantment, abilitiesLost } from "../characteristics.ts";
import { keepHand } from "./pending.ts";
import { nextTurnPlayer, beginTurn, defendersToAsk } from "./turns.ts";

// ───────────────────────── Actions basées sur l'état ─────────────────────────

/** Sanctum Lurker : les planeswalkers de son contrôleur ne vont pas au cimetière avec zéro loyauté. */
function keepsZeroLoyalty(db: CardDb, state: GameState, inst: CardInstance): boolean {
  return state.battlefield.some((i) => {
    const o = state.cards[i];
    return !!o && o.controller === inst.controller && !o.suppressed && cardData(db, o).name === "Sanctum Lurker";
  });
}

/**
 * Bataille : protecteur à choisir (en arrivant, ou s'il n'est plus valable : 310.10), défaite d'un Siège (310.11b),
 * bataille sans défense ou sans protecteur possible mise au cimetière (310.7, 310.10). Vrai si quelque chose a changé.
 */
function checkBattle(db: CardDb, state: GameState, inst: CardInstance): boolean {
  const card = cardData(db, inst);
  const busy = () => state.stack.some((x) => x.source === inst.iid && x.ability === "@siegeDefeated") || state.triggers.some((x) => x.source === inst.iid && x.ability === "@siegeDefeated");
  if ((inst.counters.defense ?? 0) <= 0) {
    // Siège : « quand son dernier marqueur défense est retiré, exilez-le, puis vous pouvez le lancer transformé ».
    if (isSiege(card) && !inst.defeated) {
      inst.defeated = true;
      state.triggers.push(keywordTrigger(state, "siegeDefeated", inst.controller, `${inst.name} est vaincue : exilée, puis lancée transformée`, { kind: "leaves", iid: inst.iid }, inst.iid));
      log(state, `${inst.name} n'a plus de défense : elle est vaincue.`);
      return true;
    }
    if (busy()) return false;
    moveCard(state, inst.iid, "graveyard");
    log(state, `${inst.name} n'a plus de défense : elle va au cimetière.`);
    return true;
  }
  if (hasValidProtector(db, state, inst)) return false;
  const entering = inst.protector === undefined;
  const pick = defaultProtector(db, state, inst.controller);
  if (pick === undefined) {
    moveCard(state, inst.iid, "graveyard");
    log(state, `${inst.name} n'a aucun protecteur possible : elle va au cimetière.`);
    return true;
  }
  inst.protector = pick;
  log(state, `${playerName(state, pick)} protège ${inst.name}.`);
  // Un joueur humain choisit lui-même parmi plusieurs adversaires (l'IA garde le choix par défaut).
  const opts = protectorOptions(state, inst.controller);
  if (entering && opts.length > 1 && !state.ai?.includes(inst.controller)) {
    const ask = {
      kind: "chooseMode" as const,
      player: inst.controller,
      prompt: `${inst.name} : quel adversaire la protège ? (lui seul pourra la défendre)`,
      modes: [pick, ...opts.filter((o) => o !== pick)].map((o) => playerName(state, o)),
      key: "siegeProtector",
      data: { iid: inst.iid, options: [pick, ...opts.filter((o) => o !== pick)] },
    };
    if (state.pending) state.queue.push(ask);
    else state.pending = ask;
  }
  return true;
}

/** Morts des créatures, planeswalkers sans loyauté, sagas terminées… : vrai si quelque chose a changé. */
function checkPermanents(db: CardDb, state: GameState): boolean {
  let changed = false;
  // Ascension : un permanent avec l'ascension et dix permanents ou plus donnent le bénéfice de la cité pour toute la partie.
  for (const p of state.players) {
    if (p.citysBlessing || p.lost) continue;
    const mine = state.battlefield.map((i) => state.cards[i]).filter((i) => i && i.controller === p.id);
    if (mine.length >= 10 && mine.some((i) => cardData(db, i).keywords.includes("Ascend"))) {
      p.citysBlessing = true;
      log(state, `${p.name} obtient le bénéfice de la cité.`);
    }
  }
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (!inst || inst.copyPending) continue;
    const card = cardData(db, inst);
    if (isCreature(card)) {
      const t = toughness(db, state, inst);
      const indestructible = hasKeyword(db, state, inst, "Indestructible");
      if (t <= 0 || (!indestructible && (inst.damage >= t || (inst.deathtouched && inst.damage > 0)))) {
        if (t > 0 && (umbraSaves(state, db, inst) || regenerate(state, inst))) {
          changed = true;
          continue;
        }
        moveCard(state, iid, "graveyard");
        log(state, `${inst.name} meurt.`);
        changed = true;
        continue;
      }
    }
    if (isPlaneswalker(card) && (inst.counters.loyalty ?? 0) <= 0 && !keepsZeroLoyalty(db, state, inst)) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} n'a plus de loyauté.`);
      changed = true;
      continue;
    }
    if (isBattle(card) && checkBattle(db, state, inst)) {
      changed = true;
      if (state.cards[iid]?.zone !== "battlefield") continue;
    }
    // Saga terminée (dernier chapitre résolu) : sacrifiée.
    const saga = scriptFor(db, card).etb.saga;
    const sagaBusy = state.stack.some((x) => x.source === iid) || state.triggers.some((x) => x.source === iid) || state.events.some((e) => e.kind === "lore" && e.iid === iid);
    if (saga && (inst.counters.lore ?? 0) >= saga && !sagaBusy) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} : dernier chapitre, la saga est sacrifiée.`);
      changed = true;
      continue;
    }
    if (inst.attachedTo && state.cards[inst.attachedTo]?.zone !== "battlefield") delete inst.attachedTo;
    if (inst.enchantedPlayer !== undefined && (!state.players[inst.enchantedPlayer] || state.players[inst.enchantedPlayer].lost)) delete inst.enchantedPlayer;
    // Protection, Daybreak Coronet, Véhicule : une Aura ou un Équipement illégalement attaché se détache.
    if (inst.attachedTo && (card.typeLine.includes("Aura") || card.typeLine.includes("Equipment"))) {
      const host = state.cards[inst.attachedTo];
      const aura = card.typeLine.includes("Aura");
      const illegal =
        (!(inst.name === "Flickering Ward" || inst.name === "Benevolent Blessing") && protectedFrom(db, host, card.colors, state)) || // « cet effet ne retire pas cette Aura »
        (inst.name === "Daybreak Coronet" && !state.battlefield.some((i) => i !== iid && state.cards[i].attachedTo === host.iid && cardData(db, state.cards[i]).typeLine.includes("Aura"))) ||
        (host.vehicle && !isCreature(cardData(db, host)) && inst.name !== "Swift Reconfiguration");
      if (illegal) {
        delete inst.attachedTo;
        changed = true;
        if (aura) log(state, `${inst.name} est attachée illégalement et va au cimetière.`);
      }
    }
    // Une aura qui n'enchante plus rien va au cimetière.
    if (!inst.attachedTo && inst.enchantedPlayer === undefined && card.typeLine.includes("Aura") && !inst.bestowed) {
      moveCard(state, iid, "graveyard");
      log(state, `${inst.name} n'enchante plus rien et va au cimetière.`);
      changed = true;
      continue;
    }
  }
  return changed;
}

/** Mesmeric Orb : repère les permanents qui se sont dégagés (par n'importe quel effet) depuis la dernière vérification. */
function trackUntaps(state: GameState) {
  if (!state.battlefield.some((i) => state.cards[i]?.name === "Mesmeric Orb")) {
    delete state.tappedMemo;
    return;
  }
  const before = new Set(state.tappedMemo ?? []);
  const now: string[] = [];
  for (const iid of state.battlefield) {
    const c = state.cards[iid];
    if (!c) continue;
    if (c.tapped) now.push(iid);
    else if (before.has(iid)) state.events.push({ kind: "permanentUntapped", iid, player: c.controller });
  }
  state.tappedMemo = now;
}

/** « Chaque fois que cet équipement se détache d'un permanent, sacrifiez ce permanent » (Grafted Exoskeleton). */
function checkGrafted(state: GameState) {
  for (const inst of Object.values(state.cards)) {
    if (inst.name !== "Grafted Exoskeleton") continue;
    const host = inst.zone === "battlefield" && !inst.suppressed ? inst.attachedTo : undefined;
    const old = inst.graftedOn;
    if (old && old !== host && state.cards[old]?.zone === "battlefield")
      state.triggers.push(keywordTrigger(state, "atxGrafted", state.cards[old].controller, "Grafted Exoskeleton détaché : sacrifier ce permanent", { kind: "leaves", iid: old }, inst.iid));
    inst.graftedOn = host;
  }
}

/** « As this Equipment becomes attached to a creature » (Psychic Paper) : le choix se fait dès qu'il est attaché à un nouveau permanent. */
function checkAttachChoices(db: CardDb, state: GameState) {
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    if (!inst) continue;
    if (!inst.attachedTo) {
      delete inst.attachSeen;
      continue;
    }
    if (inst.attachSeen === inst.attachedTo) continue;
    const host = state.cards[inst.attachedTo];
    const hook = scriptFor(db, cardData(db, inst)).attached;
    inst.attachSeen = inst.attachedTo;
    if (hook && host?.zone === "battlefield" && !abilitiesLost(db, state, inst)) hook(db, state, inst, host);
  }
}

export function checkStateBased(db: CardDb, state: GameState) {
  checkGrafted(state);
  checkAttachChoices(db, state);
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    // Out of Time : les créatures (et ce qui leur est attaché) reviennent dès que l'enchantement quitte le champ de bataille.
    for (const iid of [...state.phased]) {
      const c = state.cards[iid];
      if (!c?.phasedBy || state.battlefield.includes(c.phasedBy)) continue;
      delete c.phasedBy;
      state.phased.splice(state.phased.indexOf(iid), 1);
      state.battlefield.push(iid);
      changed = true;
      log(state, `${c.name} revient en phase.`);
    }
    for (const p of state.players) {
      if (p.lost) continue;
      const reasons: string[] = [];
      if (p.life <= 0) reasons.push(isTwoHeaded(state) ? "son équipe n'a plus de points de vie" : "n'a plus de points de vie");
      if (p.poison >= (isTwoHeaded(state) ? TWO_HEADED_POISON : 10)) reasons.push(isTwoHeaded(state) ? `son équipe a ${TWO_HEADED_POISON} marqueurs poison` : "a 10 marqueurs poison");
      if (p.drewFromEmpty) reasons.push("a dû piocher dans une bibliothèque vide");
      if (p.lostReason) reasons.push(p.lostReason);
      const cmd = Object.entries(p.commanderDamage).find(([, d]) => d >= 21);
      if (cmd) reasons.push(`a reçu 21 blessures de ${state.cards[cmd[0]]?.name ?? "commandant"}`);
      // Herald of Eternal Dawn : aucune de ces raisons ne fait perdre (la pioche dans le vide et la victoire adverse sont oubliées).
      if (reasons.length && cantLose(state, p.id)) {
        p.drewFromEmpty = false;
        delete p.lostReason;
        continue;
      }
      if (reasons.length && state.step !== "mulligan") {
        p.lost = true;
        changed = true;
        log(state, `${p.name} perd la partie : ${reasons[0]}.`);
        // Troll à deux têtes : une équipe gagne ou perd ensemble (810.8a).
        const mates = teamOf(state, p.id).filter((id) => id !== p.id && !state.players[id].lost);
        for (const id of mates) {
          state.players[id].lost = true;
          log(state, `${state.players[id].name} perd la partie avec son coéquipier.`);
        }
        for (const id of [p.id, ...mates]) removePlayerCards(state, id);
        for (const id of [p.id, ...mates]) afterPlayerLeft(db, state, id);
      }
    }
    trackUntaps(state);
    // Nim Deathmantle : la créature équipée est un Zombie noir tant qu'elle reste équipée.
    const deathmantle = state.battlefield.some((o) => state.cards[o]?.name === "Nim Deathmantle");
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      if (!inst || (!deathmantle && !inst.nimZombie)) continue;
      const equipped = state.battlefield.some((o) => state.cards[o]?.attachedTo === iid && state.cards[o].name === "Nim Deathmantle" && !state.cards[o].suppressed);
      if (equipped && !inst.nimZombie) inst.nimZombie = true;
      else if (!equipped && inst.nimZombie) delete inst.nimZombie;
    }
    syncHostEffects(db, state);
    syncWorldAnimators(db, state);
    syncKaito(state);
    if (syncMuldrotha(db, state)) changed = true;
    // Contrôle « tant que » : Mind Flayer, Sower of Temptation, Dragonlord Silumgar, Control Magic, Treachery.
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      const cs = inst?.controlSource;
      if (!inst || !cs) continue;
      const src = state.cards[cs.iid];
      const srcIn = src?.zone === "battlefield";
      if (cs.aura) {
        // L'aura décide : son contrôleur actuel contrôle la créature enchantée.
        if (srcIn && src.attachedTo === inst.iid) {
          if (inst.controller !== src.controller) {
            inst.controller = src.controller;
            inst.sick = true;
            cs.player = src.controller;
            log(state, `${inst.name} passe sous le contrôle de ${state.players[src.controller].name} (${src.name}).`);
            changed = true;
          }
          continue;
        }
      } else if (srcIn && (!cs.whileControlled || src.controller === cs.player)) continue;
      delete inst.controlSource;
      if (inst.controller === cs.player || inst.controller === src?.controller) {
        inst.controller = inst.owner;
        inst.sick = true;
        log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
      }
      changed = true;
    }
    // Vedalken Shackles : le contrôle prend fin quand il se dégage ou quitte le champ de bataille.
    for (const iid of state.battlefield) {
      const inst = state.cards[iid];
      if (!inst?.heldBy) continue;
      const holder = state.cards[inst.heldBy];
      if (holder?.zone === "battlefield" && holder.tapped) continue;
      delete inst.heldBy;
      inst.controller = inst.owner;
      inst.sick = true;
      log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
      changed = true;
    }
    if (withStaticScope(state, () => checkPermanents(db, state))) changed = true;
    const seen = new Map<string, string>();
    for (const iid of [...state.battlefield].reverse()) {
      const inst = state.cards[iid];
      if (!inst || !(isLegendary(cardData(db, inst)) || isRingBearer(state, inst))) continue;
      // Sliver Gravemother : la règle des légendes ne s'applique pas aux Slivers.
      if (isSliverCard(cardData(db, inst)) && battlefieldOf(state, inst.controller).some((i) => i.name === "Sliver Gravemother")) continue;
      // Spider-Verse : la règle des légendes ne s'applique pas aux Araignées que l'on contrôle.
      if (hasCreatureType(db, state, inst, "Spider") && battlefieldOf(state, inst.controller).some((i) => i.name === "Spider-Verse" && !i.suppressed)) continue;
      // Hall of Echoes : la règle des légendes ne s'applique pas à ses permanents ce tour-ci.
      if (state.players[inst.controller]?.noLegendRuleTurn === state.turn) continue;
      // Sakashima of a Thousand Faces : la règle des légendes ne s'applique pas aux permanents de son contrôleur.
      if (battlefieldOf(state, inst.controller).some((i) => (i.mutatedNames ?? []).includes("Sakashima of a Thousand Faces") || (i.name === "Sakashima of a Thousand Faces" && !i.copied) || cardData(db, i).name === "Sakashima of a Thousand Faces")) continue;
      // Nom réel de la carte : une copie (Phyrexian Metamorph…) porte le nom de ce qu'elle copie,
      // sauf Sakashima the Impostor et Chameleon, Master of Disguise (leur nom est imposé).
      const forced = ["Sakashima the Impostor", "Chameleon, Master of Disguise"].find((n) => inst.mutatedNames?.includes(n));
      const key = `${inst.controller}:${forced ?? nameOf(db, inst)}`;
      if (seen.has(key)) {
        moveCard(state, iid, "graveyard");
        log(state, `${cardData(db, inst).name} : règle des légendes, l'ancien exemplaire va au cimetière.`);
        changed = true;
      } else seen.set(key, iid);
    }
  }
  const alive = livingPlayers(state);
  const aliveTeams = new Set(alive.map((p) => teamOf(state, p.id)[0]));
  if (aliveTeams.size <= 1 && state.winner === null && state.step !== "mulligan") {
    state.winner = alive[0]?.id ?? -1;
    state.step = "gameOver";
    state.pending = null;
    state.queue = [];
    if (alive[0]) log(state, isTwoHeaded(state) ? `${teamName(state, alive[0].id)} gagnent la partie !` : `${alive[0].name} gagne la partie !`);
  }
}

export function removePlayerCards(state: GameState, player: number) {
  // Créatures contrôlées par le joueur qui part : elles quittent le combat (changement de contrôle).
  const leavingCtrl = (iid: string) => state.cards[iid]?.controller === player;
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.defender !== player && state.cards[a.attacker]?.owner !== player && !leavingCtrl(a.attacker));
    const attackers = new Set(state.combat.attacks.map((a) => a.attacker));
    state.combat.blocks = state.combat.blocks.filter((b) => attackers.has(b.attacker) && state.cards[b.blocker]?.owner !== player && !leavingCtrl(b.blocker));
  }
  // Ses cartes quittent la partie (règle 800.4a).
  state.battlefield = state.battlefield.filter((iid) => state.cards[iid]?.owner !== player);
  // Cimetière, exil, main, bibliothèque et zone de commandement quittent aussi la partie : on ne peut plus les cibler.
  const gone = state.players[player];
  for (const zone of [gone.graveyard, gone.exile, gone.hand, gone.library, gone.command]) {
    for (const iid of zone.splice(0)) if (state.cards[iid]) state.cards[iid].zone = "gone" as never; // hors partie
  }
  state.stack = state.stack.filter((s) => s.controller !== player);
  state.triggers = state.triggers.filter((s) => s.controller !== player);
  const present = new Set(state.battlefield);
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    if (!inst) continue;
    // Équipements et auras attachés à un permanent qui a quitté la partie.
    if (inst.attachedTo && !present.has(inst.attachedTo)) delete inst.attachedTo;
    if (inst.controller === inst.owner) {
      delete inst.eotControl;
      continue;
    }
    // Les effets de contrôle qu'il a créés prennent fin : le permanent revient à son propriétaire.
    const sourceGone = (src?: string) => !!src && (!present.has(src) || state.cards[src]?.owner === player);
    const back = inst.controller === player || inst.eotControl === player || sourceGone(inst.heldBy) || sourceGone(inst.stolenBy);
    if (!back) continue;
    if (inst.stolenBy) delete inst.suppressed;
    delete inst.stolenBy;
    delete inst.heldBy;
    delete inst.eotControl;
    inst.controller = inst.owner;
    inst.sick = true;
    log(state, `${inst.name} revient sous le contrôle de ${state.players[inst.owner].name}.`);
  }
}

export function afterPlayerLeft(db: CardDb, state: GameState, player: number) {
  if (new Set(livingPlayers(state).map((p) => teamOf(state, p.id)[0])).size <= 1) return;
  state.queue = state.queue.filter((q) => q.player !== player);
  if (state.pending?.player === player) {
    state.pending = null;
    if (state.step === "mulligan") {
      keepHand(db, state, player);
      return;
    }
  }
  if (state.activePlayer === player) {
    state.combat = null;
    state.stack = [];
    state.activePlayer = nextTurnPlayer(state, player);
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

/** Auras qui donnent un effet durable à la créature enchantée (provocation, devient une créature, perd ses capacités). */
/** Pendant ton tour, avec au moins un marqueur loyauté, Kaito est une créature Ninja 3/4 avec la défense contre les maléfices. */
export function syncKaito(state: GameState) {
  for (const iid of state.battlefield) {
    const c = state.cards[iid];
    if (c?.name !== "Kaito, Bane of Nightmares" || c.copied) continue;
    const on = isActive(state, c.controller) && (c.counters.loyalty ?? 0) > 0 && !c.suppressed;
    if (on && !c.animated) c.animated = { power: 3, toughness: 4, type: "Ninja", keywords: ["Hexproof"], lasting: true };
    else if (!on && c.animated?.type === "Ninja") delete c.animated;
  }
}

/**
 * Living Plane (tous les terrains sont des créatures 1/1 qui restent des terrains) et Starfield of Nyx (avec cinq enchantements ou plus,
 * chaque autre enchantement qui n'est pas une Aura de son contrôleur est une créature de force et d'endurance de base égales à sa valeur de mana).
 */
function syncWorldAnimators(db: CardDb, state: GameState) {
  const live = (name: string) => state.battlefield.filter((i) => state.cards[i]?.name === name && !state.cards[i].suppressed && !abilitiesLost(db, state, state.cards[i]));
  const plane = live("Living Plane").length > 0;
  const starfields = live("Starfield of Nyx");
  if (!plane && !starfields.length && !state.battlefield.some((i) => state.cards[i]?.worldAnimated)) return;
  const enchantments = new Map<number, number>();
  for (const i of state.battlefield) {
    const c = state.cards[i];
    if (c && isEnchantment(cardData(db, { ...c, animated: undefined }))) enchantments.set(c.controller, (enchantments.get(c.controller) ?? 0) + 1);
  }
  for (const i of state.battlefield) {
    const c = state.cards[i];
    if (!c) continue;
    const card = cardData(db, { ...c, animated: undefined });
    let want: NonNullable<CardInstance["animated"]> | null = null;
    if (plane && isLand(card)) want = { power: 1, toughness: 1, type: "", keywords: [], lasting: true };
    else if (isEnchantment(card) && !card.typeLine.includes("Aura") && card.name !== "Starfield of Nyx" && starfields.some((s) => state.cards[s].controller === c.controller) && (enchantments.get(c.controller) ?? 0) >= 5)
      want = { power: card.cmc, toughness: card.cmc, type: "", keywords: [], lasting: true };
    if (want) {
      if (!c.animated || c.worldAnimated) {
        c.animated = want;
        c.worldAnimated = true;
      }
    } else if (c.worldAnimated) {
      delete c.animated;
      delete c.worldAnimated;
    }
  }
}

function syncHostEffects(db: CardDb, state: GameState) {
  // Un seul passage pour savoir ce qui est attaché à quoi (ces liens ne changent pas pendant la boucle).
  const attached = new Map<string, CardInstance[]>();
  const mockers: CardInstance[] = [];
  let eriette = false;
  for (const o of state.battlefield) {
    const c = state.cards[o];
    if (!c) continue;
    if (c.attachedTo) attached.set(c.attachedTo, [...(attached.get(c.attachedTo) ?? []), c]);
    if (c.copied?.oracleText.includes("Other creatures with the same name as this creature are goaded.")) mockers.push(c);
    if (c.name === "Eriette of the Charmed Apple") eriette = true;
  }
  for (const iid of state.battlefield) {
    const host = state.cards[iid];
    if (!host) continue;
    const effects = (attached.get(iid) ?? [])
      .filter((o) => !o.suppressed)
      .map((o) => ({ aura: o, fx: scriptFor(db, cardData(db, o)).hostEffect }))
      .filter((e) => !!e.fx);
    const duty = host.dutyBy !== undefined && (host.counters.duty ?? 0) > 0 ? host.dutyBy : undefined;
    // Mocking Doppelganger : « les autres créatures du même nom sont provoquées ».
    const mocker = mockers.find((o) => o.iid !== iid && !o.suppressed && o.controller !== host.controller && nameOf(db, o) === nameOf(db, host));
    const goad = effects.find((e) => e.fx!.goad) ?? (mocker ? { aura: mocker, fx: { goad: true } } : undefined) ?? (duty !== undefined ? { aura: { controller: duty } as CardInstance, fx: { goad: true } } : undefined);
    if (goad) {
      if (host.goadedBy === undefined || host.auraGoad) {
        host.goadedBy = goad.aura.controller;
        host.goadForever = true;
        host.auraGoad = true;
      }
    } else if (host.auraGoad) {
      delete host.goadedBy;
      delete host.goadForever;
      delete host.auraGoad;
    }
    // Psychic Paper : nom et type de créature choisis, tant que l'équipement est attaché.
    const paper = (attached.get(iid) ?? []).find((o) => o.name === "Psychic Paper" && !o.suppressed && o.psychic);
    if (paper?.psychic) {
      host.psychicName = paper.psychic.name;
      host.psychicType = paper.psychic.type;
    } else {
      delete host.psychicName;
      delete host.psychicType;
    }
    if (effects.some((e) => e.fx!.vehicle)) host.vehicle = true;
    else delete host.vehicle;
    if (effects.some((e) => e.fx!.forestLand)) host.songForest = true;
    else delete host.songForest;
    const anim = effects.find((e) => e.fx!.animated);
    if (anim) {
      if (!host.animated || host.auraAnimated) {
        host.animated = { ...anim.fx!.animated!, lasting: true };
        host.auraAnimated = true;
      }
    } else if (host.auraAnimated) {
      delete host.animated;
      delete host.auraAnimated;
    }
    // Immortal Obligation : la créature ne peut pas attaquer celui à qui elle doit obéir.
    if (duty !== undefined && !(host.cantAttack ?? []).includes(duty)) {
      host.cantAttack = [...(host.cantAttack ?? []), duty];
      host.auraBan = [...(host.auraBan ?? []), duty];
    }
    // Eriette of the Charmed Apple : la créature enchantée par une Aura d'un joueur qui la contrôle ne peut pas l'attaquer.
    if (host.auraBan) host.cantAttack = (host.cantAttack ?? []).filter((p) => !host.auraBan!.includes(p));
    delete host.auraBan;
    if (eriette && isCreature(cardData(db, host))) {
      const ban = state.players
        .map((p) => p.id)
        .filter(
          (pid) =>
            state.battlefield.some((i) => state.cards[i]?.name === "Eriette of the Charmed Apple" && state.cards[i].controller === pid && !state.cards[i].suppressed) &&
            state.battlefield.some((o) => state.cards[o]?.attachedTo === iid && state.cards[o].controller === pid && cardData(db, state.cards[o]).typeLine.includes("Aura")) &&
            !(host.cantAttack ?? []).includes(pid),
        );
      if (ban.length) {
        host.cantAttack = [...(host.cantAttack ?? []), ...ban];
        host.auraBan = ban;
      }
    }
    const lose = effects.some((e) => e.fx!.loseAbilities);
    if (lose && !host.suppressed) {
      host.suppressed = true;
      host.auraSuppressed = true;
    } else if (!lose && host.auraSuppressed) {
      delete host.suppressed;
      delete host.auraSuppressed;
    }
  }
}

const MARIT_LAGE = tokenDef("Marit Lage", "Token Legendary Creature — Avatar", 20, 20, ["B"], ["Flying", "Indestructible"]);

/**
 * Deck Muldrotha :
 * - Dark Depths (ou une copie) sans marqueur de glace : sacrifié, Marit Lage arrive ;
 * - Ygra, Eater of All : les autres créatures sont des artefacts Nourriture (marque « YgraFood », lue par cardData) ;
 * - Ashaya, Soul of the Wild : les créatures non-jetons de son contrôleur sont des terrains Forêt (marque « AshayaForest »).
 * Les marques sont effacées au nettoyage avec les autres effets du tour : elles sont reposées à chaque vérification.
 */
function syncMuldrotha(db: CardDb, state: GameState): boolean {
  let changed = false;
  const live = (name: string) => state.battlefield.map((i) => state.cards[i]).filter((i) => i && !abilitiesLost(db, state, i) && cardData(db, i).name === name);
  const ygra = live("Ygra, Eater of All");
  const ashayaOf = new Set(live("Ashaya, Soul of the Wild").map((a) => a.controller));
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (!inst) continue;
    const creature = isCreature(cardData(db, inst));
    const food = creature && ygra.some((y) => y.iid !== iid);
    const forest = creature && !inst.isToken && ashayaOf.has(inst.controller);
    for (const [mark, on] of [["YgraFood", food], ["AshayaForest", forest]] as const) {
      const has = inst.grants.includes(mark);
      if (on && !has) inst.grants.push(mark);
      else if (!on && has) inst.grants = inst.grants.filter((g) => g !== mark);
    }
    if (cardData(db, inst).name === "Dark Depths" && !abilitiesLost(db, state, inst) && (inst.counters.ice ?? 0) <= 0 && !inst.copyPending) {
      log(state, "Dark Depths n'a plus de marqueur de glace : il est sacrifié.");
      const owner = inst.controller;
      sacrifice(state, iid);
      if (state.cards[iid]?.zone !== "battlefield") {
        const [t] = createToken(state, owner, MARIT_LAGE, 1);
        if (t) log(state, "Marit Lage arrive sur le champ de bataille.");
      }
      changed = true;
    }
  }
  return changed;
}
