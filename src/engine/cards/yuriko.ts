// Cartes du deck yuriko (bracket 3, Archidekt) : « Yuriko, the Tiger's Shadow » (ninjas, ninjutsu).
// Ninjutsu : capacité activée depuis la main (et la zone de commandement pour Yuriko) dont le coût renvoie en main
// un attaquant non bloqué ; la créature arrive engagée et attaquant le même joueur ou planeswalker.
import type { GameEvent } from "../cardScripts.ts";
import type { CardDb } from "../../shared/cards.ts";
import {
  defineCard, defineChoice, defineEmblemStatic, scriptFor,
  type ActivatedAbility, type AltCost, type SpellScript, type TriggeredAbility,
} from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isInstant, isLand } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo, counterItem, offerNewTargets } from "../game.ts";
import { addCounters, drawCards, lifeLostThisTurn, log, loseLife, moveCard, payLife, playerName, shuffle } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { copyTokens } from "./lib/actions.ts";
import { syncKaito } from "../game/stateBased.ts";
import { alive, choose, createTreasures, self, spell, targetCard } from "./lib/base.ts";
import { counterUnlessPays, enterAsCopy, targetSpellItem } from "./lib/common.ts";
import { putOnto } from "./lib/keywords.ts";
import { orderCards, scry } from "./lib/library.ts";
import { changeTarget } from "./lib/stack.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

// ───────────────────────── Aides ─────────────────────────

const opponentsOf = (state: GameState, me: number) => state.players.filter((p) => !p.lost && isOpponent(state, me, p.id));
const isNinja = (db: CardDb, state: GameState, c: CardInstance) => isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Ninja");
const isBlue = (db: CardDb, c: CardInstance) => cardData(db, c).colors.includes("U");
const isBlack = (db: CardDb, c: CardInstance) => cardData(db, c).colors.includes("B");

function discardChosen(state: GameState, player: number, n: number, who: string) {
  const hand = [...state.players[player].hand];
  const k = Math.min(n, hand.length);
  if (k) choose(state, player, `${who} : défausse ${k} carte(s).`, hand, k, k, "yurDiscard");
}
defineChoice("yurDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});

// ───────────────────────── Ninjutsu ─────────────────────────

const NINJA_STEPS = ["declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"];

/** Attaquant non bloqué (les bloqueurs ayant été déclarés). */
function unblocked(state: GameState, c: CardInstance): boolean {
  const combat = state.combat;
  return !!combat && !state.pending && NINJA_STEPS.includes(state.step) && combat.attacks.some((a) => a.attacker === c.iid) && !combat.blocks.some((b) => b.attacker === c.iid);
}

/** Silver-Fur Master : les capacités de ninjutsu coûtent {1} de moins (la part générique seulement). */
function ninjutsuCost(state: GameState, player: number, cost: string): string {
  let less = battlefieldOf(state, player).filter((c) => c.name === "Silver-Fur Master" && !c.suppressed).length;
  return cost.replace(/\{(\d+)\}/, (_m, n: string) => {
    const left = Math.max(0, Number(n) - less);
    less = 0;
    return left ? `{${left}}` : "";
  });
}

/** Les cartes dont l'arrivée en copie est écrite dans leur sort (Sakashima's Student) : on la rejoue à l'arrivée par ninjutsu. */
function ninjutsu(mana: string, zone: "hand" | "command" = "hand"): ActivatedAbility {
  const cost = { mana, sacrifice: { n: 1, label: "un attaquant non bloqué à renvoyer en main", toHand: true, filter: (_db: CardDb, state: GameState, c: CardInstance) => unblocked(state, c) } };
  return {
    label: `${zone === "command" ? "Ninjutsu de commandant" : "Ninjutsu"} ${mana}`,
    zone,
    cost,
    costFor: (_db, state, inst) => ({ ...cost, mana: ninjutsuCost(state, inst.owner, mana) }),
    resolve: ({ db, state, controller, source, item }) => {
      if (!source || state.cards[source.iid]?.zone !== zone) return;
      const spot = item.data?.ninja as { defender: number; planeswalker?: string } | undefined;
      putOnto(db, state, source.iid, controller);
      const inst = state.cards[source.iid];
      if (inst.zone !== "battlefield") return;
      inst.tapped = true;
      if (zone === "hand") inst.ninjaTurn = state.turn;
      syncKaito(state);
      if (state.combat && spot && !state.players[spot.defender]?.lost && isCreature(cardData(db, inst))) {
        state.combat.attacks.push({ attacker: inst.iid, defender: spot.defender, ...(spot.planeswalker ? { planeswalker: spot.planeswalker } : {}) });
      }
      log(state, `${inst.name} arrive par ninjutsu, engagé et attaquant.`);
      const script = scriptFor(db, cardData(db, inst));
      if (script.spell) script.spell.resolve({ db, state, controller, source: inst, targets: [], x: 0, item: { ...item, iid: inst.iid } });
    },
  };
}

const ninja = (name: string, cost: string, triggered: TriggeredAbility[] = [], extra: Parameters<typeof defineCard>[1] = {}) =>
  defineCard(name, { complete: true, activated: [ninjutsu(cost)], triggered, ...extra });

const combatDamage = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({
  label,
  event: "combatDamagePlayer",
  condition: (_db, _state, me, e) => e.iid === me.iid,
  resolve,
});

/** « Chaque fois qu'un Ninja que vous contrôlez inflige des blessures de combat à un joueur » */
const ninjaHits = (label: string, resolve: TriggeredAbility["resolve"]): TriggeredAbility => ({
  label,
  event: "combatDamagePlayer",
  condition: (db, state, me, e) => {
    const c = e.iid ? state.cards[e.iid] : undefined;
    return !!c && c.controller === me.controller && isNinja(db, state, c);
  },
  resolve,
});

defineCard("Yuriko, the Tiger's Shadow", {
  complete: true,
  activated: [ninjutsu("{U}{B}"), ninjutsu("{U}{B}", "command")],
  triggered: [
    ninjaHits("Un de tes Ninjas touche : révéler la carte du dessus, la prendre, chaque adversaire perd sa valeur de mana", ({ db, state, controller }) => {
      const top = state.players[controller].library[0];
      if (!top) return;
      const card = cardData(db, state.cards[top]);
      const n = card.cmc ?? 0;
      moveCard(state, top, "hand");
      log(state, `Yuriko : ${playerName(state, controller)} révèle ${card.name} (valeur de mana ${n}).`);
      if (n) for (const p of opponentsOf(state, controller)) loseLife(state, p.id, n);
    }),
  ],
});

ninja("Ingenious Infiltrator", "{U}{B}", [ninjaHits("Un de tes Ninjas touche : piocher une carte", ({ state, controller }) => drawCards(state, controller, 1))]);

ninja("Ninja of the Deep Hours", "{1}{U}", [
  combatDamage("Blessures à un joueur : piocher une carte (facultatif)", ({ state, controller }) => askYesNo(state, controller, "Ninja of the Deep Hours : piocher une carte ?", "yurDraw", {})),
]);
defineChoice("yurDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

ninja("Moon-Circuit Hacker", "{U}", [
  combatDamage("Blessures à un joueur : piocher, puis défausser sauf si arrivée ce tour (facultatif)", ({ state, controller, source }) =>
    askYesNo(state, controller, "Moon-Circuit Hacker : piocher une carte ?", "yurHacker", { fresh: source?.enteredTurn === state.turn })),
]);
defineChoice("yurHacker", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  drawCards(state, player, 1);
  if (!data.fresh) discardChosen(state, player, 1, "Moon-Circuit Hacker");
});

ninja("Mistblade Shinobi", "{U}", [
  {
    ...combatDamage("Blessures à un joueur : renvoyer une de ses créatures en main (facultatif)", viaChoice("yurBounce")),
    anyTargets: {
      spec: { kind: "creature", label: "Cible : une créature de ce joueur" },
      specFor: (item) => ({ kind: "creature", label: "Cible : une créature de ce joueur", where: (s, _d, iid) => s.cards[iid].controller === (item.data?.event as GameEvent | undefined)?.player }),
      prompt: "Mistblade Shinobi : renvoyer quelle créature dans la main de son propriétaire (ou aucune) ?",
      max: 1,
    },
  },
]);
defineChoice("yurBounce", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  log(state, `${c.name} revient dans la main de son propriétaire.`);
  moveCard(state, c.iid, "hand");
});

ninja("Prosperous Thief", "{1}{U}", [
  {
    label: "Tes Ninjas ou Gredins touchent : un Trésor",
    event: "combatDamagePlayer",
    condition: (db, state, me, e) => {
      const c = e.iid ? state.cards[e.iid] : undefined;
      if (!c || c.controller !== me.controller || !(hasCreatureType(db, state, c, "Ninja") || hasCreatureType(db, state, c, "Rogue"))) return false;
      // « Une ou plusieurs » : une seule fois par joueur blessé et par étape de blessures.
      const key = `thief:${state.turn}:${state.step}:${e.player}`;
      if (me.activations[key]) return false;
      me.activations[key] = 1;
      return true;
    },
    resolve: ({ state, controller }) => createTreasures(state, controller, 1),
  },
]);

ninja("Silver-Fur Master", "{U}{B}", [], {
  statics: [
    {
      label: "Tes autres Ninjas et Gredins ont +1/+1",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && (hasCreatureType(db, state, o, "Ninja") || hasCreatureType(db, state, o, "Rogue")),
      power: 1,
      toughness: 1,
    },
  ],
});

ninja("Skullsnatcher", "{B}", [
  {
    ...combatDamage("Blessures à un joueur : exiler jusqu'à deux cartes de son cimetière", viaChoice("yurSnatch")),
    anyTargets: {
      spec: { kind: "graveyardCard", label: "Cible : une carte du cimetière de ce joueur" },
      specFor: (item) => ({ kind: "graveyardCard", label: "Cible : une carte du cimetière de ce joueur", where: (s, _d, iid) => s.cards[iid].owner === (item.data?.event as GameEvent | undefined)?.player }),
      prompt: "Skullsnatcher : exiler jusqu'à deux cartes de son cimetière.",
      max: 2,
    },
  },
]);
defineChoice("yurSnatch", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "exile");
});

// Sakashima's Student : arrive en copie d'une créature, qui est un Ninja en plus.
ninja("Sakashima's Student", "{1}{U}", [], {
  spell: enterAsCopy("Sakashima's Student", {
    filter: () => true,
    prompt: "Sakashima's Student : arriver en copie de quelle créature ?",
    summary: "Peut arriver en copie d'une créature (c'est un Ninja en plus).",
    modify: (card) => {
      if (!/\bNinja\b/.test(card.typeLine)) card.typeLine = card.typeLine.includes("—") ? `${card.typeLine} Ninja` : `${card.typeLine} — Ninja`;
    },
  }),
});

ninja(
  "Thousand-Faced Shadow",
  "{2}{U}{U}",
  [
    {
      label: "Arrivée depuis la main en attaquant : jeton copie d'un autre attaquant",
      event: "etb",
      condition: (_db, state, me, e) => e.iid === me.iid && me.ninjaTurn === state.turn && !!state.combat?.attacks.some((a) => a.attacker === me.iid),
      targets: [{ kind: "creature", label: "Cible : une autre créature attaquante", where: (state, _db, iid, source) => iid !== source && !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ db, state, controller, targets, source }) => {
        const model = alive(state, targetCard(targets[0]));
        if (!model || !state.combat) return;
        const ids = copyTokens(db, state, controller, model, 1);
        const defenders = opponentsOf(state, controller).map((p) => p.id);
        const mine = state.combat.attacks.find((a) => a.attacker === source?.iid)?.defender ?? defenders[0];
        for (const iid of ids) state.cards[iid].tapped = true;
        if (defenders.length > 1) ask(state, { kind: "chooseMode", player: controller, prompt: "Le jeton arrive engagé et attaquant : qui attaquer ?", modes: [mine, ...defenders.filter((d) => d !== mine)].map((d) => playerName(state, d)), key: "yurShadow", data: { ids, order: [mine, ...defenders.filter((d) => d !== mine)] } });
        else if (mine !== undefined) for (const iid of ids) state.combat.attacks.push({ attacker: iid, defender: mine });
      },
    },
  ],
);
defineChoice("yurShadow", (_db, state, _p, answer, data) => {
  const defender = (data.order as number[])[answer.mode ?? 0];
  for (const iid of data.ids as string[]) if (alive(state, iid) && state.combat) state.combat.attacks.push({ attacker: iid, defender });
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Satoru, the Infiltrator", {
  complete: true, // la menace est lue dans les mots-clés
  triggered: [
    {
      label: "Des créatures arrivent sans avoir été lancées (ou sans mana) : piocher une carte",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || (c.iid !== me.iid && (c.controller !== me.controller || c.isToken || !isCreature(cardData(db, c))))) return false;
        if (c.castFrom && Object.values(c.manaSpent ?? {}).some((n) => (n ?? 0) > 0)) return false;
        const key = `satoru:${state.turn}:${state.step}:${state.stack.length}:${state.nextId}`;
        if (me.activations[key]) return false;
        me.activations[key] = 1;
        return true;
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Dimir Infiltrator", {
  complete: true,
  statics: [{ label: "Ne peut pas être bloqué", appliesTo: (_db, _s, me, o) => o.iid === me.iid, keywords: ["Unblockable"] }],
  activated: [
    {
      label: "Transmutation {1}{U}{B}",
      zone: "hand",
      sorcery: true,
      cost: { mana: "{1}{U}{B}", discardSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.cmc === 2, { to: "hand", reveal: true, prompt: "Transmutation : une carte de valeur de mana 2" }),
    },
  ],
});

defineCard("Fourth Bridge Prowler", {
  complete: true,
  triggered: [
    {
      label: "Arrivée : -1/-1 à une créature (facultatif)",
      event: "etb",
      condition: self,
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Fourth Bridge Prowler : quelle créature reçoit -1/-1 (ou aucune) ?", max: 1 },
      resolve: viaChoice("yurProwler"),
    },
  ],
});
defineChoice("yurProwler", (_db, state, _p, answer) => {
  if (answer.iids?.[0]) pump(state, answer.iids[0], -1, -1);
});

defineCard("Ingenious Prodigy", {
  complete: true, // la discrétion (skulk) est lue dans les mots-clés
  etb: { counters: (_db, _s, _i, x) => x },
  triggered: [
    {
      label: "Ton entretien : retirer un marqueur +1/+1 pour piocher (facultatif)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters["+1/+1"] ?? 0) > 0,
      resolve: ({ state, controller, source }) => askYesNo(state, controller, "Ingenious Prodigy : retirer un marqueur +1/+1 et piocher ?", "yurProdigy", { iid: source?.iid }),
    },
  ],
});
defineChoice("yurProdigy", (_db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!answer.yes || !c || !(c.counters["+1/+1"] > 0)) return;
  addCounters(state, c.iid, "+1/+1", -1, true);
  drawCards(state, player, 1);
});

defineCard("Mothdust Changeling", {
  complete: true, // changelin : mot-clé de la carte
  activated: [
    {
      label: "Engager une créature : vol jusqu'à la fin du tour",
      cost: { tapCreatures: { n: 1, label: "une créature dégagée", filter: (db, _s, c) => isCreature(cardData(db, c)) } },
      resolve: ({ state, source }) => {
        if (source) grantUntilEndOfTurn(state, source.iid, "Flying");
      },
    },
  ],
});

defineCard("Street Wraith", {
  complete: true, // traversée des marais : mot-clé de la carte
  activated: [
    {
      label: "Recyclage : payer 2 PV",
      zone: "hand",
      cost: { life: 2, discardSelf: true },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Shadow of Mortality", {
  complete: true,
  selfReduction: (_db, state, player) => Math.max(0, (state.players[player].startLife ?? 40) - state.players[player].life),
});

const partner = (state: GameState, me: CardInstance) => {
  const p = alive(state, me.pairedWith);
  return p && p.pairedWith === me.iid && p.controller === me.controller ? p : null;
};
defineCard("Wingcrafter", {
  complete: true,
  triggered: [
    {
      label: "Appariement",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !partner(state, me) && !!c && (c.iid === me.iid || (c.controller === me.controller && isCreature(cardData(db, c)) && !partner(state, c)));
      },
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me || partner(state, me)) return;
        const options = event.iid === me.iid ? battlefieldOf(state, controller).filter((c) => c.iid !== me.iid && isCreature(cardData(db, c)) && !partner(state, c)).map((c) => c.iid) : [event.iid!];
        choose(state, controller, "Appariement : apparier Wingcrafter avec quelle créature (ou aucune) ?", options, 0, 1, "yurSoulbond", { iid: me.iid });
      },
    },
  ],
  statics: [
    {
      label: "Apparié : les deux créatures ont le vol",
      appliesTo: (_db, state, me, o) => {
        const p = partner(state, me);
        return !!p && (o.iid === me.iid || o.iid === p.iid);
      },
      keywords: ["Flying"],
    },
  ],
});
defineChoice("yurSoulbond", (_db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const other = alive(state, answer.iids?.[0]);
  if (!me || !other) return;
  me.pairedWith = other.iid;
  other.pairedWith = me.iid;
  log(state, `${me.name} est apparié avec ${other.name}.`);
});

// ───────────────────────── Kaito ─────────────────────────

defineEmblemStatic("yurKaito", {
  appliesTo: (db, state, player, o) => o.controller === player && isNinja(db, state, o),
  power: 1,
  toughness: 1,
});

defineCard("Kaito, Bane of Nightmares", {
  complete: true,
  activated: [
    ninjutsu("{1}{U}{B}"),
    {
      label: "+1 : emblème « tes Ninjas ont +1/+1 »",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => void (state.players[controller].emblems ??= []).push("yurKaito"),
    },
    {
      label: "0 : surveillance 2, puis piocher par adversaire ayant perdu des PV ce tour",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 2);
        if (top.length) choose(state, controller, "Surveillance 2 : choisis les cartes à mettre au cimetière (les autres restent dessus).", top, 0, top.length, "yurKaitoLook", { top });
      },
    },
    {
      label: "−2 : engager une créature et lui mettre deux marqueurs d'étourdissement",
      cost: { loyalty: -2 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        c.tapped = true;
        addCounters(state, c.iid, "stun", 2, true);
      },
    },
  ],
});
defineChoice("yurKaitoLook", (_db, state, player, answer, data) => {
  const gone = answer.iids ?? [];
  for (const iid of gone) moveCard(state, iid, "graveyard");
  const draw = opponentsOf(state, player).filter((p) => lifeLostThisTurn(state, p.id) > 0).length;
  orderCards(state, player, (data.top as string[]).filter((i) => !gone.includes(i)), "top", { draw });
});

// ───────────────────────── Auras, artefacts, enchantements ─────────────────────────

defineCard("Aqueous Form", {
  complete: true,
  statics: [{ label: "La créature enchantée ne peut pas être bloquée", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Unblockable"] }],
  triggered: [
    {
      label: "La créature enchantée attaque : regard 1",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ state, controller }) => scry(state, controller, 1),
    },
  ],
});

defineCard("Smoke Shroud", {
  complete: true,
  triggered: [
    {
      label: "Un Ninja arrive : revenir du cimetière attaché à lui (facultatif)",
      event: "etb",
      fromGraveyard: true,
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return me.zone === "graveyard" && !!c && c.controller === me.owner && isNinja(db, state, c);
      },
      resolve: ({ state, controller, source, event }) => {
        if (source) askYesNo(state, controller, "Smoke Shroud : la renvoyer sur le champ de bataille attachée à ce Ninja ?", "yurShroud", { iid: source.iid, host: event.iid });
      },
    },
  ],
});
defineChoice("yurShroud", (db, state, player, answer, data) => {
  const me = state.cards[data.iid as string];
  const host = alive(state, data.host as string);
  if (!answer.yes || !me || me.zone !== "graveyard" || !host) return;
  putOnto(db, state, me.iid, player);
  state.cards[me.iid].attachedTo = host.iid;
});

defineCard("Cursed Totem", { complete: true }); // géré par le moteur (game/lands.ts, linvalaLocked)
defineCard("Weathered Runestone", { complete: true }); // géré par le moteur (ops.ts moveCard, game/costs.ts)

defineCard("Leyline of Transformation", { complete: true, etb: { chooseType: true } }); // types : characteristics.ts

// ───────────────────────── Éphémères et rituels ─────────────────────────

const ANY_SPELL: TargetSpec = { kind: "spell", label: "Cible : un sort" };
const topOfStack = (state: GameState, iid: string) => state.stack.find((s) => s.iid === iid && !s.ability);

const counter = (db: CardDb, state: GameState, t: Target | undefined) => {
  const item = targetSpellItem(state, t);
  if (item) counterItem(db, state, item);
};

/** Coût alternatif d'un sort (sans mana, avec un coût en permanents ou en cartes). */
function free(key: string, label: string, s: SpellScript, additional: AltCost["additional"], extra: Partial<AltCost> = {}): AltCost {
  return { key, label, cost: "", targets: s.targets, resolve: s.resolve, instant: true, additional, ...extra };
}

spell("Dark Ritual", { targets: [], summary: "Ajoute {B}{B}{B}.", resolve: ({ state, controller }) => void (state.players[controller].manaPool.B += 3) });

spell("Abjure", {
  targets: [ANY_SPELL],
  summary: "Coût : sacrifier un permanent bleu. Contrecarre un sort.",
  additional: { label: "un permanent bleu à sacrifier", zone: "battlefield", filter: (db, _s, c) => isBlue(db, c) },
  resolve: ({ db, state, targets }) => counter(db, state, targets[0]),
});

spell("Dispel", {
  targets: [{ kind: "spell", label: "Cible : un sort d'éphémère", where: (state, db, iid) => isInstant(cardData(db, state.cards[iid])) }],
  summary: "Contrecarre un éphémère.",
  resolve: ({ db, state, targets }) => counter(db, state, targets[0]),
});

const flare: SpellScript = { targets: [ANY_SPELL], summary: "Contrecarre un sort.", resolve: ({ db, state, targets }) => counter(db, state, targets[0]) };
spell("Flare of Denial", {
  ...flare,
  alt: [free("flare", "Sacrifier une créature bleue non-jeton au lieu du coût de mana", flare, { label: "une créature bleue non-jeton à sacrifier", zone: "battlefield", filter: (db, _s, c) => !c.isToken && isCreature(cardData(db, c)) && isBlue(db, c) })],
});

const malice: SpellScript = {
  targets: [],
  summary: "Chaque adversaire sacrifie sa créature ou son planeswalker de plus grande valeur de mana.",
  resolve: ({ db, state, controller }) => {
    for (const p of opponentsOf(state, controller)) {
      const all = battlefieldOf(state, p.id).filter((c) => /Creature|Planeswalker/.test(cardData(db, c).typeLine.split(" // ")[0]));
      if (!all.length) continue;
      const max = Math.max(...all.map((c) => cardData(db, c).cmc));
      const options = all.filter((c) => cardData(db, c).cmc === max).map((c) => c.iid);
      choose(state, p.id, "Flare of Malice : choisis ce que tu sacrifies.", options, 1, 1, "yurSacrifice");
    }
  },
};
defineChoice("yurSacrifice", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  log(state, `${playerName(state, player)} sacrifie ${c.name}.`);
  state.events.push({ kind: "sacrificed", iid: c.iid, player, snapshot: structuredClone(c) });
  moveCard(state, c.iid, "graveyard");
});
spell("Flare of Malice", {
  ...malice,
  alt: [free("flare", "Sacrifier une créature noire non-jeton au lieu du coût de mana", malice, { label: "une créature noire non-jeton à sacrifier", zone: "battlefield", filter: (db, _s, c) => !c.isToken && isCreature(cardData(db, c)) && isBlack(db, c) })],
});

const gush: SpellScript = { targets: [], summary: "Pioche deux cartes.", resolve: ({ state, controller }) => drawCards(state, controller, 2) };
spell("Gush", {
  ...gush,
  alt: [free("islands", "Renvoyer deux Îles en main au lieu du coût de mana", gush, { label: "deux Îles à renvoyer en main", zone: "battlefield", toHand: true, count: 2, filter: (db, _s, c) => isLand(cardData(db, c)) && /\bIsland\b/.test(cardData(db, c).typeLine) })],
});

const dispute: SpellScript = {
  targets: [ANY_SPELL],
  summary: "Contrecarre un sort à moins que son contrôleur paie {3}.",
  resolve: ({ state, targets }) => counterUnlessPays(state, targetSpellItem(state, targets[0]), "{3}", "Mystical Dispute"),
};
spell("Mystical Dispute", {
  ...dispute,
  alt: [{ key: "blue", label: "Cible un sort bleu : {U}", cost: "{U}", instant: true, resolve: dispute.resolve, targets: [{ kind: "spell", label: "Cible : un sort bleu", where: (state, db, iid) => isBlue(db, state.cards[iid]) }] }],
});

const commandeer: SpellScript = {
  targets: [{ kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
  summary: "Prends le contrôle d'un sort non-créature ; tu peux choisir de nouvelles cibles.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (!item) return;
    item.controller = controller;
    const card = item.iid ? state.cards[item.iid] : undefined;
    if (card) card.controller = controller;
    log(state, `${playerName(state, controller)} prend le contrôle de ${item.name}.`);
    offerNewTargets(db, state, controller, [item.id]);
  },
};
spell("Commandeer", {
  ...commandeer,
  alt: [free("blue", "Exiler deux cartes bleues de ta main au lieu du coût de mana", commandeer, { label: "deux cartes bleues à exiler de ta main", zone: "hand", count: 2, filter: (db, _s, c, me) => c.iid !== me.iid && isBlue(db, c) })],
});

const misdirect: SpellScript = {
  targets: [{ kind: "spell", label: "Cible : un sort avec une seule cible", where: (state, _db, iid) => topOfStack(state, iid)?.targets.length === 1 }],
  summary: "Change la cible d'un sort qui n'en a qu'une.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (item) changeTarget(db, state, controller, item);
  },
};
spell("Misdirection", {
  ...misdirect,
  alt: [free("blue", "Exiler une carte bleue de ta main au lieu du coût de mana", misdirect, { label: "une carte bleue à exiler de ta main", zone: "hand", filter: (db, _s, c, me) => c.iid !== me.iid && isBlue(db, c) })],
});

const COUNTER_TARGET = (label: string): TargetSpec => ({ kind: "creature", label });
const contagion: SpellScript = {
  targets: [COUNTER_TARGET("Cible : première créature (marqueur -2/-1)"), COUNTER_TARGET("Cible : seconde créature (la même pour les deux marqueurs)")],
  summary: "Répartis deux marqueurs -2/-1 entre une ou deux créatures.",
  resolve: ({ state, targets }) => {
    for (const t of targets) {
      const c = alive(state, targetCard(t));
      if (c) addCounters(state, c.iid, "-2/-1", 1, true);
    }
  },
};
spell("Contagion", {
  ...contagion,
  alt: [free("black", "Payer 1 PV et exiler une carte noire de ta main", contagion, { label: "une carte noire à exiler de ta main", zone: "hand", filter: (db, _s, c, me) => c.iid !== me.iid && isBlack(db, c) }, { life: 1 })],
});

spell("Diabolic Intent", {
  targets: [],
  summary: "Coût : sacrifier une créature. Cherche une carte et mets-la dans ta main.",
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, c) => isCreature(cardData(db, c)) },
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Diabolic Intent : cherche une carte" }),
});

const consign: SpellScript = {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
  summary: "Renvoie un permanent non-terrain en main. Depuis le cimetière : un adversaire défausse deux cartes.",
  resolve: ({ state, targets }) => {
    const c = alive(state, targetCard(targets[0]));
    if (c) moveCard(state, c.iid, "hand");
  },
};
spell("Consign // Oblivion", {
  ...consign,
  alt: [
    {
      key: "oblivion",
      label: "Oblivion {4}{B} (depuis le cimetière)",
      cost: "{4}{B}",
      fromGraveyard: true,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, targets }) => {
        if (targets[0]?.kind === "player") discardChosen(state, targets[0].player, 2, "Oblivion");
      },
    },
  ],
});

spell("Nanogene Conversion", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une de tes créatures" }],
  summary: "Toutes les autres créatures deviennent des copies de celle-ci (non légendaires) jusqu'à la fin du tour.",
  resolve: ({ db, state, targets }) => {
    const model = alive(state, targetCard(targets[0]));
    if (!model) return;
    const card = structuredClone(cardData(db, { ...model, animated: undefined }));
    card.typeLine = card.typeLine.replace("Legendary ", "");
    for (const iid of state.battlefield) {
      const c = state.cards[iid];
      if (c.iid === model.iid || !isCreature(cardData(db, c))) continue;
      c.copied = structuredClone(card);
      c.grants.push("CopyUntilEndOfTurn");
    }
  },
});

spell("Doomsday", {
  targets: [],
  summary: "Garde cinq cartes (bibliothèque et cimetière) sur le dessus, exile le reste ; perds la moitié de tes PV.",
  resolve: ({ state, controller }) => {
    const p = state.players[controller];
    const all = [...p.library, ...p.graveyard];
    if (!all.length) return void doomsdayLife(state, controller);
    const n = Math.min(5, all.length);
    choose(state, controller, "Doomsday : choisis les cinq cartes qui formeront ta bibliothèque (le reste est exilé).", all, n, n, "yurDoomsday");
  },
});
function doomsdayLife(state: GameState, player: number) {
  const life = state.players[player].life;
  if (life > 0) loseLife(state, player, Math.ceil(life / 2));
}
defineChoice("yurDoomsday", (_db, state, player, answer) => {
  const keep = answer.iids ?? [];
  const p = state.players[player];
  for (const iid of [...p.library, ...p.graveyard]) if (!keep.includes(iid)) moveCard(state, iid, "exile");
  for (const iid of keep) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "library");
  log(state, `${playerName(state, player)} exile le reste de sa bibliothèque et de son cimetière.`);
  doomsdayLife(state, player);
  orderCards(state, player, keep, "top");
});

/** Lim-Dûl's Vault : on regarde cinq cartes ; tant qu'on veut, 1 PV pour les mettre au-dessous et en voir cinq autres. */
function vault(db: CardDb, state: GameState, player: number) {
  const top = state.players[player].library.slice(0, 5);
  if (!top.length) return;
  const names = top.map((i) => cardData(db, state.cards[i]).name).join(", ");
  const modes = [`Garder ces cartes (mélanger puis les remettre dessus)`, ...(state.players[player].life > 1 ? ["Payer 1 PV : les mettre au-dessous et en voir cinq autres"] : [])];
  ask(state, { kind: "chooseMode", player, prompt: `Lim-Dûl's Vault — dessus de ta bibliothèque : ${names}`, modes, key: "yurVault", data: { top } });
}
let vaultDb: CardDb | null = null;
defineChoice("yurVault", (db, state, player, answer, data) => {
  const top = (data.top as string[]).filter((i) => state.players[player].library.includes(i));
  if (answer.mode === 1) {
    payLife(state, player, 1);
    vaultDb = db;
    return orderCards(state, player, top, "bottom", { after: "yurVaultNext" });
  }
  const lib = state.players[player].library;
  for (const iid of top) lib.splice(lib.indexOf(iid), 1);
  shuffle(state, lib);
  lib.unshift(...top);
  orderCards(state, player, top, "top");
});
defineChoice("yurVaultNext", (db, state, player) => {
  const cards = db ?? vaultDb;
  if (cards) vault(cards, state, player);
});
spell("Lim-Dûl's Vault", {
  targets: [],
  summary: "Regarde les cinq cartes du dessus ; 1 PV pour en voir d'autres ; mélange et remets les dernières dessus.",
  resolve: ({ db, state, controller }) => vault(db, state, controller),
});

