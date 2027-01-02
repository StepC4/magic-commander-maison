// Cartes du deck « Light-Paws, Emperor's Voice » (bracket 3, Archidekt) : auras et voltron.
//
// Ajouts moteur liés : armure de fétiche (ops.ts : umbraSaves), redirection des blessures (Pariah, Saving Grace),
// « doit avoir une autre Aura » (Daybreak Coronet) et protection (stateBased.ts), véhicule (Swift Reconfiguration),
// airbend et « seulement depuis la main » (Avatar's Wrath).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type SpellScript, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, power, protectedFrom } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { askYesNo, counterItem } from "../game.ts";
import { addCounters, createToken, drawCards, gainLife, log, moveCard, playerName, tokenDef } from "../ops.ts";
import { isOpponent, nextTurnNumberOf } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, onHost, payGeneric, self, spell, targetCard } from "./lib/base.ts";
import { phaseOut, targetSpellItem } from "./lib/common.ts";
import { chosenTargets, legalTargets } from "./lib/chosenTargets.ts";

// ───────────────────────── Aides ─────────────────────────

const isAuraCard = (db: CardDb, inst: CardInstance) => cardData(db, inst).typeLine.includes("Aura");
const isEquipmentCard = (db: CardDb, inst: CardInstance) => cardData(db, inst).typeLine.includes("Equipment");
const hostOf = (state: GameState, me: CardInstance | undefined) => alive(state, me?.attachedTo);
const grant = (...keywords: string[]): StaticAbility => ({ label: "Capacités de l'équipement ou de l'aura", appliesTo: onHost, keywords });
const mine = (state: GameState, me: CardInstance) => battlefieldOf(state, me.controller);
const attachedTo = (state: GameState, iid: string) => state.battlefield.map((i) => state.cards[i]).filter((c) => c.attachedTo === iid);

/** L'Aura peut-elle enchanter cette créature (restrictions d'enchantement et protection) ? */
export function auraCanEnchant(db: CardDb, state: GameState, aura: CardInstance, host: CardInstance, player: number): boolean {
  const card = cardData(db, aura);
  const text = card.oracleText;
  if (protectedFrom(db, host, card.colors, state)) return false;
  if (/^Enchant creature with another Aura attached to it/m.test(text)) return isCreature(cardData(db, host)) && attachedTo(state, host.iid).some((a) => a.iid !== aura.iid && isAuraCard(db, a));
  if (/^Enchant basic land/m.test(text)) return isLand(cardData(db, host)) && cardData(db, host).typeLine.includes("Basic") && host.controller === player;
  if (/^Enchant creature you control/m.test(text)) return isCreature(cardData(db, host)) && host.controller === player;
  if (/^Enchant creature or Vehicle/m.test(text)) return isCreature(cardData(db, host)) || cardData(db, host).typeLine.includes("Vehicle");
  if (/^Enchant creature/m.test(text)) return isCreature(cardData(db, host));
  if (/^Enchant land/m.test(text)) return isLand(cardData(db, host));
  return false;
}

/** Une Aura à enchanter avec une restriction particulière (le reste est lu par le compilateur). */
function auraSpell(spec: TargetSpec, summary: string): SpellScript {
  return {
    targets: [spec],
    summary,
    resolve: ({ state, item, targets }) => {
      const t = targets[0];
      const aura = item.iid ? state.cards[item.iid] : undefined;
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "card") return;
      aura.attachedTo = t.iid;
      log(state, `${aura.name} enchante ${state.cards[t.iid].name}.`);
    },
  };
}

const etbAura = (label: string, resolve: TriggeredAbility["resolve"], targets?: TargetSpec[]): TriggeredAbility => ({ label, event: "etb", condition: self, targets, resolve });
const hostHits = (label: string, resolve: TriggeredAbility["resolve"], playerOnly = true): TriggeredAbility => ({
  label,
  event: playerOnly ? "combatDamagePlayer" : "damage",
  condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo && (playerOnly || !!e.combat),
  resolve,
});

// ───────────────────────── Le commandant ─────────────────────────

defineCard("Light-Paws, Emperor's Voice", {
  complete: true,
  triggered: [
    {
      label: "Chercher une Aura et l'attacher à Light-Paws",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.controller === me.controller && !!c.wasCast && isAuraCard(db, c);
      },
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        const cast = event.iid ? state.cards[event.iid] : undefined;
        if (!me || !cast) return;
        const max = cardData(db, cast).cmc;
        const names = new Set(battlefieldOf(state, controller).filter((c) => isAuraCard(db, c)).map((c) => cardData(db, c).name));
        searchLibrary(db, state, controller, (card) => card.typeLine.includes("Aura") && card.cmc <= max && !names.has(card.name), {
          to: "battlefield",
          prompt: `Light-Paws : une Aura de valeur de mana ${max} ou moins (nom différent), attachée à Light-Paws`,
          then: { key: "lpAttach", data: { host: me.iid } },
        });
      },
    },
  ],
});
defineChoice("lpAttach", (db, state, player, answer, data) => {
  const host = alive(state, data.host as string);
  for (const iid of answer.iids ?? []) {
    const aura = state.cards[iid];
    if (!aura || aura.zone !== "battlefield") continue;
    if (host && auraCanEnchant(db, state, aura, host, player)) {
      aura.attachedTo = host.iid;
      log(state, `${aura.name} est attachée à ${host.name}.`);
    }
  }
});

// ───────────────────────── Auras ─────────────────────────

defineCard("All That Glitters", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par artefact ou enchantement",
      appliesTo: onHost,
      power: (db, state, me) => mine(state, me).filter((c) => isArtifact(cardData(db, c)) || isEnchantment(cardData(db, c))).length,
      toughness: (db, state, me) => mine(state, me).filter((c) => isArtifact(cardData(db, c)) || isEnchantment(cardData(db, c))).length,
    },
  ],
});

defineCard("Ethereal Armor", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par enchantement et l'initiative",
      appliesTo: onHost,
      power: (db, state, me) => mine(state, me).filter((c) => isEnchantment(cardData(db, c))).length,
      toughness: (db, state, me) => mine(state, me).filter((c) => isEnchantment(cardData(db, c))).length,
      keywords: ["First strike"],
    },
  ],
});

defineCard("Brilliant Wings", {
  complete: true,
  statics: [grant("Flying", "Hexproof")],
  triggered: [
    {
      label: "Payer {1} pour déplacer l'Aura",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.attachedTo && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller, source, event }) => {
        if (source && event.iid) askYesNo(state, controller, `Brilliant Wings : payer {1} pour l'attacher à ${state.cards[event.iid]?.name} ?`, "lpWings", { aura: source.iid, host: event.iid });
      },
    },
  ],
});
defineChoice("lpWings", (db, state, player, answer, data) => {
  const aura = alive(state, data.aura as string);
  const host = alive(state, data.host as string);
  if (!answer.yes || !aura || !host || !auraCanEnchant(db, state, aura, host, player) || !payGeneric(db, state, player, 1)) return;
  aura.attachedTo = host.iid;
  log(state, `${aura.name} est attachée à ${host.name}.`);
});

defineCard("Celestial Mantle", {
  complete: true,
  triggered: [
    hostHits("Doubler les points de vie de son contrôleur", ({ state, source }) => {
      const host = hostOf(state, source);
      if (!host) return;
      const p = state.players[host.controller];
      if (p.life > 0) gainLife(state, p.id, p.life);
    }),
  ],
});

defineCard("Chains of Custody", {
  complete: true,
  statics: [{ label: "Ward {2}", appliesTo: onHost, ward: 2 }],
  triggered: [
    etbAura(
      "Exiler un permanent non-terrain adverse",
      ({ state, source, targets }) => {
        const src = alive(state, source?.iid);
        const t = alive(state, targetCard(targets[0]));
        if (!src || !t) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && (ex.zone as string) === "exile") ex.exiledBy = src.iid;
      },
      [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain adverse" }],
    ),
  ],
});

defineCard("Ossification", {
  complete: true,
  spell: auraSpell(
    { kind: "permanentYouControl", label: "Cible : un terrain de base que tu contrôles", where: (state, db, iid) => isLand(cardData(db, state.cards[iid])) && cardData(db, state.cards[iid]).typeLine.includes("Basic") },
    "Aura (terrain de base)",
  ),
  triggered: [
    etbAura(
      "Exiler une créature ou un planeswalker adverse",
      ({ state, source, targets }) => {
        const src = alive(state, source?.iid);
        const t = alive(state, targetCard(targets[0]));
        if (!src || !t) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && (ex.zone as string) === "exile") ex.exiledBy = src.iid;
      },
      [{ kind: "creatureOrPlaneswalkerOpponent", label: "Cible : une créature ou un planeswalker adverse" }],
    ),
  ],
});

defineCard("Conviction", {
  complete: true,
  activated: [
    {
      label: "Renvoyer dans la main",
      cost: { mana: "{W}" },
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) moveCard(state, source!.iid, "hand");
      },
    },
  ],
});

defineCard("Daybreak Coronet", {
  complete: true,
  spell: auraSpell(
    { kind: "creature", label: "Cible : une créature avec une autre Aura", where: (state, db, iid) => attachedTo(state, iid).some((a) => isAuraCard(db, a)) },
    "Aura (créature enchantée par une autre Aura)",
  ),
});

defineCard("Entangler", { complete: true, statics: [grant("BlockAny")] });
defineCard("Hyena Umbra", { complete: true });
defineCard("Triclopean Sight", {
  complete: true,
  triggered: [
    etbAura("Dégager la créature enchantée", ({ state, source }) => {
      const host = hostOf(state, source);
      if (host) host.tapped = false;
    }),
  ],
});
defineCard("Military Discipline", {
  complete: true,
  triggered: [
    etbAura("Initiative jusqu'à la fin du tour", ({ state, source }) => {
      const host = hostOf(state, source);
      if (host) grantUntilEndOfTurn(state, host.iid, "First strike");
    }),
  ],
});
defineCard("Unquestioned Authority", {
  complete: true,
  statics: [grant("Protection from creatures")],
  triggered: [etbAura("Piocher une carte", ({ state, controller }) => void drawCards(state, controller, 1))],
});
defineCard("Twinblade Blessing", { complete: true, statics: [grant("Double strike")] });
defineCard("Mask of Law and Grace", { complete: true, statics: [grant("Protection from black and from red")] });
defineCard("Shield of Duty and Reason", { complete: true, statics: [grant("Protection from green and from blue")] });
defineCard("Solid Footing", { complete: true, statics: [grant("AssignsToughnessIfVigilant")] });

// Pariah et Saving Grace : la redirection des blessures est faite dans ops.ts (redirectDamage).
defineCard("Pariah", { complete: true });
defineCard("Saving Grace", {
  complete: true,
  triggered: [
    etbAura("Ce tour-ci, les blessures vont à la créature enchantée", ({ state, controller, source }) => {
      const host = hostOf(state, source);
      if (host) state.players[controller].grace = { turn: state.turn, iid: host.iid };
    }),
  ],
});

defineCard("Mantle of the Ancients", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par Aura et Équipement",
      appliesTo: onHost,
      power: (db, state, me) => attachedTo(state, me.attachedTo ?? "").filter((c) => isAuraCard(db, c) || isEquipmentCard(db, c)).length,
      toughness: (db, state, me) => attachedTo(state, me.attachedTo ?? "").filter((c) => isAuraCard(db, c) || isEquipmentCard(db, c)).length,
    },
  ],
  triggered: [
    etbAura("Ramener des Auras et des Équipements de ton cimetière", ({ db, state, controller, source }) => {
      const host = hostOf(state, source);
      if (!host) return;
      const options = state.players[controller].graveyard.filter((i) => {
        const c = state.cards[i];
        return isEquipmentCard(db, c) || (isAuraCard(db, c) && auraCanEnchant(db, state, c, host, controller));
      });
      if (options.length) choose(state, controller, "Mantle of the Ancients : quelles Auras et quels Équipements ramener ?", options, 0, options.length, "lpMantle", { host: host.iid });
    }),
  ],
});
defineChoice("lpMantle", (db, state, player, answer, data) => {
  const host = alive(state, data.host as string);
  if (!host) return;
  for (const iid of answer.iids ?? []) {
    const c = state.cards[iid];
    if (!c || c.zone !== "graveyard") continue;
    if (isAuraCard(db, c) && !auraCanEnchant(db, state, c, host, player)) continue;
    moveCard(state, iid, "battlefield");
    state.cards[iid].attachedTo = host.iid;
    log(state, `${state.cards[iid].name} revient, attaché à ${host.name}.`);
  }
});

// Swift Reconfiguration : la créature devient un Véhicule (stateBased.ts : vehicle), équipage 5.
const reconfiguredCrew: ActivatedAbility = {
  label: "Équipage 5 (engager des créatures de force totale 5 ou plus)",
  cost: { tapCreatures: { n: 1, label: "une créature de force 5 ou plus", filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= 5 } },
  resolve: ({ db, state, source }) => {
    if (source?.zone !== "battlefield") return;
    const printed = cardData(db, { ...source, vehicle: false, animated: undefined });
    source.animated = { power: parseInt(printed.power ?? "0", 10) || 0, toughness: parseInt(printed.toughness ?? "0", 10) || 0, type: "Vehicle", keywords: [], artifact: true };
    log(state, `${source.name} est piloté jusqu'à la fin du tour.`);
  },
};
defineCard("Swift Reconfiguration", {
  complete: true,
  spell: auraSpell(
    { kind: "permanent", label: "Cible : une créature ou un Véhicule", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) || cardData(db, state.cards[iid]).typeLine.includes("Vehicle") },
    "Aura (créature ou Véhicule)",
  ),
  hostEffect: { vehicle: true },
  statics: [{ label: "Équipage 5", appliesTo: onHost, activated: [reconfiguredCrew] }],
});

// ───────────────────────── Équipements ─────────────────────────

const attachedHost = (state: GameState, source: CardInstance | undefined) => alive(state, source?.attachedTo);
const jitteUse = (label: string, targets: TargetSpec[], resolve: ActivatedAbility["resolve"]): ActivatedAbility => ({ label: `Retirer une charge : ${label}`, cost: { removeCounters: { kind: "charge", n: 1 } }, targets, resolve });
defineCard("Lost Jitte", {
  complete: true,
  triggered: [hostHits("Un marqueur charge", ({ state, source }) => void (alive(state, source?.iid) && addCounters(state, source!.iid, "charge", 1)), false)],
  activated: [
    jitteUse("dégager un terrain", [{ kind: "land", label: "Cible : un terrain" }], ({ state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t) t.tapped = false;
    }),
    jitteUse("une créature ne peut pas bloquer", [{ kind: "creature", label: "Cible : une créature" }], ({ state, targets }) => {
      const t = targetCard(targets[0]);
      if (t) grantUntilEndOfTurn(state, t, "CantBlock");
    }),
    jitteUse("marqueur +1/+1 sur la créature équipée", [], ({ state, source }) => {
      const host = attachedHost(state, source);
      if (host) addCounters(state, host.iid, "+1/+1", 1);
    }),
  ],
});

defineCard("Mask of Memory", {
  complete: true,
  triggered: [
    hostHits("Piocher deux cartes, puis en défausser une", ({ state, controller }) => askYesNo(state, controller, "Mask of Memory : piocher deux cartes puis en défausser une ?", "lpMemory", {})),
  ],
});
defineChoice("lpMemory", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 2);
  const hand = state.players[player].hand;
  if (hand.length) ask(state, { kind: "discard", player, count: 1 } as never);
});

defineCard("Robe of Stars", {
  complete: true,
  activated: [
    {
      label: "Projection astrale : la créature équipée passe hors phase",
      cost: { mana: "{1}{W}" },
      resolve: ({ state, source }) => {
        const host = attachedHost(state, source);
        if (host) phaseOut(state, host.controller, [host.iid, ...attachedTo(state, host.iid).map((c) => c.iid)]);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Weathered Wayfarer", {
  complete: true,
  activated: [
    {
      label: "Chercher un terrain",
      cost: { mana: "{W}", tap: true },
      restriction: (db, state, inst) => {
        const lands = (p: number) => battlefieldOf(state, p).filter((c) => isLand(cardData(db, c))).length;
        return state.players.some((p) => !p.lost && isOpponent(state, inst.controller, p.id) && lands(p.id) > lands(inst.controller)) ? null : "Aucun adversaire ne contrôle plus de terrains que toi.";
      },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Land"), { to: "hand", reveal: true, prompt: "Weathered Wayfarer : une carte de terrain" }),
    },
  ],
});

/** « Ne se déclenche qu'une fois par tour ». */
function firstThisTurn(state: GameState, me: CardInstance, key: string): boolean {
  if (me.activations[key] === state.turn) return false;
  me.activations[key] = state.turn;
  return true;
}

defineCard("Deep Gnome Terramancer", {
  complete: true,
  triggered: [
    {
      label: "Chercher une plaine (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || !isLand(cardData(db, c)) || !isOpponent(state, me.controller, c.controller)) return false;
        if (state.events.some((x) => x.kind === "landPlayed" && x.iid === c.iid)) return false;
        return firstThisTurn(state, me, "gnome");
      },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Plains"), { to: "battlefield", tapped: true, prompt: "Deep Gnome Terramancer : une plaine, engagée" }),
    },
  ],
});

defineCard("Tataru Taru", {
  complete: true,
  triggered: [
    {
      label: "Tu pioches, l'adversaire ciblé peut piocher",
      event: "etb",
      condition: self,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        drawCards(state, controller, 1);
        const t = targets[0];
        if (t?.kind === "player") askYesNo(state, t.player, `Tataru Taru : ${playerName(state, controller)} te laisse piocher une carte. Piocher ?`, "lpTataruDraw", {});
      },
    },
    {
      label: "Un Trésor engagé (une fois par tour)",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && state.activePlayer !== e.player && firstThisTurn(state, me, "tataru"),
      resolve: ({ state, controller }) => createTreasures(state, controller, 1, true),
    },
  ],
});
defineChoice("lpTataruDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

const SOLDIER = tokenDef("Human Soldier", "Token Creature — Human Soldier", 1, 1, ["W"]);
defineCard("The Queen of Dale", {
  complete: true,
  triggered: [
    {
      label: "Recruter",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || e.player === undefined || !isOpponent(state, me.controller, e.player) || isCreature(cardData(db, c))) return false;
        return state.players[e.player].noncreatureCast?.turn === state.turn && state.players[e.player].noncreatureCast?.n === 1;
      },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        if (state.players[controller].hand.length) choose(state, controller, "Recruter : défausse une carte", state.players[controller].hand, 1, 1, "lpRecruit");
      },
    },
  ],
});
defineChoice("lpRecruit", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  const nonland = !isLand(cardData(db, state.cards[iid]));
  state.events.push({ kind: "discard", iid, player } as never);
  moveCard(state, iid, "graveyard");
  if (nonland) createToken(state, player, SOLDIER);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Flagstones of Trokair", {
  complete: true,
  triggered: [
    {
      label: "Chercher une plaine",
      event: "leaves",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "graveyard",
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Plains"), { to: "battlefield", tapped: true, prompt: "Flagstones of Trokair : une plaine, engagée" }),
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Open the Armory", {
  targets: [],
  summary: "Chercher une Aura ou un Équipement.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Aura") || c.typeLine.includes("Equipment"), { to: "hand", reveal: true, prompt: "Open the Armory : une Aura ou un Équipement" }),
});

spell("Blacksmith's Skill", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Défense contre les maléfices et indestructible ; +2/+2 si créature-artefact.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    grantUntilEndOfTurn(state, t.iid, "Hexproof", "Indestructible");
    const card = cardData(db, t);
    if (isArtifact(card) && isCreature(card)) {
      t.boost[0] += 2;
      t.boost[1] += 2;
    }
  },
});

spell("Rebuff the Wicked", {
  targets: [
    {
      kind: "spell",
      label: "Cible : un sort qui cible un de tes permanents",
      where: (state, _db, iid, sourceIid) => {
        const me = sourceIid ? state.cards[sourceIid]?.controller : undefined;
        const item = state.stack.find((s) => s.iid === iid && !s.ability);
        return !!item && item.targets.some((t) => t.kind === "card" && state.cards[t.iid]?.zone === "battlefield" && state.cards[t.iid].controller === me);
      },
    },
  ],
  summary: "Contrecarre un sort qui cible un de tes permanents.",
  resolve: ({ db, state, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (item) counterItem(db, state, item);
  },
});

const dismiss = (players: boolean): SpellScript["resolve"] => ({ db, state, targets }) => {
  const t = targets[0];
  const withAttached = (iids: string[]) => iids.flatMap((i) => [i, ...attachedTo(state, i).map((c) => c.iid)]);
  if (players && t?.kind === "player") phaseOut(state, t.player, withAttached(battlefieldOf(state, t.player).filter((c) => isCreature(cardData(db, c))).map((c) => c.iid)));
  else if (!players) {
    const c = alive(state, targetCard(t));
    if (c) phaseOut(state, c.controller, withAttached([c.iid]));
  }
};
spell("Galadriel's Dismissal", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Une créature passe hors phase ; avec le kick, toutes les créatures d'un joueur.",
  resolve: dismiss(false),
  alt: [{ key: "kicked", label: "Avec kick {2}{W} : les créatures d'un joueur", cost: "{2}{W}{W}", targets: [{ kind: "player", label: "Cible : un joueur" }], resolve: dismiss(true) }],
});

const WRATH = chosenTargets({ key: "lpWrathTarget", name: "Avatar's Wrath", spec: { kind: "creature", label: "Cible : une créature" }, count: () => ({ min: 0, max: 1 }), label: () => "jusqu'à une créature épargnée" });
spell("Avatar's Wrath", {
  targets: [],
  ...WRATH,
  summary: "Choisis jusqu'à une créature ciblée : toutes les autres sont soulevées (exilées, relançables pour {2}).",
  resolve: ({ db, state, controller, item }) => {
    const keep = legalTargets(db, state, controller, item, WRATH.anyTargets)[0];
    for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) p.handOnly = nextTurnNumberOf(state, controller);
    if (item.iid && state.cards[item.iid]) moveCard(state, item.iid, "exile");
    for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) {
      if (iid === keep || state.cards[iid]?.zone !== "battlefield") continue;
      moveCard(state, iid, "exile");
      const c = state.cards[iid] as CardInstance | undefined;
      if (c && c.zone === ("exile" as string)) c.playable = { player: c.owner, cost: "{2}" };
    }
  },
});
