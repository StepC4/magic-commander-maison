// Cartes du deck The Ur-Dragon, et mécaniques qu'elles amènent :
// Trésors, aventures, cartes jouables depuis l'exil, initiative (Undercity), sagas, regard/surveillance…
import { isOpponent } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import {
  basePower,
  battlefieldOf,
  cardData,
  cardHasType,
  hasCreatureType,
  isArtifact,
  isCreature,
  isInstant,
  isLand,
  isPermanentCard,
  isPlaneswalker,
  isSorcery,
  power,
} from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, castWithoutPaying, copySpell, manaOptions, offerNewTargets } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, random, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, Target } from "../types.ts";

// ───────────────────────── Aides ─────────────────────────

export const TREASURE = tokenDef("Treasure", "Token Artifact — Treasure", null, null, [], [], "{T}, Sacrifice this artifact: Add one mana of any color.");
const DRAGON_TOKEN = tokenDef("Dragon", "Token Creature — Dragon", 4, 4, ["R"], ["Flying"]);
const SKELETON_TOKEN = tokenDef("Skeleton", "Token Creature — Skeleton", 4, 1, ["B"], ["Menace"]);

export function createTreasures(state: GameState, player: number, n: number, tapped = false) {
  if (n <= 0) return;
  const ids = createToken(state, player, TREASURE, n);
  if (tapped) for (const i of ids) state.cards[i].tapped = true;
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} Trésors` : "un Trésor"}${tapped ? " engagé(s)" : ""}.`);
}

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;

function isDragon(db: CardDb, state: GameState, inst: CardInstance | undefined): boolean {
  return !!inst && inst.zone === "battlefield" && isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Dragon");
}

function dragonsOf(db: CardDb, state: GameState, player: number): number {
  return battlefieldOf(state, player).filter((i) => isDragon(db, state, i)).length;
}

/** Un Dragon que vous contrôlez arrive (autre que cette carte si `other`). */
const yourDragonEnters =
  (other: boolean): TriggeredAbility["condition"] =>
  (db, state, me, e) => {
    const c = e.iid ? state.cards[e.iid] : undefined;
    return !!c && c.controller === me.controller && (!other || c.iid !== me.iid) && isDragon(db, state, c);
  };

export function choose(state: GameState, player: number, prompt: string, options: string[], min: number, max: number, key: string, data: Record<string, unknown> = {}) {
  if (!options.length) return;
  ask(state, { kind: "choosePermanents", player, prompt, options, min: Math.min(min, options.length), max: Math.min(max, options.length), key, data });
}

export function delay(state: GameState, key: string, controller: number, data: Record<string, unknown>) {
  (state.delayed ??= []).push({ key, controller, data });
}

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
}

/** Exile le dessus de la bibliothèque ; les cartes deviennent jouables. */
function exileTopPlayable(state: GameState, player: number, n: number, until?: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const top = state.players[player].library[0];
    if (!top) break;
    moveCard(state, top, "exile");
    state.cards[top].playable = { player, until };
    out.push(top);
  }
  if (out.length) log(state, `${playerName(state, player)} exile ${out.map((i) => state.cards[i].name).join(", ")} : jouable${out.length > 1 ? "s" : ""}.`);
  return out;
}

function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

function damageEachOpponent(db: CardDb, state: GameState, source: CardInstance | null, controller: number, n: number) {
  for (const o of opponents(state, controller)) dealDamage(state, db, source, { kind: "player", player: o }, n);
}

function nothing(summary: string, targets: SpellScript["targets"] = []): SpellScript {
  return { targets, summary, resolve: () => undefined };
}

/** Le dernier déclenchement en attente de cette carte (pour « une ou plusieurs » : un seul déclenchement). */
function alreadyTriggered(state: GameState, me: CardInstance, label: string): boolean {
  return state.triggers.some((t) => t.source === me.iid && t.label.endsWith(label));
}

// ───────────────────────── Initiative et Undercity ─────────────────────────

const ROOMS = [
  "Entrée secrète (chercher un terrain de base)",
  "Forge (deux marqueurs +1/+1)",
  "Puits perdu (regard 2)",
  "Piège ! (un joueur perd 5 PV)",
  "Arène (provoquer une créature)",
  "Cachette (un Trésor)",
  "Archives (piocher une carte)",
  "Catacombes (Squelette 4/1 menace)",
  "Trône des Trois Morts",
];
const NEXT: Record<number, number[]> = { [-1]: [0], 0: [1, 2], 1: [3, 4], 2: [4, 5], 3: [6, 7], 4: [6, 7], 5: [6, 7], 6: [8], 7: [8], 8: [0] };

export function takeInitiative(state: GameState, player: number) {
  state.initiative = player;
  log(state, `${playerName(state, player)} prend l'initiative.`);
  venture(state, player);
}

function venture(state: GameState, player: number) {
  const next = NEXT[state.players[player].undercity ?? -1];
  if (next.length === 1) return enterRoom(state, player, next[0]);
  ask(state, { kind: "chooseMode", player, prompt: "Undercity : quelle salle ?", modes: next.map((r) => ROOMS[r]), key: "undercityRoom", data: { next } });
}

defineChoice("undercityRoom", (_db, state, player, answer, data) => {
  enterRoom(state, player, (data.next as number[])[answer.mode ?? 0]);
});

// Les salles ont besoin de la base de cartes : on la garde au premier passage.
let roomDb: CardDb | null = null;

function enterRoom(state: GameState, player: number, room: number) {
  const db = roomDb!;
  state.players[player].undercity = room;
  log(state, `${playerName(state, player)} entre dans la salle : ${ROOMS[room]}.`);
  const creatures = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
  switch (room) {
    case 0:
      return searchLibrary(db, state, player, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "hand", reveal: true, prompt: "Entrée secrète : choisis un terrain de base." });
    case 1:
      return choose(state, player, "Forge : quelle créature reçoit deux marqueurs +1/+1 ?", creatures, 1, 1, "forge");
    case 2:
      return scry(state, player, 2);
    case 3: {
      const opps = opponents(state, player);
      return ask(state, { kind: "chooseMode", player, prompt: "Piège ! : quel joueur perd 5 PV ?", modes: opps.map((o) => playerName(state, o)), key: "trap", data: { opps } });
    }
    case 4:
      return choose(state, player, "Arène : quelle créature provoquer ?", creatures.filter((i) => state.cards[i].controller !== player), 1, 1, "goad");
    case 5:
      return createTreasures(state, player, 1);
    case 6:
      return drawCards(state, player, 1);
    case 7:
      createToken(state, player, SKELETON_TOKEN, 1);
      return log(state, `${playerName(state, player)} crée un Squelette 4/1 avec la menace.`);
    case 8: {
      const top = state.players[player].library.slice(0, 10);
      const options = top.filter((i) => isCreature(cardData(db, state.cards[i])));
      log(state, `${playerName(state, player)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
      if (!options.length) return shuffle(state, state.players[player].library);
      return choose(state, player, "Trône des Trois Morts : choisis une créature à mettre sur le champ de bataille.", options, 0, 1, "throne");
    }
  }
}

defineChoice("forge", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid) addCounters(state, iid, "+1/+1", 2);
});
defineChoice("trap", (_db, state, _p, answer, data) => {
  const who = (data.opps as number[])[answer.mode ?? 0];
  loseLife(state, who, 5);
  log(state, `${playerName(state, who)} perd 5 PV.`);
});
defineChoice("goad", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid) return;
  state.cards[iid].goadedBy = player;
  log(state, `${state.cards[iid].name} est provoqué.`);
});
defineChoice("throne", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) {
    moveCard(state, iid, "battlefield");
    const inst = state.cards[iid];
    addCounters(state, iid, "+1/+1", 3);
    inst.lasting = { until: player, keywords: ["Hexproof"] };
    applyEtbRules(db, state, iid, 0);
    log(state, `${inst.name} arrive avec trois marqueurs +1/+1 et la défense talismanique.`);
  }
  shuffle(state, state.players[player].library);
});

defineKeywordAbility("undercity", {
  label: "S'aventurer dans l'Undercity",
  event: "upkeep",
  condition: () => false,
  resolve: ({ db, state, controller }) => {
    roomDb = db;
    venture(state, controller);
  },
});

defineKeywordAbility("chandraEmblem", {
  label: "Emblème de Chandra : 5 blessures",
  event: "cast",
  condition: () => false,
  targets: [{ kind: "any", label: "Cible : n'importe quelle cible (5 blessures)" }],
  resolve: ({ db, state, targets }) => {
    if (targets[0]) dealDamage(state, db, null, targets[0], 5);
  },
});

// ───────────────────────── Commandant ─────────────────────────

defineCard("The Ur-Dragon", {
  complete: true,
  costReductions: [
    {
      label: "Éminence : les autres sorts de Dragon coûtent {1} de moins",
      eminence: true,
      amount: (db, _s, me, spell) => (spell.iid !== me.iid && cardHasType(cardData(db, spell), "Dragon") ? 1 : 0),
    },
  ],
  triggered: [
    {
      label: "Des Dragons attaquent : piocher, puis mettre un permanent en jeu",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && (e.iids ?? []).some((i) => isDragon(db, state, state.cards[i])),
      resolve: ({ db, state, controller, event }) => {
        roomDb = db;
        const n = (event.iids ?? []).filter((i) => isDragon(db, state, state.cards[i])).length;
        drawCards(state, controller, n);
        log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
        const options = state.players[controller].hand.filter((i) => isPermanentCard(cardData(db, state.cards[i])));
        choose(state, controller, "The Ur-Dragon : tu peux mettre un permanent de ta main sur le champ de bataille.", options, 0, 1, "putFromHandUr");
      },
    },
  ],
});

defineChoice("putFromHandUr", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille.`);
  applyEtbRules(db, state, iid, 0);
});

// ───────────────────────── Terrains ─────────────────────────

const controlsType = (type: string) => (db: CardDb, state: GameState, ctrl: number) => battlefieldOf(state, ctrl).some((i) => cardData(db, i).typeLine.includes(type));

defineCard("Arena of Glory", {
  complete: true,
  etb: { tapped: true, untappedIf: controlsType("Mountain") },
  activated: [
    {
      label: "{R}, {T}, épuiser : ajouter {R}{R} (célérité pour une créature)",
      cost: { mana: "{R}", tap: true },
      isMana: true,
      resolve: ({ state, controller, source }) => {
        const p = state.players[controller];
        p.manaPool.R += 2;
        p.hasteMana = true;
        if (source) source.exerted = true;
        log(state, `${p.name} épuise Arena of Glory : {R}{R}, la prochaine créature lancée ce tour gagne la célérité.`);
      },
    },
  ],
});

defineCard("Castle Locthwain", {
  complete: true,
  etb: { tapped: true, untappedIf: controlsType("Swamp") },
  activated: [
    {
      label: "{1}{B}{B}, {T} : piocher, puis perdre 1 PV par carte en main",
      cost: { mana: "{1}{B}{B}", tap: true },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        const n = state.players[controller].hand.length;
        loseLife(state, controller, n);
        log(state, `${playerName(state, controller)} pioche et perd ${n} PV.`);
      },
    },
  ],
});

defineCard("Haven of the Spirit Dragon", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : récupérer un Dragon du cimetière",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      restriction: (db, state, inst) => (state.players[inst.controller].graveyard.some((i) => havenTarget(db, state.cards[i])) ? null : "Aucun Dragon ni Ugin dans ton cimetière."),
      resolve: ({ db, state, controller }) => {
        const options = state.players[controller].graveyard.filter((i) => havenTarget(db, state.cards[i]));
        choose(state, controller, "Haven of the Spirit Dragon : quelle carte reprendre en main ?", options, 1, 1, "toHand");
      },
    },
  ],
});

function havenTarget(db: CardDb, inst: CardInstance): boolean {
  const c = cardData(db, inst);
  return (isCreature(c) && cardHasType(c, "Dragon")) || (isPlaneswalker(c) && c.typeLine.includes("Ugin"));
}

// Reprendre en main une carte du cimetière (Haven of the Spirit Dragon, Myr Retriever, Scrap Trawler…).
defineChoice("toHand", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "graveyard") continue;
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} reprend ${state.cards[iid].name} en main.`);
  }
});

defineCard("Mines of Moria", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).some((i) => isCreature(cardData(db, i)) && cardData(db, i).typeLine.includes("Legendary")) },
  activated: [
    {
      label: "{3}{R}, {T}, exiler 3 cartes du cimetière : deux Trésors",
      cost: { mana: "{3}{R}", tap: true, exileFromGraveyard: 3 },
      resolve: ({ state, controller }) => createTreasures(state, controller, 2),
    },
  ],
});

defineCard("Restless Vents", {
  complete: true,
  activated: [
    {
      label: "{1}{B}{R} : devient une créature Insecte 2/3 avec la menace",
      cost: { mana: "{1}{B}{R}" },
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.animated = { power: 2, toughness: 3, type: "Insect", keywords: ["Menace"], colors: ["B", "R"] };
        log(state, `${source.name} devient une créature 2/3 jusqu'à la fin du tour.`);
      },
    },
  ],
  triggered: [
    {
      label: "Attaque : défausser une carte pour en piocher une",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => choose(state, controller, "Restless Vents : défausser une carte pour en piocher une ?", state.players[controller].hand, 0, 1, "rummage"),
    },
  ],
});

defineChoice("rummage", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid) return;
  moveCard(state, iid, "graveyard");
  drawCards(state, player, 1);
  log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name} et pioche une carte.`);
});

defineCard("Temple of Malice", {
  complete: true,
  triggered: [{ label: "Regard 1", event: "etb", condition: self, resolve: ({ state, controller }) => scry(state, controller, 1) }],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const spell = (name: string, s: SpellScript) => defineCard(name, { complete: true, spell: s });

spell("Anger of the Gods", {
  targets: [],
  summary: "3 blessures à chaque créature ; celles qui mourraient sont exilées.",
  resolve: ({ db, state, item }) => {
    const src = item.iid ? state.cards[item.iid] : null;
    for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) {
      state.cards[iid].exileIfDies = true;
      dealDamage(state, db, src, { kind: "card", iid }, 3);
    }
  },
});

spell("Bedevil", {
  targets: [{ kind: "artifactCreaturePlaneswalker", label: "Cible : un artefact, une créature ou un planeswalker" }],
  summary: "Détruit un artefact, une créature ou un planeswalker.",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    if (iid && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
  },
});

spell("Fanged Flames", {
  targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
  summary: "4 blessures ; la cible est exilée si elle devait mourir ce tour-ci.",
  resolve: ({ db, state, item, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid) return;
    state.cards[iid].exileIfDies = true;
    dealDamage(state, db, item.iid ? state.cards[item.iid] : null, targets[0], 4);
  },
});

defineCard("Ghostfire Slice", {
  complete: true,
  selfReduction: (db, state, player) => (state.battlefield.some((i) => isOpponent(state, player, state.cards[i].controller) && cardData(db, state.cards[i]).colors.length >= 2) ? 2 : 0),
  spell: {
    targets: [{ kind: "any", label: "Cible : créature, planeswalker ou joueur" }],
    summary: "4 blessures à n'importe quelle cible.",
    resolve: ({ db, state, item, targets }) => dealDamage(state, db, item.iid ? state.cards[item.iid] : null, targets[0], 4),
  },
});

const CREATURE_OR_PW = { kind: "creatureOrPlaneswalker" as const, label: "Cible : une créature ou un planeswalker" };
const SMALL_PERMANENT = {
  kind: "nonland" as const,
  label: "Cible : un permanent non-créature non-terrain de valeur de mana 1 ou moins",
  where: (state: GameState, db: CardDb, iid: string) => !isCreature(cardData(db, state.cards[iid])) && cardData(db, state.cards[iid]).cmc <= 1,
};

spell("Molten Collapse", {
  targets: [CREATURE_OR_PW],
  alt: [
    { key: "small", label: "Mode 2 : détruire un petit permanent", cost: "{B}{R}", targets: [SMALL_PERMANENT] },
    {
      key: "both",
      label: "Les deux modes (tu es descendu ce tour-ci)",
      cost: "{B}{R}",
      targets: [CREATURE_OR_PW, SMALL_PERMANENT],
      available: (_db, state, player) => state.players[player].descended === state.turn,
    },
  ],
  summary: "Détruit une créature ou un planeswalker (ou un petit permanent, ou les deux si tu es descendu).",
  resolve: ({ db, state, targets }) => {
    for (const t of targets) {
      const iid = targetCard(t);
      if (iid && state.cards[iid]?.zone === "battlefield" && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
    }
  },
});

const beholdable = (db: CardDb, state: GameState, player: number, except?: string) =>
  dragonsOf(db, state, player) > 0 || state.players[player].hand.some((i) => i !== except && cardHasType(cardData(db, state.cards[i]), "Dragon"));

spell("Molten Exhale", {
  targets: [CREATURE_OR_PW],
  alt: [
    {
      key: "behold",
      label: "Contempler un Dragon (comme s'il avait le flash)",
      cost: "{1}{R}",
      targets: [CREATURE_OR_PW],
      instant: true,
      available: (db, state, player, inst) => beholdable(db, state, player, inst.iid),
    },
  ],
  summary: "4 blessures à une créature ou un planeswalker.",
  resolve: ({ db, state, item, targets }) => dealDamage(state, db, item.iid ? state.cards[item.iid] : null, targets[0], 4),
});

spell("Sheoldred's Edict", {
  targets: [],
  summary: "Chaque adversaire sacrifie une créature non-jeton, un jeton de créature ou un planeswalker (au choix du lanceur).",
  resolve: ({ state, controller }) =>
    ask(state, {
      kind: "chooseMode",
      player: controller,
      prompt: "Sheoldred's Edict : chaque adversaire sacrifie…",
      modes: ["une créature non-jeton", "un jeton de créature", "un planeswalker"],
      key: "edict",
      data: {},
    }),
});

defineChoice("edict", (db, state, player, answer) => {
  const mode = answer.mode ?? 0;
  const fits = (inst: CardInstance) => {
    const c = cardData(db, inst);
    if (mode === 0) return isCreature(c) && !inst.isToken;
    if (mode === 1) return isCreature(c) && inst.isToken;
    return isPlaneswalker(c);
  };
  for (const o of opponents(state, player)) {
    const options = battlefieldOf(state, o).filter(fits).map((i) => i.iid);
    choose(state, o, "Sheoldred's Edict : choisis ce que tu sacrifies.", options, 1, 1, "sacrificeChosen");
  }
});

defineChoice("sacrificeChosen", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

spell("Strategic Betrayal", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "L'adversaire exile une créature qu'il contrôle et son cimetière.",
  resolve: ({ db, state, targets }) => {
    const t = targets[0];
    if (t?.kind !== "player") return;
    const p = state.players[t.player];
    for (const iid of [...p.graveyard]) moveCard(state, iid, "exile");
    log(state, `${p.name} exile son cimetière.`);
    const options = battlefieldOf(state, t.player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
    choose(state, t.player, "Strategic Betrayal : choisis une de tes créatures à exiler.", options, 1, 1, "exileChosen");
  },
});

defineChoice("exileChosen", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    log(state, `${playerName(state, player)} exile ${state.cards[iid].name}.`);
    moveCard(state, iid, "exile");
  }
});

/** Défausse ciblée : le lanceur regarde la main et choisit. */
function handAttack(name: string, label: string, filter: (db: CardDb, inst: CardInstance) => boolean, lifeLoss = 0) {
  spell(name, {
    targets: [{ kind: "player", label: "Cible : un joueur" }],
    summary: `Le joueur révèle sa main ; tu choisis ${label} qu'il défausse.${lifeLoss ? ` Tu perds ${lifeLoss} PV.` : ""}`,
    resolve: ({ db, state, controller, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player") return;
      const hand = state.players[t.player].hand;
      log(state, `${playerName(state, t.player)} révèle sa main : ${hand.map((i) => state.cards[i].name).join(", ") || "vide"}.`);
      const options = hand.filter((i) => filter(db, state.cards[i]));
      choose(state, controller, `${name} : choisis ${label} à défausser.`, options, 1, 1, "discardChosen", { from: t.player });
      if (lifeLoss) loseLife(state, controller, lifeLoss);
    },
  });
}
handAttack("Duress", "une carte non-créature non-terrain", (db, i) => !isCreature(cardData(db, i)) && !isLand(cardData(db, i)));
handAttack("Inquisition of Kozilek", "une carte non-terrain de valeur de mana 3 ou moins", (db, i) => !isLand(cardData(db, i)) && cardData(db, i).cmc <= 3);
handAttack("Thoughtseize", "une carte non-terrain", (db, i) => !isLand(cardData(db, i)), 2);

defineChoice("discardChosen", (_db, state, _player, answer, data) => {
  for (const iid of answer.iids ?? []) {
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, data.from as number)} se défausse de ${state.cards[iid].name}.`);
  }
});

spell("Deadly Dispute", {
  targets: [],
  additional: { label: "un artefact ou une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) || isCreature(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier un artefact ou une créature. Pioche deux cartes et crée un Trésor.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    createTreasures(state, controller, 1);
  },
});

// ───────────────────────── Aventures ─────────────────────────

defineCard("Bonecrusher Giant // Stomp", {
  complete: true,
  spell: {
    ...nothing("Créature 4/3 ; Stomp inflige 2 blessures."),
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Stomp {1}{R}",
        cost: "{1}{R}",
        instant: true,
        targets: [{ kind: "any", label: "Cible : n'importe quelle cible (2 blessures)" }],
        resolve: ({ db, state, item, targets }) => dealDamage(state, db, item.iid ? state.cards[item.iid] : null, targets[0], 2),
      },
    ],
  },
  triggered: [
    {
      label: "Ciblé par un sort : 2 blessures à son contrôleur",
      event: "targeted",
      condition: (_db, state, me, e) => e.iid === me.iid && !!state.stack.find((s) => s.id === e.item && (s.iid || s.copy)),
      resolve: ({ db, state, source, event }) => {
        if (event.controller !== undefined) dealDamage(state, db, source ?? null, { kind: "player", player: event.controller }, 2);
      },
    },
  ],
});

defineCard("Decadent Dragon // Expensive Taste", {
  complete: true,
  spell: {
    ...nothing("Dragon 4/4 ; Expensive Taste exile deux cartes d'un adversaire, que tu peux jouer."),
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Expensive Taste {2}{B}",
        cost: "{2}{B}",
        instant: true,
        targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
        resolve: ({ state, controller, targets }) => {
          const t = targets[0];
          if (t?.kind !== "player") return;
          const lib = state.players[t.player].library;
          const ids = lib.slice(0, 2);
          for (const iid of ids) {
            moveCard(state, iid, "exile");
            state.cards[iid].playable = { player: controller };
          }
          log(state, `${playerName(state, controller)} exile deux cartes de ${playerName(state, t.player)} ; il pourra les jouer.`);
        },
      },
    ],
  },
  triggered: [{ label: "Attaque : créer un Trésor", event: "attacks", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Blood Spatter Analysis", {
  complete: true,
  triggered: [
    {
      label: "3 blessures à une créature adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 3),
    },
    {
      label: "Des créatures meurent : meule 1, marqueur de sang",
      event: "dies",
      condition: (db, state, me, e) => !!e.snapshot && isCreature(cardData(db, e.snapshot)) && !alreadyTriggered(state, me, "marqueur de sang"),
      resolve: ({ state, controller, source }) => {
        if (!source || source.zone !== "battlefield") return;
        const top = state.players[controller].library[0];
        if (top) moveCard(state, top, "graveyard");
        addCounters(state, source.iid, "bloodstain", 1);
        if ((source.counters.bloodstain ?? 0) < 5) return;
        moveCard(state, source.iid, "graveyard");
        log(state, `${source.name} est sacrifié (5 marqueurs de sang).`);
        const options = state.players[controller].graveyard.filter((i) => isCreature(cardData(roomDb!, state.cards[i])));
        choose(state, controller, "Blood Spatter Analysis : quelle créature reprendre en main ?", options, 1, 1, "toHand");
      },
    },
  ],
});

const dragonstormReturn: TriggeredAbility = {
  label: "Un Dragon arrive : retourne dans la main",
  event: "etb",
  condition: yourDragonEnters(false),
  resolve: ({ state, source }) => {
    if (source?.zone !== "battlefield") return;
    moveCard(state, source.iid, "hand");
    log(state, `${source.name} retourne dans la main de ${playerName(state, source.owner)}.`);
  },
};

defineCard("Breaching Dragonstorm", {
  complete: true,
  triggered: [
    {
      label: "Exiler jusqu'à un sort non-terrain, le lancer gratuitement",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const p = state.players[controller];
        while (p.library.length) {
          const iid = p.library[0];
          moveCard(state, iid, "exile");
          const c = cardData(db, state.cards[iid]);
          if (isLand(c)) continue;
          if (c.cmc <= 8) askYesNo(state, controller, `Breaching Dragonstorm : lancer ${c.name} sans payer son coût ?`, "castOrHand", { iid });
          else moveCard(state, iid, "hand");
          return;
        }
      },
    },
    dragonstormReturn,
  ],
});

defineChoice("castOrHand", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && castWithoutPaying(db, state, player, iid)) return;
  moveCard(state, iid, "hand");
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} dans sa main.`);
});

defineCard("Corroding Dragonstorm", {
  complete: true,
  triggered: [
    {
      label: "Chaque adversaire perd 2 PV, tu en gagnes 2, surveillance 2",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 2);
        gainLife(state, controller, 2);
        surveil(state, controller, 2);
      },
    },
    dragonstormReturn,
  ],
});

defineCard("Phyrexian Arena", {
  complete: true,
  triggered: [
    {
      label: "Piocher une carte et perdre 1 PV",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Spiteful Banditry", {
  complete: true,
  triggered: [
    {
      label: "X blessures à chaque créature",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        const x = source?.castX ?? 0;
        for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) dealDamage(state, db, source ?? null, { kind: "card", iid }, x);
        log(state, `Spiteful Banditry inflige ${x} blessure(s) à chaque créature.`);
      },
    },
    {
      label: "Des créatures adverses meurent : un Trésor (une fois par tour)",
      event: "dies",
      condition: (db, _s, me, e) => {
        if (!e.snapshot || e.snapshot.controller === me.controller || !isCreature(cardData(db, e.snapshot)) || me.activations.banditry) return false;
        me.activations.banditry = 1;
        return true;
      },
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

defineCard("The Elder Dragon War", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre",
      event: "lore",
      condition: self,
      resolve: ({ db, state, controller, source, event }) => {
        const ch = event.amount ?? 1;
        if (ch === 1) {
          for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) dealDamage(state, db, source ?? null, { kind: "card", iid }, 2);
          damageEachOpponent(db, state, source ?? null, controller, 2);
          log(state, "Chapitre I : 2 blessures à chaque créature et chaque adversaire.");
        } else if (ch === 2) {
          const hand = state.players[controller].hand;
          if (hand.length) choose(state, controller, "Chapitre II : défausse autant de cartes que tu veux, puis pioche autant.", hand, 0, hand.length, "loot");
        } else if (ch === 3) {
          createToken(state, controller, DRAGON_TOKEN, 1);
          log(state, `Chapitre III : ${playerName(state, controller)} crée un Dragon 4/4 volant.`);
        }
      },
    },
  ],
});

defineChoice("loot", (_db, state, player, answer) => {
  const ids = answer.iids ?? [];
  for (const iid of ids) moveCard(state, iid, "graveyard");
  drawCards(state, player, ids.length);
  log(state, `${playerName(state, player)} se défausse de ${ids.length} carte(s) et en pioche autant.`);
});

// ───────────────────────── Artefacts et planeswalker ─────────────────────────

defineCard("Firdoch Core", {
  complete: true,
  activated: [
    {
      label: "{4} : devient une créature 4/4 jusqu'à la fin du tour",
      cost: { mana: "{4}" },
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.animated = { power: 4, toughness: 4, type: "Shapeshifter", keywords: [] };
        log(state, `${source.name} devient une créature 4/4.`);
      },
    },
  ],
});

defineCard("Chandra, Torch of Defiance", {
  complete: true,
  activated: [
    {
      label: "+1 : exiler le dessus de ta bibliothèque (le lancer, sinon 2 blessures)",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        const c = cardData(db, state.cards[top]);
        log(state, `Chandra exile ${c.name}.`);
        if (isLand(c)) damageEachOpponent(db, state, source ?? null, controller, 2);
        else askYesNo(state, controller, `Chandra : lancer ${c.name} ce tour-ci ? (sinon, 2 blessures à chaque adversaire)`, "chandraTop", { iid: top, src: source?.iid });
      },
    },
    {
      label: "+1 : ajouter {R}{R}",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.R += 2;
        log(state, `${playerName(state, controller)} ajoute {R}{R}.`);
      },
    },
    {
      label: "−3 : 4 blessures à une créature",
      cost: { loyalty: -3 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 4),
    },
    {
      label: "−7 : emblème (5 blessures à chaque sort lancé)",
      cost: { loyalty: -7 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("chandra");
        log(state, `${playerName(state, controller)} obtient l'emblème de Chandra.`);
      },
    },
  ],
});

defineChoice("chandraTop", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (answer.yes && inst) {
    inst.playable = { player, until: state.turn };
    log(state, `${inst.name} peut être lancé ce tour-ci depuis l'exil.`);
    return;
  }
  damageEachOpponent(db, state, state.cards[data.src as string] ?? null, player, 2);
  log(state, "Chandra inflige 2 blessures à chaque adversaire.");
});

// ───────────────────────── Dragons et autres créatures ─────────────────────────

const treasureOn = (label: string, event: TriggeredAbility["event"], condition: TriggeredAbility["condition"], fromGraveyard = false): TriggeredAbility => ({
  label,
  event,
  condition,
  fromGraveyard,
  resolve: ({ state, controller }) => createTreasures(state, controller, 1),
});

defineCard("Chaos Dragon", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : chaque joueur lance un d20",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const rolls = state.players.filter((p) => !p.lost).map((p) => ({ id: p.id, roll: 1 + Math.floor(random(state) * 20) }));
        const max = Math.max(...rolls.map((r) => r.roll));
        log(state, `Chaos Dragon : ${rolls.map((r) => `${playerName(state, r.id)} ${r.roll}`).join(", ")}.`);
        const blocked = rolls.filter((r) => r.roll === max && r.id !== controller).map((r) => r.id);
        if (source?.zone === "battlefield" && blocked.length) {
          source.cantAttack = blocked;
          log(state, `Chaos Dragon ne peut pas attaquer ${blocked.map((b) => playerName(state, b)).join(", ")} ce combat-ci.`);
        }
      },
    },
  ],
});

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
function delirium(db: CardDb, state: GameState, player: number): boolean {
  const types = new Set<string>();
  for (const iid of state.players[player].graveyard) for (const t of CARD_TYPES) if (cardData(db, state.cards[iid]).typeLine.includes(t)) types.add(t);
  return types.size >= 4;
}

defineCard("Dragon's Rage Channeler", {
  complete: true,
  triggered: [
    {
      label: "Sort non-créature : surveillance 1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => surveil(state, controller, 1),
    },
  ],
  statics: [
    {
      label: "Délire : +2/+2, vol, attaque à chaque combat",
      appliesTo: (db, state, me, other) => other.iid === me.iid && delirium(db, state, me.controller),
      power: 2,
      toughness: 2,
      keywords: ["Flying", "Attacks each combat if able"],
    },
  ],
});

const dragonhawkExile = (): TriggeredAbility["resolve"] => ({ db, state, controller, source }) => {
  const x = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4).length;
  const ids = exileTopPlayable(state, controller, x);
  if (ids.length) delay(state, "dragonhawkEnd", controller, { ids, src: source?.iid });
};

defineCard("Dragonhawk, Fate's Tempest", {
  complete: true,
  triggered: [
    { label: "Exiler X cartes, jouables jusqu'à la prochaine étape de fin", event: "etb", condition: self, resolve: dragonhawkExile() },
    { label: "Exiler X cartes, jouables jusqu'à la prochaine étape de fin", event: "attacks", condition: self, resolve: dragonhawkExile() },
  ],
});

defineChoice("dragonhawkEnd", (db, state, player, _a, data) => {
  const left = (data.ids as string[]).filter((i) => state.cards[i]?.zone === "exile");
  for (const i of left) delete state.cards[i].playable;
  if (!left.length) return;
  damageEachOpponent(db, state, state.cards[data.src as string] ?? null, player, 2 * left.length);
  log(state, `Dragonhawk inflige ${2 * left.length} blessures à chaque adversaire (${left.length} carte(s) restée(s) en exil).`);
});

defineCard("Fin Fang Foom", {
  complete: true,
  triggered: [
    {
      label: "Copier le sort qui cible un artefact ou un terrain",
      event: "cast",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || !e.iid) return false;
        const c = cardData(db, state.cards[e.iid]);
        if (!isInstant(c) && !isSorcery(c)) return false;
        const item = state.stack.find((s) => s.iid === e.iid);
        return !!item?.targets.some((t) => t.kind === "card" && state.cards[t.iid] && (isArtifact(cardData(db, state.cards[t.iid])) || isLand(cardData(db, state.cards[t.iid]))));
      },
      resolve: ({ db, state, controller, source, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid);
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 2);
        // « Vous pouvez choisir de nouvelles cibles pour la copie. »
        if (item) offerNewTargets(db, state, controller, [copySpell(state, item, controller).id]);
      },
    },
  ],
});

defineCard("Fury", {
  complete: true,
  spell: {
    ...nothing("Créature 3/3 double initiative ; 4 blessures réparties en arrivant."),
    alt: [
      {
        key: "evoke",
        label: "Évocation (exiler une carte rouge de ta main)",
        cost: "",
        targets: [],
        additional: { label: "une carte rouge de ta main à exiler", zone: "hand", filter: (db, _s, inst) => cardData(db, inst).colors.includes("R") },
      },
    ],
  },
  triggered: [
    {
      label: "4 blessures réparties entre créatures et planeswalkers",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => furyPing(state, controller, source?.iid, 4),
    },
    {
      label: "Évoquée : sacrifiée",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "evoke",
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        moveCard(state, source.iid, "graveyard");
        log(state, "Fury (évoquée) est sacrifiée.");
      },
    },
  ],
});

function furyPing(state: GameState, player: number, src: string | undefined, left: number) {
  const db = roomDb;
  if (!db) return;
  const options = state.battlefield.filter((i) => {
    const c = cardData(db, state.cards[i]);
    return isCreature(c) || isPlaneswalker(c);
  });
  choose(state, player, `Fury : 1 blessure à quelle créature ou quel planeswalker ? (encore ${left})`, options, 1, 1, "furyPing", { src, left });
}

defineChoice("furyPing", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const src = data.src as string | undefined;
  if (iid) dealDamage(state, db, src ? (state.cards[src] ?? null) : null, { kind: "card", iid }, 1);
  const left = (data.left as number) - 1;
  if (left > 0) furyPing(state, player, src, left);
});

defineCard("Gadrak, the Crown-Scourge", {
  complete: true,
  triggered: [
    {
      label: "Fin du tour : un Trésor par créature non-jeton morte",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => createTreasures(state, controller, state.diedThisTurn ?? 0),
    },
  ],
});

defineCard("Glorybringer", {
  complete: true,
  triggered: [
    {
      label: "Épuiser : 4 blessures à une créature non-Dragon adverse",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source || source.zone !== "battlefield") return;
        const options = state.battlefield.filter((i) => {
          const c = state.cards[i];
          return isOpponent(state, controller, c.controller) && isCreature(cardData(db, c)) && !hasCreatureType(db, state, c, "Dragon");
        });
        if (options.length) askYesNo(state, controller, "Glorybringer : l'épuiser pour infliger 4 blessures à une créature non-Dragon ?", "gloryExert", { src: source.iid, options });
      },
    },
  ],
});

defineChoice("gloryExert", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const src = state.cards[data.src as string];
  if (src) src.exerted = true;
  choose(state, player, "Glorybringer : quelle créature reçoit 4 blessures ?", (data.options as string[]).filter((i) => state.cards[i]?.zone === "battlefield"), 1, 1, "gloryHit", data);
});

defineChoice("gloryHit", (db, state, _p, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) dealDamage(state, db, state.cards[data.src as string] ?? null, { kind: "card", iid }, 4);
});

defineCard("Goldspan Dragon", {
  complete: true,
  triggered: [
    treasureOn("Attaque : créer un Trésor", "attacks", self),
    treasureOn("Ciblé par un sort : créer un Trésor", "targeted", (_db, state, me, e) => e.iid === me.iid && !!state.stack.find((s) => s.id === e.item && (s.iid || s.copy))),
  ],
});

defineCard("Hellkite Courser", {
  complete: true,
  triggered: [
    {
      label: "Mettre ton commandant sur le champ de bataille",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const cmd = state.players[controller].command[0];
        if (cmd) askYesNo(state, controller, `Hellkite Courser : mettre ${state.cards[cmd].name} sur le champ de bataille jusqu'à la fin du tour ?`, "courser", { iid: cmd });
      },
    },
  ],
});

defineChoice("courser", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "command") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].grants.push("Haste");
  applyEtbRules(db, state, iid, 0);
  delay(state, "returnCommander", player, { iid });
  log(state, `${state.cards[iid].name} arrive avec la célérité ; il retournera dans la zone de commandement à la fin du tour.`);
});

defineChoice("returnCommander", (_db, state, _p, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "battlefield") return;
  moveCard(state, iid, "command");
  log(state, `${state.cards[iid].name} retourne dans la zone de commandement.`);
});

defineCard("Immersturm Predator", {
  complete: true,
  triggered: [
    {
      label: "Engagé : exiler une carte d'un cimetière, marqueur +1/+1",
      event: "tapped",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const options = state.players.flatMap((p) => p.graveyard);
        choose(state, controller, "Immersturm Predator : exiler une carte d'un cimetière ?", options, 0, 1, "exileChosen");
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier une autre créature : indestructible, puis l'engager",
      cost: { sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, inst) => isCreature(cardData(db, inst)) && inst.name !== "Immersturm Predator" } },
      resolve: ({ state, source, controller }) => {
        if (source?.zone !== "battlefield") return;
        source.grants.push("Indestructible");
        if (!source.tapped) {
          source.tapped = true;
          state.events.push({ kind: "tapped", iid: source.iid, player: controller });
        }
      },
    },
  ],
});

defineCard("Laelia, the Blade Reforged", {
  complete: true,
  triggered: [
    {
      label: "Attaque : exiler le dessus, jouable ce tour-ci",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => void exileTopPlayable(state, controller, 1, state.turn),
    },
    {
      label: "Cartes exilées : marqueur +1/+1",
      event: "exiled",
      condition: (_db, state, me, e) => e.player === me.controller && (e.from === "library" || e.from === "graveyard") && !alreadyTriggered(state, me, "Cartes exilées : marqueur +1/+1"),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Magmatic Hellkite", {
  complete: true,
  triggered: [
    {
      label: "Détruire un terrain non-base adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonbasicLandOpponent", label: "Cible : un terrain non-base d'un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid) return;
        const { controller: who, name } = state.cards[iid];
        if (!destroy(state, db, iid)) return;
        log(state, `${name} est détruit.`);
        searchLibrary(db, state, who, (c) => isLand(c) && c.typeLine.includes("Basic"), {
          to: "battlefield",
          tapped: true,
          counters: { stun: 1 },
          prompt: "Magmatic Hellkite : choisis un terrain de base (il arrive engagé avec un marqueur d'étourdissement).",
        });
      },
    },
  ],
});

defineCard("Magus of the Moon", { complete: true }); // géré par le moteur (isMoonLand)

defineCard("Nova Hellkite", {
  complete: true,
  spell: {
    targets: [],
    summary: "Dragon 4/5 vol, célérité. Distorsion : exilé à la fin du tour, relançable plus tard.",
    alt: [{ key: "warp", label: "Distorsion {2}{R}", cost: "{2}{R}", targets: [], available: (_db, _s, _p, inst) => inst.zone === "hand" }],
    resolve: ({ state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield" && inst.castMode === "warp") delay(state, "warpExile", controller, { iid: inst.iid });
    },
  },
  triggered: [
    {
      label: "1 blessure à une créature adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 1),
    },
  ],
});

defineChoice("warpExile", (_db, state, player, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "battlefield") return;
  moveCard(state, iid, "exile");
  if (state.cards[iid]) state.cards[iid].playable = { player, fromTurn: state.turn + 1 };
  log(state, `${state.cards[iid]?.name ?? "La carte"} est exilée (distorsion) ; elle pourra être relancée depuis l'exil.`);
});

defineCard("Obsidian Charmaw", {
  complete: true,
  selfReduction: (db, state, player) =>
    state.battlefield.filter((i) => {
      const c = state.cards[i];
      return isOpponent(state, player, c.controller) && isLand(cardData(db, c)) && manaOptions(db, state, c).some((a) => a.colors.includes("C"));
    }).length,
  triggered: [
    {
      label: "Détruire un terrain non-base adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonbasicLandOpponent", label: "Cible : un terrain non-base d'un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
      },
    },
  ],
});

defineCard("Opportunistic Dragon", {
  complete: true,
  triggered: [
    {
      label: "Voler un Humain ou un artefact",
      event: "etb",
      condition: self,
      targets: [{ kind: "humanOrArtifactOpponent", label: "Cible : un Humain ou un artefact d'un adversaire" }],
      resolve: ({ state, controller, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || source?.zone !== "battlefield") return;
        const inst = state.cards[iid];
        inst.controller = controller;
        inst.stolenBy = source.iid;
        inst.suppressed = true;
        inst.sick = true;
        log(state, `${playerName(state, controller)} prend le contrôle de ${inst.name} (sans capacités, ne peut ni attaquer ni bloquer).`);
      },
    },
  ],
});

defineCard("Patron of the Arts", {
  complete: true,
  triggered: [treasureOn("Arrive : créer un Trésor", "etb", self), treasureOn("Meurt : créer un Trésor", "dies", self, true)],
});

defineCard("Phyrexian Dragon Engine", {
  complete: true,
  activated: [
    {
      label: "Exhumation {3}{R}{R}",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{3}{R}{R}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "graveyard") return;
        moveCard(state, source.iid, "battlefield");
        const inst = state.cards[source.iid];
        inst.unearthed = true;
        inst.grants.push("Haste");
        applyEtbRules(db, state, inst.iid, 0);
        delay(state, "unearthExile", controller, { iid: inst.iid });
        log(state, `${inst.name} est exhumé.`);
      },
    },
  ],
  triggered: [
    {
      label: "Revient du cimetière : défausser sa main pour piocher trois cartes",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.unearthed,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Phyrexian Dragon Engine : te défausser de ta main pour piocher trois cartes ?", "wheel3", {}),
    },
  ],
});

defineChoice("wheel3", (_db, state, player, answer) => {
  if (!answer.yes) return;
  for (const iid of [...state.players[player].hand]) moveCard(state, iid, "graveyard");
  drawCards(state, player, 3);
  log(state, `${playerName(state, player)} se défausse de sa main et pioche trois cartes.`);
});

defineChoice("unearthExile", (_db, state, _p, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "battlefield") return;
  moveCard(state, iid, "exile");
  log(state, `${state.cards[iid].name} (exhumé) est exilé.`);
});

defineCard("Sarkhan, Dragon Ascendant", {
  complete: true,
  triggered: [
    {
      label: "Contempler un Dragon : créer un Trésor",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        if (beholdable(db, state, controller)) askYesNo(state, controller, "Sarkhan : contempler un Dragon pour créer un Trésor ?", "sarkhanBehold", {});
      },
    },
    {
      label: "Un Dragon arrive : marqueur +1/+1, devient un Dragon volant",
      event: "etb",
      condition: yourDragonEnters(true),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        addCounters(state, source.iid, "+1/+1", 1);
        source.grants.push("Flying", "type:Dragon");
      },
    },
  ],
});

defineChoice("sarkhanBehold", (_db, state, player, answer) => {
  if (answer.yes) createTreasures(state, player, 1);
});

defineCard("Scourge of Valkas", {
  complete: true,
  triggered: [
    {
      label: "Un Dragon arrive : X blessures (X = tes Dragons)",
      event: "etb",
      condition: yourDragonEnters(false),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, controller, targets, event }) => {
        const src = event.iid ? state.cards[event.iid] : undefined;
        dealDamage(state, db, src ?? null, targets[0], dragonsOf(db, state, controller));
      },
    },
  ],
  activated: [
    {
      label: "{R} : +1/+0 jusqu'à la fin du tour",
      cost: { mana: "{R}" },
      resolve: ({ source }) => {
        if (source?.zone === "battlefield") source.boost = [source.boost[0] + 1, source.boost[1]];
      },
    },
  ],
});

const treasureCount = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => cardData(db, i).typeLine.includes("Treasure")).length;

defineCard("Smaug the Magnificent", {
  complete: true,
  triggered: [
    {
      label: "Attaque : blessures égales à tes Trésors",
      event: "attacks",
      condition: self,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, controller, source, targets }) => dealDamage(state, db, source ?? null, targets[0], treasureCount(db, state, controller)),
    },
    treasureOn("Entretien : créer un Trésor", "upkeep", (_db, _s, me, e) => e.player === me.controller),
  ],
});

defineCard("Smaug, Wicked Worm", {
  complete: true,
  triggered: [
    {
      label: "Créer X Trésors engagés (X = artefacts adverses)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        createTreasures(state, controller, state.battlefield.filter((i) => isOpponent(state, controller, state.cards[i].controller) && isArtifact(cardData(db, state.cards[i]))).length, true),
    },
    {
      label: "Sort payé avec un Trésor : piocher, perdre 1 PV",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller && !!e.treasure,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Stingerback Terror", {
  complete: true,
  statics: [
    {
      label: "-1/-1 par carte dans ta main",
      appliesTo: (_db, _s, me, other) => other.iid === me.iid,
      power: (_db, state, me) => -state.players[me.controller].hand.length,
      toughness: (_db, state, me) => -state.players[me.controller].hand.length,
    },
  ],
  activated: [
    {
      label: "Complot {2}{R}",
      zone: "hand",
      sorcery: true,
      immediate: true,
      cost: { mana: "{2}{R}", exileSelf: true },
      resolve: ({ state, controller, source }) => {
        if (source?.zone !== "exile") return;
        source.playable = { player: controller, fromTurn: state.turn + 1, free: true, sorcery: true };
        log(state, `${source.name} est mis en complot : il pourra être lancé gratuitement à partir du prochain tour.`);
      },
    },
  ],
});

defineCard("Stirring Bard", {
  complete: true,
  triggered: [
    {
      label: "Prendre l'initiative",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        roomDb = db;
        takeInitiative(state, controller);
      },
    },
  ],
  activated: [
    {
      label: "{T} : une créature gagne la menace et la célérité",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "battlefield") state.cards[iid].grants.push("Menace", "Haste");
      },
    },
  ],
});

defineCard("Stormbreath Dragon", {
  complete: true,
  activated: [
    {
      label: "Monstruosité 3 {5}{R}{R}",
      cost: { mana: "{5}{R}{R}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "battlefield" || source.monstrous) return;
        addCounters(state, source.iid, "+1/+1", 3);
        source.monstrous = true;
        log(state, `${source.name} devient monstrueux.`);
        for (const o of opponents(state, controller)) dealDamage(state, db, source, { kind: "player", player: o }, state.players[o].hand.length);
      },
    },
  ],
});

defineCard("Taurean Mauler", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : marqueur +1/+1",
      event: "cast",
      condition: (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Terror of the Peaks", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive : blessures égales à sa force",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c));
      },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        const n = c?.zone === "battlefield" ? power(db, state, c) : 0;
        dealDamage(state, db, source ?? null, targets[0], n);
      },
    },
  ],
});

defineCard("Thunderbreak Regent", {
  complete: true,
  triggered: [
    {
      label: "Un Dragon ciblé par un adversaire : 3 blessures à ce joueur",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        return !!t && t.controller === me.controller && e.controller !== undefined && isOpponent(state, me.controller, e.controller) && isDragon(db, state, t);
      },
      resolve: ({ db, state, source, event }) => dealDamage(state, db, source ?? null, { kind: "player", player: event.controller! }, 3),
    },
  ],
});

defineCard("Thundermane Dragon", {
  complete: true,
  statics: [
    {
      label: "Lancer les créatures de force 4 ou plus depuis le dessus de la bibliothèque",
      appliesTo: (db, _s, me, other) => other.zone === "library" && other.owner === me.controller && isCreature(cardData(db, other)) && basePower(cardData(db, other)) >= 4,
      castFromTop: true,
    },
  ],
});

/** Utilisé par le moteur pour les salles et Fury : la base de cartes. */
export function rememberDb(db: CardDb) {
  roomDb = db;
}
