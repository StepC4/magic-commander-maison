// Cartes du deck Sai, Master Thopterist : artefacts, Thopters, mana d'artefacts,
// recherches d'artefacts et pièces de verrouillage.
import { isActive } from "../teams.ts";
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, scriptFor, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isLand, isLegendary, isPlaneswalker, power, subtypes } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { askYesNo, autoPay, offerNewTargets, planManaPayment } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, playerName, random, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor, StackItem, Target } from "../types.ts";
import { choose, scry } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
const MYR = tokenDef("Myr", "Token Artifact Creature — Myr", 1, 1, []);
export const CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 0, 0, [], [], "This token gets +1/+1 for each artifact you control.");
const BIG_CONSTRUCT = tokenDef("Construct (4/4)", "Token Artifact Creature — Construct", 4, 4, []);
const UGIN_SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 2, 2, [], [], "When this token leaves the battlefield, put the exiled card into your hand.");

function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

const artifactsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isArtifact(cardData(db, i)));
const isArtifactInst = (db: CardDb, _s: GameState, inst: CardInstance) => isArtifact(cardData(db, inst));
const isCreatureInst = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));
const isColorless = (c: Card) => c.colors.length === 0;

function make(state: GameState, player: number, def: Card, n = 1) {
  if (n <= 0) return;
  createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${n > 1 ? `${n} jetons` : "un jeton"} ${def.name}.`);
}

const toHand = (db: CardDb, state: GameState, player: number, filter: (c: Card) => boolean, prompt: string) =>
  searchLibrary(db, state, player, filter, { to: "hand", reveal: true, prompt });

const youCastArtifact: TriggeredAbility["condition"] = (db, state, me, e) => e.player === me.controller && !!e.iid && isArtifact(cardData(db, state.cards[e.iid]));

/** Mana de n'importe quelle couleur, choisie par le joueur. */
const anyColor = (state: GameState, player: number, who: string) =>
  ask(state, { kind: "chooseMode", player, prompt: `${who} : quelle couleur de mana ?`, modes: COLOR_NAMES, key: "addColor", data: {} });

/** Affinité pour les artefacts. */
const affinity = (db: CardDb, state: GameState, player: number) => artifactsOf(db, state, player).length;

function animateSelf(label: string, mana: string, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
  return {
    label,
    cost: { mana },
    resolve: ({ state, source }) => {
      if (source?.zone !== "battlefield") return;
      source.animated = { ...a };
      log(state, `${source.name} devient une créature ${a.power}/${a.toughness} jusqu'à la fin du tour.`);
    },
  };
}

/** Les artefacts du joueur deviennent des créatures 5/5 jusqu'à la fin du tour. */
function artifactsBecome55(db: CardDb, state: GameState, player: number) {
  for (const inst of artifactsOf(db, state, player)) {
    const card = cardData(db, { ...inst, animated: undefined });
    inst.animated = { power: 5, toughness: 5, type: subtypes(card).join(" "), keywords: [], artifact: true };
  }
  log(state, `Les artefacts de ${playerName(state, player)} deviennent des créatures 5/5 jusqu'à la fin du tour.`);
}

defineChoice("lookOnly", () => undefined);

/** Regarder des cartes (seul le joueur concerné voit la fenêtre). */
function look(state: GameState, player: number, prompt: string, iids: string[]) {
  choose(state, player, prompt, iids, 0, 0, "lookOnly");
}

defineKeywordAbility("upkeepDraw", {
  label: "Piocher une carte",
  event: "upkeep",
  condition: () => false,
  resolve: ({ state, controller }) => drawCards(state, controller, 1),
});

/** Improvisation : depuis la main, engager un artefact ajoute {1} réservé à ce sort. */
export const improvise: ActivatedAbility = {
  label: "Improvisation : engager un artefact pour payer {1}",
  zone: "hand",
  cost: { tapCreatures: { n: 1, label: "un artefact dégagé", filter: isArtifactInst } },
  isMana: true,
  resolve: ({ state, controller, item, source }) => {
    const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
    if (!iid || !source) return;
    const p = state.players[controller];
    const only = `card:${source.iid}`;
    const entry = p.restricted.find((r) => r.color === "C" && r.only === only);
    if (entry) entry.n++;
    else p.restricted.push({ color: "C", n: 1, only });
    log(state, `${playerName(state, controller)} engage ${state.cards[iid]?.name} pour improviser (${source.name}).`);
  },
};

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

// ───────────────────────── Commandant ─────────────────────────

defineCard("Sai, Master Thopterist", {
  complete: true,
  triggered: [{ label: "Tu lances un artefact : créer un Thopter", event: "cast", condition: youCastArtifact, resolve: ({ state, controller }) => make(state, controller, THOPTER) }],
  activated: [
    {
      label: "{1}{U}, sacrifier deux artefacts : piocher",
      cost: { mana: "{1}{U}", sacrifice: { n: 2, label: "deux artefacts", filter: isArtifactInst } },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Thopter", { complete: true });
defineCard("Servo", { complete: true });
defineCard("Myr", { complete: true });
defineCard("Construct (4/4)", { complete: true });

// ───────────────────────── Artefacts de mana ─────────────────────────

defineCard("Mox Opal", { complete: true }); // métalcraft : géré par le moteur
defineCard("Mox Amber", { complete: true }); // couleurs des légendes : géré par le moteur
defineCard("Lotus Petal", { complete: true }); // « {T}, sacrifier : un mana » : géré par le moteur

function chromatic(draw: boolean): ActivatedAbility {
  return {
    label: `{1}, {T}, sacrifier : un mana de n'importe quelle couleur${draw ? ", piocher" : ""}`,
    cost: { mana: "{1}", tap: true, sacrificeSelf: true },
    isMana: true,
    resolve: ({ state, controller, source }) => {
      anyColor(state, controller, source?.name ?? "Chromatic");
      if (draw) drawCards(state, controller, 1);
    },
  };
}

defineCard("Chromatic Star", {
  complete: true,
  activated: [chromatic(false)],
  triggered: [{ label: "Mise au cimetière depuis le champ de bataille : piocher", event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});
defineCard("Chromatic Sphere", { complete: true, activated: [chromatic(true)] });

defineCard("Springleaf Drum", {
  complete: true,
  activated: [
    {
      label: "{T}, engager une de tes créatures : un mana de n'importe quelle couleur",
      cost: { tap: true, tapCreatures: { n: 1, label: "une créature dégagée", filter: isCreatureInst } },
      isMana: true,
      resolve: ({ state, controller }) => anyColor(state, controller, "Springleaf Drum"),
    },
  ],
});

defineCard("Jeweled Amulet", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : marqueur de charge (note le type de mana dépensé)",
      cost: { mana: "{1}", tap: true },
      restriction: (_db, _s, inst) => ((inst.counters.charge ?? 0) > 0 ? "Il y a déjà un marqueur de charge." : null),
      resolve: ({ state, source, item }) => {
        if (!alive(state, source?.iid)) return;
        addCounters(state, source!.iid, "charge", 1);
        const spent = (item.data?.spentColors as ManaColor[] | undefined) ?? [];
        source!.chosenColor = spent[0] ?? "C";
        log(state, `Jeweled Amulet note le mana {${source!.chosenColor}}.`);
      },
    },
    {
      label: "{T}, retirer le marqueur de charge : un mana du type noté",
      cost: { tap: true, removeCounters: { kind: "charge", n: 1 } },
      isMana: true,
      resolve: ({ state, controller, source }) => {
        state.players[controller].manaPool[source?.chosenColor ?? "C"]++;
      },
    },
  ],
});

defineCard("Krark-Clan Ironworks", {
  complete: true,
  activated: [
    {
      label: "Sacrifier un artefact : ajouter {C}{C}",
      cost: { sacrifice: { n: 1, label: "un artefact", filter: isArtifactInst } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.C += 2;
      },
    },
  ],
});

defineCard("Ashnod's Altar", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : ajouter {C}{C}",
      cost: { sacrifice: { n: 1, label: "une créature", filter: isCreatureInst } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.C += 2;
      },
    },
  ],
});

defineCard("Basalt Monolith", {
  complete: true, // ne se dégage pas : géré par le moteur
  activated: [
    {
      label: "{3} : dégager Basalt Monolith",
      cost: { mana: "{3}" },
      resolve: ({ source }) => {
        if (source?.zone === "battlefield") source.tapped = false;
      },
    },
  ],
});

defineCard("Crystal Vein", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : ajouter {C}{C}",
      cost: { tap: true, sacrificeSelf: true },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.C += 2;
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Urza, Lord High Artificer", {
  complete: true,
  triggered: [{ label: "Créer un Construct", event: "etb", condition: self, resolve: ({ state, controller }) => make(state, controller, CONSTRUCT) }],
  activated: [
    {
      label: "Engager un artefact dégagé : ajouter {U}",
      cost: { tapCreatures: { n: 1, label: "un artefact dégagé", filter: isArtifactInst } },
      isMana: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.U++;
      },
    },
    {
      label: "{5} : mélanger, exiler la carte du dessus et la jouer gratuitement ce tour-ci",
      cost: { mana: "{5}" },
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        shuffle(state, p.library);
        const top = p.library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player: controller, until: state.turn, free: true };
        log(state, `${p.name} exile ${state.cards[top].name} : jouable gratuitement ce tour-ci.`);
      },
    },
  ],
});

defineCard("Master of Etherium", {
  complete: true,
  statics: [
    {
      label: "Force et endurance : nombre de tes artefacts",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => affinity(db, state, me.controller),
      toughness: (db, state, me) => affinity(db, state, me.controller),
    },
  ],
});

defineCard("Myr Retriever", {
  complete: true,
  triggered: [
    {
      label: "Meurt : reprendre un autre artefact du cimetière",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller, event }) => {
        const options = state.players[controller].graveyard.filter((i) => i !== event.iid && isArtifact(cardData(db, state.cards[i])));
        choose(state, controller, "Myr Retriever : quel artefact reprendre en main ?", options, 1, 1, "toHand");
      },
    },
  ],
});

defineCard("Trinket Mage", {
  complete: true,
  triggered: [
    {
      label: "Chercher un artefact de valeur de mana 1 ou moins",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => toHand(db, state, controller, (c) => isArtifact(c) && c.cmc <= 1, "Choisis un artefact de valeur de mana 1 ou moins (ou aucun)."),
    },
  ],
});

defineCard("Shimmer Dragon", {
  complete: true,
  statics: [{ label: "Défense talismanique avec quatre artefacts", appliesTo: (db, s, me, o) => o.iid === me.iid && affinity(db, s, me.controller) >= 4, keywords: ["Hexproof"] }],
  activated: [
    {
      label: "Engager deux artefacts dégagés : piocher",
      cost: { tapCreatures: { n: 2, label: "deux artefacts dégagés", filter: isArtifactInst } },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Hangarback Walker", {
  complete: true,
  triggered: [
    {
      label: "Meurt : un Thopter par marqueur +1/+1",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => make(state, controller, THOPTER, event.snapshot?.counters["+1/+1"] ?? 0),
    },
  ],
  activated: [
    {
      label: "{1}, {T} : marqueur +1/+1",
      cost: { mana: "{1}", tap: true },
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Steel Overseer", {
  complete: true,
  activated: [
    {
      label: "{T} : marqueur +1/+1 sur chacune de tes créatures-artefacts",
      cost: { tap: true },
      resolve: ({ db, state, controller }) => {
        for (const i of battlefieldOf(state, controller)) if (isArtifact(cardData(db, i)) && isCreature(cardData(db, i))) addCounters(state, i.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Arcum Dagsson", {
  complete: true,
  activated: [
    {
      label: "{T} : le contrôleur d'une créature-artefact la sacrifie et cherche un artefact non-créature",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature-artefact", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst) return;
        const who = inst.controller;
        moveCard(state, inst.iid, "graveyard");
        log(state, `${playerName(state, who)} sacrifie ${inst.name}.`);
        searchLibrary(db, state, who, (c) => isArtifact(c) && !isCreature(c), { to: "battlefield", prompt: "Arcum Dagsson : choisis un artefact non-créature (ou aucun)." });
      },
    },
  ],
});

defineCard("Emry, Lurker of the Loch", {
  complete: true,
  selfReduction: (db, state, player) => affinity(db, state, player),
  triggered: [
    {
      label: "Meule 4",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        for (const iid of state.players[controller].library.slice(0, 4)) moveCard(state, iid, "graveyard");
      },
    },
  ],
  activated: [
    {
      label: "{T} : lancer un artefact de ton cimetière ce tour-ci",
      cost: { tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : un artefact de ton cimetière", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) && state.cards[iid].owner === state.priority }],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        state.cards[iid].playable = { player: controller, until: state.turn };
        log(state, `${state.cards[iid].name} peut être lancé depuis le cimetière ce tour-ci.`);
      },
    },
  ],
});

defineCard("Shield Sphere", {
  complete: true,
  triggered: [
    {
      label: "Bloque : marqueur -0/-1",
      event: "blocks",
      condition: self,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "-0/-1", 1, true);
      },
    },
  ],
});

defineCard("Metallic Mimic", { complete: true, etb: { chooseType: true } }); // marqueur supplémentaire : géré par le moteur

defineCard("Lodestone Golem", {
  complete: true,
  costReductions: [{ label: "Les sorts non-artefacts coûtent {1} de plus", global: true, amount: (db, _s, _me, spell) => (isArtifact(cardData(db, spell)) ? 0 : -1) }],
});

defineCard("Scrap Trawler", {
  complete: true,
  triggered: [
    {
      label: "Un artefact va au cimetière : reprendre un artefact de valeur de mana inférieure",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && (e.iid === me.iid || (e.snapshot.controller === me.controller && isArtifact(cardData(db, e.snapshot)) && me.zone === "battlefield")),
      resolve: ({ db, state, controller, event }) => {
        const mv = event.snapshot ? cardData(db, event.snapshot).cmc : 0;
        const options = state.players[controller].graveyard.filter((i) => i !== event.iid && isArtifact(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc < mv);
        choose(state, controller, `Scrap Trawler : quel artefact de valeur de mana inférieure à ${mv} reprendre en main ?`, options, 1, 1, "toHand");
      },
    },
  ],
});

defineCard("Hope of Ghirapur", {
  complete: true,
  triggered: [
    {
      label: "Blesse un joueur (noté pour ce tour)",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, source, event }) => {
        if (source && event.player !== undefined) source.activations[`hit${event.player}`] = 1;
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier : un joueur blessé ce tour-ci ne peut plus lancer de sorts non-créature",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur blessé par Hope of Ghirapur ce tour-ci" }],
      resolve: ({ state, controller, source, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player" || !source?.activations[`hit${t.player}`]) return;
        state.players[t.player].noncreatureLock = controller;
        log(state, `${playerName(state, t.player)} ne peut plus lancer de sorts non-créature jusqu'au prochain tour de ${playerName(state, controller)}.`);
      },
    },
  ],
});

// ───────────────────────── Autres artefacts ─────────────────────────

defineCard("Tome of Legends", {
  complete: true,
  triggered: [
    {
      label: "Arrive avec un marqueur de page",
      event: "etb",
      condition: self,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "page", 1);
      },
    },
    {
      label: "Ton commandant arrive : marqueur de page",
      event: "etb",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.isCommander === true && state.cards[e.iid].owner === me.controller,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "page", 1);
      },
    },
    {
      label: "Ton commandant attaque : marqueur de page",
      event: "attacks",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.isCommander === true && state.cards[e.iid].owner === me.controller,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "page", 1);
      },
    },
  ],
  activated: [{ label: "{1}, {T}, retirer un marqueur de page : piocher", cost: { mana: "{1}", tap: true, removeCounters: { kind: "page", n: 1 } }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Expedition Map", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : chercher un terrain",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => toHand(db, state, controller, (c) => isLand(c), "Choisis un terrain."),
    },
  ],
});

defineCard("Mystic Forge", {
  complete: true, // regarder le dessus à tout moment : géré par le moteur
  statics: [
    {
      label: "Lancer des artefacts et des sorts incolores depuis le dessus de la bibliothèque",
      appliesTo: (db, state, me, o) => o.zone === "library" && o.owner === me.controller && state.players[me.controller].library[0] === o.iid && (isArtifact(cardData(db, o)) || isColorless(cardData(db, o))) && !isLand(cardData(db, o)),
      castFromTop: true,
    },
  ],
  activated: [
    {
      label: "{T}, payer 1 PV : exiler la carte du dessus",
      cost: { tap: true, life: 1 },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        log(state, `${playerName(state, controller)} exile ${state.cards[top].name} du dessus de sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Meekstone", { complete: true }); // géré par le moteur (étape de dégagement)
defineCard("Ensnaring Bridge", { complete: true }); // géré par le moteur (attaques)

defineCard("Lightning Greaves", {
  complete: true,
  statics: [{ label: "La créature équipée a la célérité et la défense totale", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Haste", "Shroud"] }],
});

defineCard("Sword of Fire and Ice", {
  complete: true,
  statics: [{ label: "Protection contre le rouge et le bleu", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Protection from red", "Protection from blue"] }],
  triggered: [
    {
      label: "La créature équipée blesse un joueur : 2 blessures et piocher",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible (2 blessures)" }],
      resolve: ({ db, state, controller, source, targets }) => {
        dealDamage(state, db, source ?? null, targets[0], 2);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Pithing Needle", {
  complete: true, // le blocage des capacités : géré par le moteur
  triggered: [
    {
      label: "Choisir un nom de carte",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const names = namesWithAbilities(db, state, false);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Pithing Needle : quel nom de carte ?", modes: names, key: "revokerName", data: { iid: source?.iid, names } });
      },
    },
  ],
});

/** Bibelots : regarder une carte, puis piocher au prochain entretien. */
defineCard("Mishra's Bauble", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : regarder le dessus de la bibliothèque d'un joueur",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") {
          const top = state.players[t.player].library[0];
          if (top) look(state, controller, `Dessus de la bibliothèque de ${playerName(state, t.player)} :`, [top]);
        }
        (state.upkeepDraws ??= []).push(controller);
      },
    },
  ],
});

defineCard("Urza's Bauble", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : regarder une carte au hasard dans la main d'un joueur",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind === "player") {
          const hand = state.players[t.player].hand;
          if (hand.length) look(state, controller, `Carte au hasard de la main de ${playerName(state, t.player)} :`, [hand[Math.floor(random(state) * hand.length)]]);
        }
        (state.upkeepDraws ??= []).push(controller);
      },
    },
  ],
});

defineCard("Citanul Flute", {
  complete: true,
  activated: [
    {
      label: "{X}, {T} : chercher une créature de valeur de mana X ou moins",
      cost: { mana: "{X}", tap: true },
      resolve: ({ db, state, controller, x }) => toHand(db, state, controller, (c) => isCreature(c) && c.cmc <= x, `Choisis une créature de valeur de mana ${x} ou moins.`),
    },
  ],
});

defineCard("Vedalken Shackles", {
  complete: true, // au dégagement, le moteur demande s'il faut le dégager (et rendre la créature)
  activated: [
    {
      label: "{2}, {T} : prendre le contrôle d'une créature (force ≤ nombre de tes Îles)",
      cost: { mana: "{2}", tap: true },
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature de force inférieure ou égale au nombre de tes Îles",
          where: (state, db, iid) => power(db, state, state.cards[iid]) <= battlefieldOf(state, state.priority).filter((i) => subtypes(cardData(db, i)).includes("Island")).length,
        },
      ],
      resolve: ({ state, controller, source, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst || !alive(state, source?.iid) || !source!.tapped) return;
        inst.controller = controller;
        inst.heldBy = source!.iid;
        inst.sick = true;
        log(state, `${playerName(state, controller)} prend le contrôle de ${inst.name} tant que Vedalken Shackles reste engagé.`);
      },
    },
  ],
});

defineChoice("shacklesUntap", (_db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!answer.yes || inst?.zone !== "battlefield") return;
  inst.tapped = false;
  log(state, `${playerName(state, player)} dégage Vedalken Shackles.`);
});

const wellspringSearch: TriggeredAbility["resolve"] = ({ db, state, controller }) =>
  toHand(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), "Mycosynth Wellspring : choisis un terrain de base (ou aucun).");
defineCard("Mycosynth Wellspring", {
  complete: true,
  triggered: [
    { label: "Arrive : chercher un terrain de base", event: "etb", condition: self, resolve: wellspringSearch },
    { label: "Mis au cimetière : chercher un terrain de base", event: "dies", condition: self, fromGraveyard: true, resolve: wellspringSearch },
  ],
});

defineCard("Grindstone", {
  complete: true,
  activated: [
    {
      label: "{3}, {T} : un joueur meule deux cartes (et recommence si elles partagent une couleur)",
      cost: { mana: "{3}", tap: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const p = state.players[t.player];
        let total = 0;
        for (let guard = 0; guard < 200; guard++) {
          const two = p.library.slice(0, 2);
          for (const iid of two) moveCard(state, iid, "graveyard");
          total += two.length;
          if (two.length < 2) break;
          const [a, b] = two.map((i) => cardData(db, state.cards[i]).colors);
          if (!a.some((c) => b.includes(c))) break;
        }
        log(state, `${p.name} meule ${total} carte(s).`);
      },
    },
  ],
});

defineCard("Rings of Brighthearth", {
  complete: true,
  triggered: [
    {
      label: "Tu actives une capacité : payer {2} pour la copier",
      event: "activated",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, event }) => {
        const item = state.stack.find((s) => s.id === event.item);
        // On ne pose la question que si {2} est payable.
        if (item && planManaPayment(db, state, controller, "{2}", 0)) askYesNo(state, controller, `Rings of Brighthearth : payer {2} pour copier « ${item.label} » ?`, "ringsCopy", { item: item.id });
      },
    },
  ],
});

defineChoice("ringsCopy", (db, state, player, answer, data) => {
  const item = state.stack.find((s) => s.id === data.item);
  if (!item || !answer.yes || !autoPay(db, state, player, "{2}")) return;
  const copy: StackItem = { ...structuredClone(item), id: `s${state.nextId++}`, label: `${item.label} (copie)` };
  state.stack.push(copy);
  log(state, `${playerName(state, player)} copie « ${item.label} ».`);
  // « Vous pouvez choisir de nouvelles cibles pour la copie. »
  offerNewTargets(db, state, player, [copy.id]);
});

defineCard("Aetherflux Reservoir", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort : gagner 1 PV par sort lancé ce tour-ci",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => gainLife(state, controller, state.players[controller].spellsCast),
    },
  ],
  activated: [
    {
      label: "Payer 50 PV : 50 blessures à n'importe quelle cible",
      cost: { life: 50 },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 50),
    },
  ],
});

defineCard("Witching Well", {
  complete: true,
  triggered: [{ label: "Regard 2", event: "etb", condition: self, resolve: ({ state, controller }) => scry(state, controller, 2) }],
  activated: [{ label: "{3}{U}, sacrifier : piocher deux cartes", cost: { mana: "{3}{U}", sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 2) }],
});

defineCard("Elixir of Immortality", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : gagner 5 PV, mélanger Elixir et ton cimetière dans ta bibliothèque",
      cost: { mana: "{2}", tap: true },
      resolve: ({ state, controller, source }) => {
        gainLife(state, controller, 5);
        const p = state.players[controller];
        if (alive(state, source?.iid)) moveCard(state, source!.iid, "library");
        for (const iid of [...p.graveyard]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        log(state, `${p.name} gagne 5 PV et mélange son cimetière dans sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Paradox Engine", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort : dégager tes permanents non-terrain",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        for (const i of battlefieldOf(state, controller)) if (!isLand(cardData(db, i))) i.tapped = false;
      },
    },
  ],
});

defineCard("Retrofitter Foundry", {
  complete: true,
  activated: [
    {
      label: "{3} : dégager Retrofitter Foundry",
      cost: { mana: "{3}" },
      resolve: ({ source }) => {
        if (source?.zone === "battlefield") source.tapped = false;
      },
    },
    { label: "{2}, {T} : créer un Servo 1/1", cost: { mana: "{2}", tap: true }, resolve: ({ state, controller }) => make(state, controller, SERVO) },
    {
      label: "{1}, {T}, sacrifier un Servo : créer un Thopter 1/1 volant",
      cost: { mana: "{1}", tap: true, sacrifice: { n: 1, label: "un Servo", filter: (db, _s, i) => subtypes(cardData(db, i)).includes("Servo") } },
      resolve: ({ state, controller }) => make(state, controller, THOPTER),
    },
    {
      label: "{T}, sacrifier un Thopter : créer un Construct 4/4",
      cost: { tap: true, sacrifice: { n: 1, label: "un Thopter", filter: (db, _s, i) => subtypes(cardData(db, i)).includes("Thopter") } },
      resolve: ({ state, controller }) => make(state, controller, BIG_CONSTRUCT),
    },
  ],
});

defineCard("Defense Grid", {
  complete: true,
  costReductions: [{ label: "Les sorts coûtent {3} de plus hors du tour de leur contrôleur", global: true, amount: (_db, state, _me, spell) => (isActive(state, spell.owner) ? 0 : -3) }],
});

defineCard("Mirrodin Besieged", {
  complete: true,
  triggered: [
    {
      label: "Choisir Mirran ou Phyrexian",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Mirrodin Besieged : quel camp ?", modes: ["Mirran", "Phyrexian"], key: "revokerName", data: { iid: source?.iid, names: ["Mirran", "Phyrexian"] } }),
    },
    {
      label: "Mirran : tu lances un artefact, créer un Myr",
      event: "cast",
      condition: (db, state, me, e) => me.chosenName === "Mirran" && youCastArtifact(db, state, me, e),
      resolve: ({ state, controller }) => make(state, controller, MYR),
    },
    {
      label: "Phyrexian : piocher, défausser, puis vérifier 15 artefacts au cimetière",
      event: "endStep",
      condition: (_db, state, me) => me.chosenName === "Phyrexian" && isActive(state, me.controller),
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        choose(state, controller, "Mirrodin Besieged : défausse une carte.", state.players[controller].hand, 1, 1, "besiegedDiscard");
      },
    },
  ],
});

defineChoice("besiegedDiscard", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) moveCard(state, iid, "graveyard");
  const n = state.players[player].graveyard.filter((i) => isArtifact(cardData(db, state.cards[i]))).length;
  if (n < 15) return;
  const foes = opponents(state, player);
  ask(state, { kind: "chooseMode", player, prompt: "Mirrodin Besieged : quel adversaire perd la partie ?", modes: foes.map((o) => playerName(state, o)), key: "besiegedLose", data: { foes } });
});

defineChoice("besiegedLose", (_db, state, _p, answer, data) => {
  const who = (data.foes as number[])[answer.mode ?? 0];
  if (who !== undefined) state.players[who].lostReason = "Mirrodin Besieged (15 artefacts au cimetière)";
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Ugin, the Ineffable", {
  complete: true,
  activated: [
    {
      label: "+1 : exiler la carte du dessus face cachée, créer un Esprit 2/2",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        const [tok] = createToken(state, controller, UGIN_SPIRIT, 1);
        if (top) {
          moveCard(state, top, "exile");
          state.cards[tok].linked = [top];
        }
        log(state, `${playerName(state, controller)} exile la carte du dessus face cachée et crée un Esprit 2/2.`);
      },
    },
    {
      label: "−3 : détruire un permanent d'une ou plusieurs couleurs",
      cost: { loyalty: -3 },
      targets: [{ kind: "permanent", label: "Cible : un permanent coloré", where: (state, db, iid) => cardData(db, state.cards[iid]).colors.length > 0 }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
      },
    },
  ],
});

defineCard("Tezzeret the Seeker", {
  complete: true,
  activated: [
    {
      label: "+1 : dégager jusqu'à deux artefacts",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const options = state.battlefield.filter((i) => state.cards[i].tapped && isArtifact(cardData(db, state.cards[i])));
        choose(state, controller, "Tezzeret : quels artefacts dégager (jusqu'à deux) ?", options, 0, 2, "untapChosen");
      },
    },
    {
      label: "−X : chercher un artefact de valeur de mana X ou moins",
      cost: { loyalty: 0 },
      resolve: ({ state, controller, source }) => {
        const max = source?.counters.loyalty ?? 0;
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Tezzeret : combien de loyauté retirer (X) ?",
          modes: Array.from({ length: max + 1 }, (_, i) => `X = ${i}`),
          key: "tezzeretX",
          data: { iid: source?.iid },
        });
      },
    },
    { label: "−5 : tes artefacts deviennent des créatures 5/5", cost: { loyalty: -5 }, resolve: ({ db, state, controller }) => artifactsBecome55(db, state, controller) },
  ],
});

defineChoice("tezzeretX", (db, state, player, answer, data) => {
  const x = answer.mode ?? 0;
  const tez = state.cards[data.iid as string];
  if (tez?.zone === "battlefield") tez.counters.loyalty = Math.max(0, (tez.counters.loyalty ?? 0) - x);
  searchLibrary(db, state, player, (c) => isArtifact(c) && c.cmc <= x, { to: "battlefield", prompt: `Choisis un artefact de valeur de mana ${x} ou moins.` });
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("The Antiquities War", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitres I et II : regarder cinq cartes, prendre un artefact",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && ((e.amount ?? 0) === 1 || (e.amount ?? 0) === 2),
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 5);
        const arts = top.filter((i) => isArtifact(cardData(db, state.cards[i])));
        if (!arts.length) {
          antiquitiesRest(state, controller, top, null);
          return;
        }
        choose(state, controller, "The Antiquities War : prendre un artefact parmi les cinq cartes du dessus ? (les autres vont dessous)", arts, 0, 1, "antiquities", { top });
      },
    },
    {
      label: "Chapitre III : tes artefacts deviennent des créatures 5/5",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (e.amount ?? 0) === 3,
      resolve: ({ db, state, controller }) => artifactsBecome55(db, state, controller),
    },
  ],
});

function antiquitiesRest(state: GameState, player: number, top: string[], taken: string | null) {
  if (taken) {
    moveCard(state, taken, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[taken].name} et le met dans sa main.`);
  }
  const rest = top.filter((i) => i !== taken && state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
}

defineChoice("antiquities", (_db, state, player, answer, data) => antiquitiesRest(state, player, data.top as string[], answer.iids?.[0] ?? null));

defineCard("Opposition", {
  complete: true,
  activated: [
    {
      label: "Engager une de tes créatures : engager un artefact, une créature ou un terrain",
      cost: { tapCreatures: { n: 1, label: "une créature dégagée", filter: isCreatureInst } },
      targets: [
        {
          kind: "permanent",
          label: "Cible : un artefact, une créature ou un terrain",
          where: (state, db, iid) => {
            const c = cardData(db, state.cards[iid]);
            return isArtifact(c) || isCreature(c) || isLand(c);
          },
        },
      ],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.tapped = true;
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

spell("Thoughtcast", { targets: [], summary: "Affinité pour les artefacts. Pioche deux cartes.", resolve: ({ state, controller }) => drawCards(state, controller, 2) }, { selfReduction: (db, state, player) => affinity(db, state, player) });

spell("Force Spike", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Contrecarre un sort à moins que son contrôleur paie {1}.",
  resolve: ({ state, targets }) => {
    const iid = targetCard(targets[0]);
    const item = state.stack.find((s) => s.iid === iid && !s.ability);
    if (item) askYesNo(state, item.controller, `Force Spike : payer {1} pour que ${item.name} ne soit pas contrecarré ?`, "payOrCounter", { item: item.id, cost: "{1}" });
  },
});

spell(
  "Whir of Invention",
  {
    targets: [],
    summary: "Improvisation. Cherche un artefact de valeur de mana X ou moins et le met sur le champ de bataille.",
    resolve: ({ db, state, controller, item }) =>
      searchLibrary(db, state, controller, (c) => isArtifact(c) && c.cmc <= item.x, { to: "battlefield", prompt: `Choisis un artefact de valeur de mana ${item.x} ou moins.` }),
  },
  { activated: [improvise] },
);

// ───────────────────────── Terrains ─────────────────────────

defineCard("Inventors' Fair", {
  complete: true,
  triggered: [
    {
      label: "Entretien : gagner 1 PV si tu as trois artefacts",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && affinity(db, state, me.controller) >= 3,
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{4}, {T}, sacrifier : chercher un artefact",
      cost: { mana: "{4}", tap: true, sacrificeSelf: true },
      restriction: (db, state, inst) => (affinity(db, state, inst.controller) >= 3 ? null : "Il faut contrôler trois artefacts."),
      resolve: ({ db, state, controller }) => toHand(db, state, controller, (c) => isArtifact(c), "Choisis un artefact."),
    },
  ],
});

defineCard("Minamo, School at Water's Edge", {
  complete: true,
  activated: [
    {
      label: "{U}, {T} : dégager un permanent légendaire",
      cost: { mana: "{U}", tap: true },
      targets: [{ kind: "permanent", label: "Cible : un permanent légendaire", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.tapped = false;
      },
    },
  ],
});

defineCard("Academy Ruins", {
  complete: true,
  activated: [
    {
      label: "{1}{U}, {T} : mettre un artefact de ton cimetière sur ta bibliothèque",
      cost: { mana: "{1}{U}", tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : un artefact de ton cimetière", where: (state, db, iid) => isArtifact(cardData(db, state.cards[iid])) && state.cards[iid].owner === state.priority }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "library");
        log(state, `${state.cards[iid].name} est mis sur le dessus de la bibliothèque.`);
      },
    },
  ],
});

defineCard("Tomb of the Spirit Dragon", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : gagner 1 PV par créature incolore",
      cost: { mana: "{2}", tap: true },
      resolve: ({ db, state, controller }) => gainLife(state, controller, battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i)) && isColorless(cardData(db, i))).length),
    },
  ],
});

defineCard("Inkmoth Nexus", {
  complete: true,
  activated: [animateSelf("{1} : devient un Blinkmoth 1/1 volant, infection", "{1}", { power: 1, toughness: 1, type: "Phyrexian Blinkmoth", keywords: ["Flying", "Infect"], artifact: true })],
});

defineCard("Frostwalk Bastion", {
  complete: true,
  activated: [animateSelf("{1}{S} : devient un Construct 2/3 (le {S} se paie avec n'importe quel mana)", "{2}", { power: 2, toughness: 3, type: "Construct", keywords: [], artifact: true })],
  triggered: [
    {
      label: "Blesse une créature en combat : elle est engagée et ne se dégage pas",
      event: "damage",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!e.combat && !!e.target,
      resolve: ({ state, event }) => {
        const inst = alive(state, event.target);
        if (!inst) return;
        inst.tapped = true;
        inst.frozen = true;
      },
    },
  ],
});

defineCard("Tolaria West", {
  complete: true,
  activated: [
    {
      label: "Transmutation {1}{U}{U} : chercher une carte de valeur de mana 0",
      zone: "hand",
      sorcery: true,
      cost: { mana: "{1}{U}{U}", discardSelf: true },
      resolve: ({ db, state, controller }) => toHand(db, state, controller, (c) => c.cmc === 0, "Choisis une carte de valeur de mana 0."),
    },
  ],
});

void isPlaneswalker;
