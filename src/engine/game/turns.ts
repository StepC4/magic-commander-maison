// Moteur : tours, étapes et phases (dégagement, entretien, pioche, nettoyage).
import type { CardDb } from "../../shared/cards.ts";
import { choiceHandler, scriptFor, defineChoice } from "../cardScripts.ts";
import { cardData, abilitiesLost, battlefieldOf, isCreature, isLand, power, isArtifact, hasKeyword } from "../characteristics.ts";
import { emptyPool } from "../mana.ts";
import { moveSacrificed, log, drawCards, addCounters, canBeSacrificed, playerName, moveCard, sacrifice, nextPlayer, mill, loseLife } from "../ops.ts";
import { isActive, activeTeam, isTwoHeaded, teamName, sameTeam, teamOf, isOpponent } from "../teams.ts";
import type { GameState, CardInstance, ManaColor, Step, Pending } from "../types.ts";
import { STEP_ORDER, RuleError } from "./setup.ts";
import { askYesNo } from "./lands.ts";
import { castWithoutPaying } from "./stack.ts";
import { combatDamage } from "./combat.ts";

// ───────────────────────── Tours et étapes ─────────────────────────

/** Thousand-Year Elixir : les capacités des créatures s'activent comme si elles avaient la célérité. */
export function elixir(state: GameState, player: number): boolean {
  return state.battlefield.some((i) => state.cards[i]?.name === "Thousand-Year Elixir" && state.cards[i].controller === player && !state.cards[i].suppressed);
}

/** Le joueur qui prend les décisions de `player` en ce moment (Mindslaver), ou lui-même. */
export function decider(state: GameState, player: number): number {
  const m = state.mindslaver;
  return m && m.turn === state.turn && m.target === player ? m.by : player;
}

/** Métal vivant (Blitzwing) : pendant le tour de son contrôleur, ce véhicule est aussi une créature (jusqu'au nettoyage). */
export function livingMetal(db: CardDb, state: GameState, inst: CardInstance) {
  if (inst.zone !== "battlefield" || !isActive(state, inst.controller) || inst.animated) return;
  const card = cardData(db, inst);
  if (!/^Living metal/m.test(card.oracleText) || !card.typeLine.includes("Vehicle") || abilitiesLost(db, state, inst)) return;
  inst.animated = { power: parseInt(card.power ?? "0", 10) || 0, toughness: parseInt(card.toughness ?? "0", 10) || 0, type: card.typeLine.split(" — ")[1] ?? "", keywords: [], artifact: true };
}

/** Début du tour d'un joueur actif : fin des effets « jusqu'à votre prochain tour », compteurs du tour. */
function beginPlayerTurn(state: GameState, pid: number) {
  const p = state.players[pid];
  // Mindslaver : le tour du joueur visé commence sous le contrôle de l'autre ; il prend fin au tour suivant.
  if (state.mindslaver?.turn !== undefined && state.mindslaver.turn < state.turn) delete state.mindslaver;
  // Cruel Entertainment : contrôle du prochain tour d'un joueur (le plus récent l'emporte, comme Mindslaver).
  const cruel = state.turnControls?.filter((c) => c.target === p.id) ?? [];
  if (cruel.length) {
    if (state.mindslaver && state.mindslaver.turn === undefined && state.mindslaver.target !== p.id) (state.turnControls ??= []).push({ by: state.mindslaver.by, target: state.mindslaver.target });
    state.turnControls = state.turnControls!.filter((c) => c.target !== p.id);
    if (!state.turnControls.length) delete state.turnControls;
    const last = cruel[cruel.length - 1];
    if (!state.players[last.by]?.lost) state.mindslaver = { by: last.by, target: p.id };
  }
  if (state.mindslaver && state.mindslaver.turn === undefined && state.mindslaver.target === p.id) {
    state.mindslaver.turn = state.turn;
    log(state, `${state.players[state.mindslaver.by].name} contrôle ${p.name} pendant ce tour (Mindslaver).`);
  }
  if (p.protectedUntilNextTurn || p.ringProtection) {
    p.protectedUntilNextTurn = false;
    p.ringProtection = false;
    log(state, `La protection de ${p.name} prend fin.`);
  }
  if (state.passUntilTurn?.includes(p.id)) {
    state.passUntilTurn = state.passUntilTurn.filter((x) => x !== p.id);
    if (!state.passUntilTurn.length) delete state.passUntilTurn;
    log(state, `${p.name} reprend la main : c'est son tour.`);
  }
  p.landsPlayed = 0;
  p.extraLands = 0;
  p.attackedLastTurn = [];
  // Fin des effets « jusqu'à votre prochain tour » (provocation, défense talismanique de l'Undercity).
  for (const inst of Object.values(state.cards)) {
    if (inst.goadedBy === p.id && !inst.goadForever) delete inst.goadedBy;
    if (inst.lasting?.until === p.id) delete inst.lasting;
    // Karn, the Great Creator : l'artefact animé « jusqu'à ton prochain tour » redevient normal.
    if (inst.animated?.untilTurnOf === p.id) delete inst.animated;
  }
  for (const q of state.players) if (q.noncreatureLock === p.id) delete q.noncreatureLock;
  // Teferi, Time Raveler / Tamiyo : les effets « jusqu'à votre prochain tour » prennent fin.
  delete p.sorceryFlash;
  if (state.sfEffects) {
    state.sfEffects = state.sfEffects.filter((e) => e.until !== p.id);
    if (!state.sfEffects.length) delete state.sfEffects;
  }
  // Maximum Carnage : l'effet « jusqu'à votre prochain tour » prend fin.
  if (state.carnage?.includes(p.id)) {
    state.carnage = state.carnage.filter((x) => x !== p.id);
    if (!state.carnage.length) delete state.carnage;
  }
  // Orzhov Advokist : l'interdiction d'attaquer prend fin au prochain tour de son contrôleur.
  if (state.attackBans) {
    state.attackBans = state.attackBans.filter((b) => b.defender !== p.id);
    if (!state.attackBans.length) delete state.attackBans;
  }
}

export function beginTurn(db: CardDb, state: GameState) {
  state.diedThisTurn = 0;
  // Troll à deux têtes : les deux joueurs de l'équipe active commencent leur tour ensemble (810.4).
  for (const pid of activeTeam(state)) beginPlayerTurn(state, pid);
  for (const q of state.players) q.spellsCast = 0;
  for (const q of state.players) {
    q.drawnThisTurn = 0;
    delete q.drawnIids;
  }
  for (const inst of Object.values(state.cards)) inst.activations = {};
  // Provocation : prend fin au début du prochain tour du joueur qui a provoqué (sauf provocation permanente d'une aura).
  for (const inst of Object.values(state.cards)) if (inst.goadedBy !== undefined && inst.goadedBy === state.activePlayer && !inst.goadForever) delete inst.goadedBy;
  log(state, `— Tour ${state.turn} : ${isTwoHeaded(state) ? teamName(state, state.activePlayer) : state.players[state.activePlayer].name} —`);
  // Métal vivant : pendant le tour de son contrôleur, le véhicule est aussi une créature.
  for (const pid of activeTeam(state)) for (const inst of battlefieldOf(state, pid)) livingMetal(db, state, inst);
  enterStep(db, state, "untap");
}

/** Electro, Assaulting Battery ; Ashling, Flame Dancer : « vous ne perdez pas le mana rouge non dépensé ». */
export function keepsRedMana(db: CardDb, state: GameState, player: number): boolean {
  return battlefieldOf(state, player).some((i) => ["Electro, Assaulting Battery", "Ashling, Flame Dancer"].includes(cardData(db, i).name) && !abilitiesLost(db, state, i));
}

function enterStep(db: CardDb, state: GameState, step: Step) {
  state.step = step;
  state.passes = 0;
  state.priority = state.activePlayer;
  const inCombat = ["declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"].includes(step);
  for (const p of state.players) {
    // Electro, Ashling : le mana rouge non dépensé reste dans la réserve. Maîtrise du feu : jusqu'à la fin du combat.
    const keepRed = keepsRedMana(db, state, p.id);
    // Birgi, God of Storytelling : le mana rouge qu'il a ajouté reste jusqu'à la fin du tour.
    const birgi = p.keptRed?.turn === state.turn ? Math.min(p.manaPool.R, p.keptRed.n) : 0;
    if (p.keptRed) p.keptRed = p.keptRed.turn === state.turn ? { turn: state.turn, n: birgi } : undefined;
    const red = keepRed ? p.manaPool.R : Math.max(birgi, inCombat ? Math.min(p.manaPool.R, p.combatMana ?? 0) : 0);
    const redRestricted = keepRed ? p.restricted.filter((r) => r.color === "R") : [];
    if (!inCombat) p.combatMana = 0;
    else p.combatMana = Math.min(p.combatMana ?? 0, red);
    // Fangorn, Tree Shepherd : le mana vert non dépensé reste dans la réserve.
    const green = state.battlefield.some((i) => state.cards[i]?.name === "Fangorn, Tree Shepherd" && state.cards[i].controller === p.id && !state.cards[i].suppressed) ? p.manaPool.G : 0;
    const oldPool = p.manaPool;
    p.manaPool = emptyPool();
    p.manaPool.R = red;
    p.manaPool.G = green;
    p.snowPool = {};
    p.restricted = [...redRestricted, ...p.restricted.filter((r) => r.keepTurn === state.turn && !(keepRed && r.color === "R"))];
    // Klauth, Savage Ventmaw : le mana ajouté reste jusqu'à la fin du tour.
    if (p.keptMana) {
      if (p.keptMana.turn !== state.turn) p.keptMana = undefined;
      else
        for (const c of Object.keys(p.keptMana.mana) as ManaColor[]) {
          const n = Math.min(oldPool[c], p.keptMana.mana[c] ?? 0);
          p.keptMana.mana[c] = n;
          p.manaPool[c] = Math.max(p.manaPool[c], n);
        }
    }
    p.ancestry = 0;
    p.treasureMana = 0;
    if (p.barracksMana !== undefined) p.barracksMana = 0;
    if (p.tecutlanMana !== undefined) p.tecutlanMana = 0;
    if (p.palaceMana !== undefined) p.palaceMana = 0;
    if (p.creatureMana !== undefined) p.creatureMana = 0;
    if (p.growMana !== undefined) p.growMana = 0;
    p.hasteMana = false;
  }
  const active = state.players[state.activePlayer];

  switch (step) {
    case "untap":
      for (const active of activeTeam(state).map((id) => state.players[id])) {
        // Les permanents hors phase reviennent avant le dégagement.
        // Une Aura ou un Équipement hors phase avec son porteur revient avec lui.
        const phasingIn = state.phased.filter((i) => {
          const c = state.cards[i];
          if (c?.phasedBy) return false; // Out of Time : revient quand il quitte le champ de bataille
          const host = c?.attachedTo && state.phased.includes(c.attachedTo) ? state.cards[c.attachedTo] : c;
          return host?.controller === active.id;
        });
        for (const iid of phasingIn) {
          state.phased.splice(state.phased.indexOf(iid), 1);
          state.battlefield.push(iid);
        }
        // Winter Orb (dégagé) : un seul terrain se dégage. Static Orb (dégagé) : deux permanents au plus.
        const orb = (name: string) => state.battlefield.some((i) => state.cards[i] && cardData(db, state.cards[i]).name === name && !state.cards[i].tapped && !abilitiesLost(db, state, state.cards[i]));
        const winterOrb = orb("Winter Orb");
        const staticOrb = orb("Static Orb");
        // Back to Basics : les terrains non-base ne se dégagent pas pendant l'étape de dégagement de leur contrôleur.
        const backToBasics = state.battlefield.some((i) => state.cards[i] && cardData(db, state.cards[i]).name === "Back to Basics" && !abilitiesLost(db, state, state.cards[i]));
        const intruderAlarm = state.battlefield.some((i) => state.cards[i]?.name === "Intruder Alarm" && !abilitiesLost(db, state, state.cards[i]));
        /** Permanents engagés qui se dégageraient (le joueur choisit lesquels si un Orb limite le nombre). */
        const toUntap: CardInstance[] = [];
        for (const inst of battlefieldOf(state, active.id)) {
          inst.sick = false;
          if (intruderAlarm && isCreature(cardData(db, inst))) continue; // Intruder Alarm : les créatures ne se dégagent pas
          if (backToBasics && inst.tapped && isLand(cardData(db, inst)) && !cardData(db, inst).typeLine.includes("Basic")) continue;
          if (/doesn't untap during your untap step/i.test(cardData(db, inst).oracleText) && !abilitiesLost(db, state, inst)) continue;
          // Dance of the Dead : la créature enchantée ne se dégage pas.
          if (isCreature(cardData(db, inst)) && state.battlefield.some((i) => state.cards[i]?.name === "Dance of the Dead" && state.cards[i].attachedTo === inst.iid && !state.cards[i].suppressed)) continue;
          // Merchant Raiders : reste engagée tant que son contrôleur garde la source.
          if (inst.heldTapped) {
            const src = state.cards[inst.heldTapped.source];
            if (src?.zone === "battlefield" && src.controller === inst.heldTapped.player) continue;
            delete inst.heldTapped;
          }
          if (inst.frozen) {
            delete inst.frozen; // Frostwalk Bastion
            continue;
          }
          // Meekstone : les créatures de force 3 ou plus ne se dégagent pas.
          if (isCreature(cardData(db, inst)) && power(db, state, inst) >= 3 && state.battlefield.some((i) => state.cards[i]?.name === "Meekstone" && !abilitiesLost(db, state, state.cards[i]))) continue;
          // Vedalken Shackles : son contrôleur choisit de le dégager ou non tant qu'il garde une créature.
          if (inst.name === "Vedalken Shackles" && inst.tapped && state.battlefield.some((i) => state.cards[i]?.heldBy === inst.iid)) {
            const held = state.battlefield.filter((i) => state.cards[i]?.heldBy === inst.iid).map((i) => state.cards[i].name);
            askYesNo(state, active.id, `Dégager Vedalken Shackles ? Si oui, tu perds le contrôle de ${held.join(", ")}.`, "shacklesUntap", { iid: inst.iid });
            continue;
          }
          // Lwaxana Troi : son contrôleur peut choisir de ne pas la dégager.
          if (inst.name === "Lwaxana Troi, Charming Guest" && inst.tapped && !abilitiesLost(db, state, inst)) {
            askYesNo(state, active.id, "Dégager Lwaxana Troi ? (Sinon, elle reste engagée.)", "lwaxanaUntap", { iid: inst.iid });
            continue;
          }
          if (inst.exerted) {
            delete inst.exerted; // épuisé : ne se dégage pas cette fois
            continue;
          }
          if (inst.tapped && (inst.counters.stun ?? 0) > 0) {
            inst.counters.stun--; // marqueur d'étourdissement retiré à la place
            continue;
          }
          if (inst.tapped) toUntap.push(inst);
        }
        const lands = toUntap.filter((i) => isLand(cardData(db, i)));
        const max = staticOrb ? 2 : Infinity;
        const maxLands = winterOrb ? 1 : Infinity;
        if (toUntap.length <= max && lands.length <= maxLands) untapNow(state, toUntap.map((i) => i.iid), active.id);
        else if (!staticOrb) {
          // Winter Orb seul : tout se dégage sauf les terrains, dont un seul, choisi par le joueur.
          untapNow(state, toUntap.filter((i) => !lands.includes(i)).map((i) => i.iid), active.id);
          askUntap(state, active.id, lands.map((i) => i.iid), 1, 0, "Winter Orb : quel terrain dégager ?");
        } else {
          const n = Math.min(max, toUntap.length - Math.max(0, lands.length - maxLands));
          const why = winterOrb ? "Static Orb et Winter Orb : choisis deux permanents à dégager (un seul terrain au plus)." : "Static Orb : choisis deux permanents à dégager.";
          askUntap(state, active.id, toUntap.map((i) => i.iid), n, winterOrb ? 1 : n, why);
        }
      }
      // Seedborn Muse : les permanents de son contrôleur se dégagent pendant l'étape de dégagement des autres.
      // Bender's Waterskin : se dégage pendant l'étape de dégagement des autres joueurs.
      for (const q of state.players) {
        if (isActive(state, q.id) || q.lost) continue;
        const muse = battlefieldOf(state, q.id).some((i) => i.name === "Seedborn Muse" && !abilitiesLost(db, state, i));
        // Unwinding Clock : les artefacts de son contrôleur se dégagent pendant l'étape de dégagement des autres joueurs.
        const clock = battlefieldOf(state, q.id).some((i) => i.name === "Unwinding Clock" && !abilitiesLost(db, state, i));
        for (const inst of battlefieldOf(state, q.id)) {
          if (!inst.tapped) continue;
          // Victory Chimes : « Untap this artifact during each other player's untap step. »
          const own = (inst.name === "Bender's Waterskin" || /^Untap this (?:artifact|creature) during each other player's untap step\.$/m.test(cardData(db, inst).oracleText)) && !abilitiesLost(db, state, inst);
          // Quest for Renewal (quatre marqueurs de quête ou plus) : les créatures se dégagent aussi.
          const quest = isCreature(cardData(db, inst)) && battlefieldOf(state, q.id).some((i) => i.name === "Quest for Renewal" && (i.counters.quest ?? 0) >= 4 && !abilitiesLost(db, state, i));
          // Drumbellower : les créatures de son contrôleur se dégagent aussi.
          const drum = isCreature(cardData(db, inst)) && battlefieldOf(state, q.id).some((i) => i.name === "Drumbellower" && !abilitiesLost(db, state, i));
          // Murkfiend Liege : les créatures vertes et/ou bleues de son contrôleur se dégagent aussi.
          const liege = isCreature(cardData(db, inst)) && cardData(db, inst).colors.some((c) => c === "G" || c === "U") && battlefieldOf(state, q.id).some((i) => i.name === "Murkfiend Liege" && !abilitiesLost(db, state, i));
          if (muse || own || quest || drum || liege || (clock && isArtifact(cardData(db, inst)))) {
            inst.tapped = false;
            state.events.push({ kind: "untapped", iid: inst.iid, player: q.id });
          }
        }
      }
      return enterStep(db, state, "upkeep");
    case "upkeep":
      // Effets retardés « au début du prochain entretien » (Arcane Denial).
      for (const d of state.upkeepDelayed?.splice(0) ?? []) choiceHandler(d.key)?.(db, state, d.controller, {}, d.data);
      for (const active of activeTeam(state).map((id) => state.players[id])) {
        state.events.push({ kind: "upkeep", player: active.id });
        // Suspension : on retire un marqueur de temps ; au dernier, la carte est lancée sans payer son coût (avec la célérité).
        for (const iid of [...active.exile]) {
          const c = state.cards[iid];
          if (c?.suspendedBy !== active.id || !(c.counters.time > 0)) continue;
          c.counters.time--;
          state.events.push({ kind: "timeRemoved", iid, player: active.id });
          log(state, `${c.name} : un marqueur de temps retiré (${c.counters.time} restant${c.counters.time > 1 ? "s" : ""}).`);
          if (c.counters.time > 0) continue;
          delete c.suspendedBy;
          // « Vous pouvez la jouer sans payer son coût de mana » : le joueur peut refuser (la carte reste alors exilée).
          askYesNo(state, active.id, `${c.name} : dernier marqueur de temps retiré. La lancer sans payer son coût de mana ?`, "suspendCast", { iid });
        }
      }
      return;
    case "draw": {
      // En duel et en Troll à deux têtes (810.6), le joueur ou l'équipe qui commence ne pioche pas à son premier tour.
      const skip = state.turn === 1 && (state.players.length === 2 || isTwoHeaded(state));
      for (const id of activeTeam(state)) {
        // Necropotence : pas de pioche à l'étape de pioche.
        if (!skip && !battlefieldOf(state, id).some((c) => c.name === "Necropotence" || c.name === "Solitary Confinement")) drawCards(state, id, 1);
        state.events.push({ kind: "drawStep", player: id });
      }
      return;
    }
    case "main1":
      for (const id of activeTeam(state)) {
        radiation(db, state, id);
        mainPhaseMana(state, id);
        state.events.push({ kind: "mainPhase", player: id });
        // Sagas : un marqueur de savoir après la pioche.
        for (const inst of battlefieldOf(state, id)) {
          if (!scriptFor(db, cardData(db, inst)).etb.saga) continue;
          addCounters(state, inst.iid, "lore", 1);
          state.events.push({ kind: "lore", iid: inst.iid, player: id, amount: inst.counters.lore });
        }
      }
      return;
    case "main2":
      for (const id of activeTeam(state)) mainPhaseMana(state, id);
      for (const id of activeTeam(state)) state.events.push({ kind: "secondMain", player: id });
      return;
    case "beginCombat":
      state.combat = { attacks: [], blocks: [], blockersDeclared: [], attackersDeclared: false, struckFirst: [] };
      // Maximum Carnage : chaque créature attaque à chaque combat si elle le peut, un autre joueur que celui qui l'a lancé.
      for (const who of state.carnage ?? []) {
        if (state.players[who]?.lost) continue;
        for (const id of activeTeam(state)) for (const inst of battlefieldOf(state, id)) if (inst.goadedBy === undefined && isCreature(cardData(db, inst))) inst.goadedBy = who;
      }
      for (const id of activeTeam(state)) state.events.push({ kind: "beginCombat", player: id });
      return;
    case "declareAttackers":
      // Troll à deux têtes : chaque joueur actif déclare ses propres attaquants, l'un après l'autre.
      state.pending = { kind: "declareAttackers", player: active.id };
      return;
    case "declareBlockers": {
      const defenders = defendersToAsk(state);
      const dictator = state.blockDictator?.turn === state.turn ? state.blockDictator.player : undefined;
      // Brutal Hordechief : son contrôleur choisit comment les créatures adverses bloquent.
      if (defenders.length && dictator !== undefined && isOpponent(state, dictator, defenders[0])) choiceHandler("isDictateStart")?.(db, state, dictator, {}, { defender: defenders[0] });
      else if (defenders.length) state.pending = { kind: "declareBlockers", player: defenders[0] };
      return;
    }
    case "firstStrikeDamage": {
      const combat = state.combat!;
      const anyFirst = [...combat.attacks.map((a) => a.attacker), ...combat.blocks.map((b) => b.blocker)].some((iid) => {
        const inst = state.cards[iid];
        return inst?.zone === "battlefield" && (hasKeyword(db, state, inst, "First strike") || hasKeyword(db, state, inst, "Double strike"));
      });
      if (!anyFirst) return enterStep(db, state, "combatDamage");
      combatDamage(db, state, true);
      return;
    }
    case "combatDamage":
      combatDamage(db, state, false);
      return;
    case "endCombat":
      // Myriade, Delina : les jetons « à la fin du combat, exilez-les ».
      for (const iid of [...state.battlefield]) if (state.cards[iid]?.grants.includes("ExileAtEndOfCombat")) moveCard(state, iid, "exile");
      // L'Anneau (niveau 3) : les créatures qui ont bloqué le porteur sont sacrifiées à la fin du combat.
      for (const iid of [...state.battlefield]) {
        const inst = state.cards[iid];
        if (!inst?.grants.includes("SacrificeAtEndOfCombat")) continue;
        inst.grants = inst.grants.filter((g) => g !== "SacrificeAtEndOfCombat");
        if (!canBeSacrificed(inst)) continue;
        log(state, `${playerName(state, inst.controller)} sacrifie ${inst.name} (il a bloqué le porteur de l'Anneau).`);
        moveCard(state, iid, "graveyard");
      }
      for (const iid of [...state.battlefield]) {
        const inst = state.cards[iid];
        if (!inst?.grants.includes("DecayedSacrifice")) continue;
        inst.grants = inst.grants.filter((g) => g !== "DecayedSacrifice");
        if (!canBeSacrificed(inst)) continue;
        log(state, `${playerName(state, inst.controller)} sacrifie ${inst.name} (décomposition).`);
        sacrifice(state, iid);
      }
      // Wall of Junk : retourne dans la main de son propriétaire à la fin du combat.
      for (const iid of [...state.battlefield]) {
        const inst = state.cards[iid];
        if (!inst?.grants.includes("ReturnAtEndOfCombat")) continue;
        moveCard(state, iid, "hand");
        log(state, `${inst.name} retourne dans la main de ${playerName(state, inst.owner)}.`);
      }
      return;
    case "end":
      for (const inst of state.battlefield.map((i) => state.cards[i])) {
        if (inst?.sacrificeAtEnd) {
          log(state, `${inst.name} est sacrifié à la fin du tour.`);
          moveSacrificed(state, inst.iid);
        }
      }
      // Effets retardés « au début de la prochaine étape de fin ».
      for (const d of state.delayed?.splice(0) ?? []) choiceHandler(d.key)?.(db, state, d.controller, {}, d.data);
      for (const id of activeTeam(state)) state.events.push({ kind: "endStep", player: id });
      // Le monarque pioche une carte au début de son étape de fin.
      if (state.monarch !== undefined && isActive(state, state.monarch) && !state.players[state.monarch].lost) {
        drawCards(state, state.monarch, 1);
        log(state, `${playerName(state, state.monarch)} est le monarque : il pioche une carte.`);
      }
      return;
    case "cleanup":
      return cleanupDiscards(db, state);
  }
}

/** Radiation : meuler autant de cartes que de marqueurs ; chaque carte non-terrain meulée coûte 1 PV et un marqueur. */
function radiation(db: CardDb, state: GameState, player: number) {
  const p = state.players[player];
  if (!p.rad) return;
  const top = p.library.slice(0, p.rad);
  const hits = top.filter((i) => !isLand(cardData(db, state.cards[i]))).length;
  mill(state, player, top.length);
  if (hits) loseLife(state, player, hits);
  p.rad -= hits;
  log(state, `${p.name} : radiation (${top.length} carte(s) meulée(s), ${hits} PV perdu(s)).`);
}

/** Nettoyage : chaque joueur actif se défausse jusqu'à sa taille maximale de main, puis le tour se termine. */
export function cleanupDiscards(db: CardDb, state: GameState) {
  for (const id of activeTeam(state)) {
    const active = state.players[id];
    const noMax =
      battlefieldOf(state, active.id).some((i) => /^You have no maximum hand size\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i)) ||
      // Folio of Fancies : les joueurs n'ont pas de taille maximale de main.
      state.battlefield.some((iid) => state.cards[iid] && /^Players have no maximum hand size\.$/m.test(cardData(db, state.cards[iid]).oracleText) && !abilitiesLost(db, state, state.cards[iid]));
    // Twenty-Toed Toad : taille maximale de main de vingt cartes.
    const maxHand = battlefieldOf(state, active.id).some((i) => /^Your maximum hand size is twenty\.$/m.test(cardData(db, i).oracleText) && !abilitiesLost(db, state, i)) ? 20 : 7;
    const excess = noMax || active.noMaxHand ? 0 : active.hand.length - maxHand;
    if (excess > 0) {
      state.pending = { kind: "discard", player: active.id, count: excess };
      return;
    }
  }
  return finishCleanup(db, state);
}

function finishCleanup(db: CardDb, state: GameState) {
  // Necromancy lancé hors du rythme d'un rituel : son contrôleur la sacrifie au début de l'étape de nettoyage.
  for (const iid of [...state.battlefield]) {
    const inst = state.cards[iid];
    if (!inst?.sacrificeAtCleanup) continue;
    delete inst.sacrificeAtCleanup;
    log(state, `${inst.name} est sacrifié au début de l'étape de nettoyage.`);
    sacrifice(state, iid);
  }
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    inst.damage = 0;
    inst.deathtouched = false;
    inst.boost = [0, 0];
    delete inst.baseXY;
    delete inst.basePT;
    // Hall of Echoes, Shifting Woodland : la copie prend fin (avant d'effacer les effets du tour).
    if (inst.grants.includes("CopyUntilEndOfTurn")) delete inst.copied;
    inst.grants = [];
    inst.regen = 0;
    delete inst.prevent;
    delete inst.mustAttack;
    if (inst.borrowedFrom !== undefined) {
      if (!state.players[inst.borrowedFrom]?.lost) inst.controller = inst.borrowedFrom;
      delete inst.borrowedFrom;
    }
    if (!inst.animated?.lasting) delete inst.animated;
    delete inst.exileIfDies;
    delete inst.cantAttack;
  }
  for (const p of state.players) delete p.prevent;
  // Contrôle pris « jusqu'à la fin du tour » : le permanent revient.
  for (const iid of state.battlefield) {
    const inst = state.cards[iid];
    if (inst?.eotControl === undefined) continue;
    inst.controller = inst.eotControl;
    delete inst.eotControl;
    inst.sick = true;
    log(state, `${inst.name} revient sous le contrôle de ${playerName(state, inst.controller)}.`);
  }
  // Cartes jouables « ce tour-ci » : la permission prend fin.
  for (const inst of Object.values(state.cards)) if (inst.playable?.until !== undefined && inst.playable.until <= state.turn) delete inst.playable;
  state.combat = null;
  // Tour supplémentaire (Capture of Jingzhou) : le même joueur rejoue.
  delete state.extraAfterMain;
  delete state.regularCombatPending;
  delete state.assaultUntap;
  // Trouble in Pairs : un adversaire de son contrôleur passe ses tours supplémentaires.
  let extra = state.extraTurns?.shift();
  while (extra !== undefined && state.battlefield.some((i) => state.cards[i]?.name === "Trouble in Pairs" && !state.cards[i].suppressed && isOpponent(state, state.cards[i].controller, extra!))) {
    log(state, `${state.players[extra].name} passe son tour supplémentaire (Trouble in Pairs).`);
    extra = state.extraTurns?.shift();
  }
  if (extra !== undefined && !state.players[extra]?.lost) {
    state.activePlayer = extra;
    log(state, `${state.players[extra].name} joue un tour supplémentaire.`);
  } else state.activePlayer = nextTurnPlayer(state, state.activePlayer);
  state.turn++;
  beginTurn(db, state);
}

/** Joueur suivant pour la priorité ; en Troll à deux têtes, le coéquipier d'abord, puis l'autre équipe. */
export function nextPriority(state: GameState, from: number): number {
  if (!isTwoHeaded(state)) return nextPlayer(state, from);
  const order = [...activeTeam(state), ...state.players.filter((p) => !p.lost && !isActive(state, p.id)).map((p) => p.id)];
  const i = order.indexOf(from);
  return order[(i + 1) % order.length] ?? nextPlayer(state, from);
}

/** Joueur qui joue le tour suivant ; en Troll à deux têtes, le premier joueur encore en jeu de l'équipe suivante. */
export function nextTurnPlayer(state: GameState, from: number): number {
  if (!isTwoHeaded(state)) return nextPlayer(state, from);
  let id = nextPlayer(state, from);
  for (let i = 0; i < state.players.length && sameTeam(state, id, from); i++) id = nextPlayer(state, id);
  return teamOf(state, id).find((p) => !state.players[p].lost) ?? id;
}

export function advanceStep(db: CardDb, state: GameState) {
  let i = STEP_ORDER.indexOf(state.step) + 1;
  if (state.step === "declareAttackers" && !state.combat?.attacks.length) i = STEP_ORDER.indexOf("endCombat");
  // Fear of Missing Out : une phase de combat supplémentaire après celle-ci.
  if (state.step === "endCombat" && (state.extraCombat ?? 0) > 0) {
    state.extraCombat!--;
    log(state, "Une phase de combat supplémentaire commence.");
    i = STEP_ORDER.indexOf("beginCombat");
  }
  // All-Out Assault : combat supplémentaire puis phase principale ; si lancé en phase principale 1, le combat normal suit.
  if ((state.step === "main1" || state.step === "main2") && (state.extraAfterMain ?? 0) > 0) {
    state.extraAfterMain!--;
    if (state.step === "main1") state.regularCombatPending = true;
    i = STEP_ORDER.indexOf("beginCombat");
  } else if (state.step === "main2" && state.regularCombatPending) {
    state.regularCombatPending = false;
    i = STEP_ORDER.indexOf("beginCombat");
  }
  // Stonehorn Dignitary : le joueur passe sa prochaine phase de combat.
  const active = state.players[state.activePlayer];
  if (state.step === "main1" && (active.skipCombat ?? 0) > 0) {
    active.skipCombat!--;
    log(state, `${active.name} passe sa phase de combat.`);
    i = STEP_ORDER.indexOf("main2");
  }
  enterStep(db, state, STEP_ORDER[i]);
}

/** Mana Drain : le mana incolore promis arrive au début de la prochaine phase principale du joueur. */
function mainPhaseMana(state: GameState, player: number) {
  const due = (state.mainPhaseMana ?? []).filter((m) => m.player === player);
  if (!due.length) return;
  state.mainPhaseMana = state.mainPhaseMana!.filter((m) => m.player !== player);
  const n = due.reduce((a, m) => a + m.n, 0);
  state.players[player].manaPool.C += n;
  log(state, `${playerName(state, player)} ajoute ${n} mana incolore (Mana Drain).`);
}

/** Dégage ces permanents (étape de dégagement). */
function untapNow(state: GameState, iids: string[], player: number) {
  let n = 0;
  for (const iid of iids) {
    const inst = state.cards[iid];
    if (!inst?.tapped) continue;
    inst.tapped = false;
    n++;
    state.events.push({ kind: "untapped", iid, player });
  }
  if (n > 0) state.events.push({ kind: "untapStep", player, amount: n });
}

/** Static Orb / Winter Orb : le joueur actif choisit les permanents qui se dégagent. */
function askUntap(state: GameState, player: number, options: string[], n: number, maxLands: number, prompt: string) {
  const p: Pending = { kind: "choosePermanents", player, prompt, options, min: n, max: n, key: "orbUntap", data: { maxLands } };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

defineChoice("suspendCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  const c = state.cards[iid];
  if (!c || c.zone !== "exile") return;
  if (!answer.yes) {
    log(state, `${playerName(state, player)} ne lance pas ${c.name} : elle reste exilée.`);
    return;
  }
  if (castWithoutPaying(db, state, player, iid)) {
    const item = state.stack.find((x) => x.iid === iid);
    if (item && isCreature(cardData(db, c))) item.data = { ...item.data, haste: true };
  }
});

defineChoice("orbUntap", (db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  const maxLands = data.maxLands as number;
  if (maxLands && chosen.filter((i) => isLand(cardData(db, state.cards[i]))).length > maxLands) throw new RuleError("Winter Orb : un seul terrain peut se dégager.");
  untapNow(state, chosen, player);
  log(state, `${playerName(state, player)} dégage ${chosen.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
});

export function defendersToAsk(state: GameState): number[] {
  const combat = state.combat!;
  // Troll à deux têtes : chaque joueur de l'équipe attaquée peut bloquer, même les créatures qui attaquent son coéquipier.
  const attacked = [...new Set(combat.attacks.flatMap((a) => (isTwoHeaded(state) ? teamOf(state, a.defender) : [a.defender])))].filter((p) => !state.players[p]?.lost);
  const order: number[] = [];
  let id = state.activePlayer;
  for (let i = 0; i < state.players.length; i++) {
    id = nextPlayer(state, id);
    if (attacked.includes(id) && !combat.blockersDeclared.includes(id) && !order.includes(id)) order.push(id);
  }
  return order;
}
