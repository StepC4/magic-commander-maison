// Cartes du deck Bristly Bill, Spine Sower : marqueurs +1/+1 (doubler, proliférer),
// atterrissage, terrains-créatures, Nourriture, équipements.
import { isOpponent } from "../teams.ts";
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import {
  battlefieldOf,
  cardData,
  hasCreatureType,
  isArtifact,
  isCreature,
  isEnchantment,
  isForest,
  isInstant,
  isLand,
  isLegendary,
  isModified,
  isPlaneswalker,
  isSorcery,
  power,
  subtypes,
  toughness,
} from "../characteristics.ts";
import { ask, landFilter, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { addCounters, addPoison, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, playerName, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor, Target } from "../types.ts";
import { choose, createTreasures } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const BEAST = tokenDef("Beast", "Token Creature — Beast", 3, 3, ["G"]);
const WURM = tokenDef("Wurm", "Token Creature — Wurm", 6, 6, ["G"]);
const CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 0, 0, [], [], "This token gets +1/+1 for each artifact you control.");

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;

function targetCard(t: Target | undefined): string | null {
  return t?.kind === "card" ? t.iid : null;
}

function alive(state: GameState, iid: string | null | undefined): CardInstance | null {
  const inst = iid ? state.cards[iid] : undefined;
  return inst && inst.zone === "battlefield" ? inst : null;
}

function createFood(state: GameState, player: number) {
  createToken(state, player, FOOD, 1);
  log(state, `${playerName(state, player)} crée une Nourriture.`);
}

/** Double les marqueurs +1/+1 d'un permanent (en ajoute autant qu'il en a). */
function doubleCounters(state: GameState, iid: string) {
  const n = state.cards[iid]?.counters["+1/+1"] ?? 0;
  if (n > 0) addCounters(state, iid, "+1/+1", n);
}

function doubleAll(db: CardDb, state: GameState, player: number) {
  for (const inst of battlefieldOf(state, player)) if (isCreature(cardData(db, inst))) doubleCounters(state, inst.iid);
  log(state, `${playerName(state, player)} double les marqueurs +1/+1 de ses créatures.`);
}

/** Proliférer : le joueur choisit les permanents ; les adversaires empoisonnés reçoivent un marqueur de plus. */
export function proliferate(state: GameState, player: number) {
  for (const o of opponents(state, player)) {
    if (state.players[o].poison > 0) {
      addPoison(state, o, player, 1);
      log(state, `${playerName(state, o)} reçoit un marqueur poison de plus.`);
    }
  }
  const options = state.battlefield.filter((i) => Object.values(state.cards[i].counters).some((n) => n > 0));
  choose(state, player, "Proliférer : choisis les permanents qui reçoivent un marqueur de chaque sorte.", options, 0, options.length, "proliferate");
}

defineChoice("proliferate", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) for (const [k, n] of Object.entries(state.cards[iid].counters)) if (n > 0) addCounters(state, iid, k, 1);
  log(state, `${playerName(state, player)} prolifère (${answer.iids?.length ?? 0} permanent(s)).`);
});

/** Earthbend N : un terrain que vous contrôlez devient une créature 0/0 avec la célérité et N marqueurs. */
export function earthbend(db: CardDb, state: GameState, player: number, n: number) {
  const lands = battlefieldOf(state, player).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
  choose(state, player, `Earthbend ${n} : quel terrain devient une créature ?`, lands, 1, 1, "earthbend", { n });
}

defineChoice("earthbend", (_db, state, _p, answer, data) => {
  const inst = alive(state, answer.iids?.[0]);
  if (!inst) return;
  inst.animated = { power: 0, toughness: 0, type: "", keywords: ["Haste"], lasting: true };
  inst.earthbent = true;
  addCounters(state, inst.iid, "+1/+1", data.n as number);
  log(state, `${inst.name} devient une créature 0/0 avec la célérité et des marqueurs +1/+1.`);
});


const basicTapped = (db: CardDb, state: GameState, player: number, prompt = "Choisis un terrain de base (il arrive engagé).") =>
  searchLibrary(db, state, player, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt });

const spell = (name: string, s: SpellScript) => defineCard(name, { complete: true, spell: s });

/** Créatures « avec un marqueur +1/+1 » que vous contrôlez. */
const yourCountered: StaticAbility["appliesTo"] = (db, _s, me, other) =>
  other.zone === "battlefield" && other.controller === me.controller && isCreature(cardData(db, other)) && (other.counters["+1/+1"] ?? 0) > 0;

function animate(label: string, mana: string, a: NonNullable<CardInstance["animated"]>): ActivatedAbility {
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

// Ward : celui qui a ciblé paie {N} ou son sort/sa capacité est contrecarré(e).
defineKeywordAbility("ward", {
  label: "Ward",
  event: "targeted",
  condition: () => false,
  resolve: ({ state, item }) => {
    const ev = item.data?.event as { item?: string } | undefined;
    const target = state.stack.find((s) => s.id === ev?.item);
    if (!target) return;
    // Ward—Défausser une carte (Maha) / sacrifier un artefact ou une créature légendaire (Sauron).
    if (item.data?.wardDiscard || item.data?.wardSacrifice) {
      const discard = !!item.data?.wardDiscard;
      askYesNo(state, target.controller, `Ward : ${discard ? "défausser une carte" : "sacrifier un artefact ou une créature légendaire"} pour que « ${target.label} » ne soit pas contrecarré ?`, "wardOther", { item: target.id, discard });
      return;
    }
    const life = item.data?.wardLife as number | undefined;
    if (life) {
      askYesNo(state, target.controller, `Ward : payer ${life} PV pour que « ${target.label} » ne soit pas contrecarré ?`, "payOrCounter", { item: target.id, life });
      return;
    }
    const n = item.data?.ward as number;
    askYesNo(state, target.controller, `Ward : payer {${n}} pour que « ${target.label} » ne soit pas contrecarré ?`, "payOrCounter", { item: target.id, cost: `{${n}}` });
  },
});

// Legolas's Quick Reflexes : quand la créature s'engage, elle inflige des blessures égales à sa force.
defineKeywordAbility("legolas", {
  label: "Blessures égales à sa force",
  event: "tapped",
  condition: () => false,
  targets: [{ kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" }],
  resolve: ({ db, state, source, targets }) => {
    if (source && targets[0]) dealDamage(state, db, source, targets[0], power(db, state, source));
  },
});

// ───────────────────────── Commandant et planeswalker ─────────────────────────

defineCard("Bristly Bill, Spine Sower", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : marqueur +1/+1 sur une créature",
      event: "landfall",
      condition: yourLandfall,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
      },
    },
  ],
  activated: [{ label: "{3}{G}{G} : doubler les marqueurs +1/+1 de tes créatures", cost: { mana: "{3}{G}{G}" }, resolve: ({ db, state, controller }) => doubleAll(db, state, controller) }],
});

defineCard("Garruk, Primal Hunter", {
  complete: true,
  activated: [
    {
      label: "+1 : créer une Bête 3/3",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, BEAST, 1);
        log(state, `${playerName(state, controller)} crée une Bête 3/3.`);
      },
    },
    {
      label: "−3 : piocher autant que la plus grande force",
      cost: { loyalty: -3 },
      resolve: ({ db, state, controller }) => {
        const n = Math.max(0, ...battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => power(db, state, i)));
        drawCards(state, controller, n);
        log(state, `${playerName(state, controller)} pioche ${n} carte(s).`);
      },
    },
    {
      label: "−6 : une Guivre 6/6 par terrain",
      cost: { loyalty: -6 },
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
        createToken(state, controller, WURM, n);
        log(state, `${playerName(state, controller)} crée ${n} Guivre(s) 6/6.`);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Allosaurus Shepherd", {
  complete: true,
  activated: [
    {
      label: "{4}{G}{G} : tes Elfes deviennent des Dinosaures 5/5",
      cost: { mana: "{4}{G}{G}" },
      resolve: ({ db, state, controller }) => {
        for (const inst of battlefieldOf(state, controller)) {
          if (!isCreature(cardData(db, inst)) || !hasCreatureType(db, state, inst, "Elf")) continue;
          inst.animated = { power: 5, toughness: 5, type: `${subtypes(cardData(db, inst)).join(" ")} Dinosaur`, keywords: [] };
        }
        log(state, `Les Elfes de ${playerName(state, controller)} deviennent des Dinosaures 5/5.`);
      },
    },
  ],
});

defineCard("Arbor Elf", {
  complete: true,
  activated: [
    {
      label: "{T} : dégager une Forêt",
      cost: { tap: true },
      targets: [{ kind: "land", label: "Cible : une Forêt", where: (state, db, iid) => isForest(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.tapped = false;
      },
    },
  ],
});

function coven(db: CardDb, state: GameState, player: number): boolean {
  return new Set(battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => power(db, state, i))).size >= 3;
}
const yourTop = (db: CardDb, state: GameState, me: CardInstance, other: CardInstance) =>
  other.zone === "library" && other.owner === me.controller && state.players[me.controller].library[0] === other.iid;

defineCard("Augur of Autumn", {
  complete: true,
  statics: [
    { label: "Jouer des terrains depuis le dessus de la bibliothèque", appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && isLand(cardData(db, o)), landFromTop: true },
    {
      label: "Coven : lancer des créatures depuis le dessus de la bibliothèque",
      appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && isCreature(cardData(db, o)) && coven(db, s, me.controller),
      castFromTop: true,
    },
  ],
});

defineCard("Avatar of the Resolute", {
  complete: true,
  etb: {
    counters: (db, state, inst) => battlefieldOf(state, inst.controller).filter((i) => i.iid !== inst.iid && isCreature(cardData(db, i)) && (i.counters["+1/+1"] ?? 0) > 0).length,
  },
});

defineCard("Barkhide Troll", {
  complete: true,
  activated: [
    {
      label: "{1}, retirer un marqueur +1/+1 : défense talismanique",
      cost: { mana: "{1}", removeCounters: { kind: "+1/+1", n: 1 } },
      resolve: ({ source }) => {
        if (source?.zone === "battlefield") source.grants.push("Hexproof");
      },
    },
  ],
});

defineCard("Bloated Contaminator", {
  complete: true,
  triggered: [{ label: "Blessures de combat à un joueur : proliférer", event: "combatDamagePlayer", condition: self, resolve: ({ state, controller }) => proliferate(state, controller) }],
});

defineCard("Bramblewood Paragon", {
  complete: true,
  triggered: [
    {
      label: "Un autre Guerrier arrive avec un marqueur +1/+1 de plus",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Warrior");
      },
      resolve: ({ state, event }) => {
        if (alive(state, event.iid)) addCounters(state, event.iid!, "+1/+1", 1);
      },
    },
  ],
  statics: [{ label: "Tes créatures avec un marqueur +1/+1 ont le piétinement", appliesTo: yourCountered, keywords: ["Trample"] }],
});

/** Capacités « {N}, sacrifiez cette créature : choisissez un mode » (Cankerbloom, Insidious Fungus). */
function sacModes(mana: string, third: ActivatedAbility["resolve"], thirdLabel: string): ActivatedAbility[] {
  const destroyIt: ActivatedAbility["resolve"] = ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    if (iid && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
  };
  return [
    { label: `${mana}, sacrifier : détruire un artefact`, cost: { mana, sacrificeSelf: true }, targets: [{ kind: "artifact", label: "Cible : un artefact" }], resolve: destroyIt },
    { label: `${mana}, sacrifier : détruire un enchantement`, cost: { mana, sacrificeSelf: true }, targets: [{ kind: "enchantment", label: "Cible : un enchantement" }], resolve: destroyIt },
    { label: `${mana}, sacrifier : ${thirdLabel}`, cost: { mana, sacrificeSelf: true }, resolve: third },
  ];
}

defineCard("Cankerbloom", { complete: true, activated: sacModes("{1}", ({ state, controller }) => proliferate(state, controller), "proliférer") });

defineCard("Insidious Fungus", {
  complete: true,
  activated: sacModes(
    "{2}",
    ({ db, state, controller }) => {
      drawCards(state, controller, 1);
      const lands = state.players[controller].hand.filter((i) => isLand(cardData(db, state.cards[i])));
      choose(state, controller, "Insidious Fungus : mettre un terrain de ta main sur le champ de bataille (engagé) ?", lands, 0, 1, "landTapped");
    },
    "piocher, puis poser un terrain engagé",
  ),
});

defineChoice("landTapped", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid) return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].tapped = true;
  applyEtbRules(db, state, iid, 0, true);
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille engagé.`);
});

defineCard("Cathedral Acolyte", {
  complete: true,
  statics: [
    {
      label: "Tes créatures avec un marqueur ont ward {1}",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && Object.values(o.counters).some((n) => n > 0),
      ward: 1,
    },
  ],
  activated: [
    {
      label: "{T} : marqueur +1/+1 sur une créature arrivée ce tour-ci",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature arrivée ce tour-ci", where: (state, _db, iid) => state.cards[iid].enteredTurn === state.turn }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Delighted Halfling", { complete: true }); // mana réservé aux sorts légendaires : géré par le moteur

defineCard("Duskshell Crawler", {
  complete: true,
  statics: [{ label: "Tes créatures avec un marqueur +1/+1 ont le piétinement", appliesTo: yourCountered, keywords: ["Trample"] }],
});

defineCard("Endurance", {
  complete: true,
  spell: {
    targets: [],
    summary: "Créature 3/4 flash, portée ; remet un cimetière sous la bibliothèque.",
    alt: [
      {
        key: "evoke",
        label: "Évocation (exiler une carte verte de ta main)",
        cost: "",
        targets: [],
        instant: true,
        additional: { label: "une carte verte de ta main à exiler", zone: "hand", filter: (db, _s, inst) => cardData(db, inst).colors.includes("G") },
      },
    ],
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Un joueur remet son cimetière sous sa bibliothèque",
      event: "etb",
      condition: self,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const p = state.players[t.player];
        const cards = [...p.graveyard];
        shuffle(state, cards);
        for (const iid of cards) moveCard(state, iid, "library", "bottom");
        log(state, `${p.name} met son cimetière (${cards.length} cartes) sous sa bibliothèque.`);
      },
    },
    {
      label: "Évoquée : sacrifiée",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "evoke",
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        moveCard(state, source.iid, "graveyard");
        log(state, "Endurance (évoquée) est sacrifiée.");
      },
    },
  ],
});

defineCard("Fanatic of Rhonas", {
  complete: true,
  activated: [
    {
      label: "Éternalisation {2}{G}{G}",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{2}{G}{G}", exileSelf: true },
      resolve: ({ db, state, controller, item }) => {
        const card = cardData(db, { name: item.name } as CardInstance);
        const tok = tokenDef(card.name, "Token Creature — Zombie Snake Druid", 4, 4, ["B"], card.keywords, card.oracleText);
        createToken(state, controller, tok, 1);
        log(state, `${playerName(state, controller)} crée une copie 4/4 de ${card.name}.`);
      },
    },
  ],
});

defineCard("Frenzied Baloth", { complete: true });
defineCard("Mistcutter Hydra", { complete: true });
defineCard("Thrun, Breaker of Silence", { complete: true }); // ciblage et indestructible : gérés par le moteur
defineCard("Hardened Scales", { complete: true }); // marqueur supplémentaire : géré par le moteur (addCounters)
defineCard("Wild Growth", { complete: true }); // mana supplémentaire : géré par le moteur (tapForMana)
defineCard("Yavimaya, Cradle of Growth", { complete: true }); // terrains Forêts : géré par le moteur (isForest)
defineCard("Traveling Chocobo", {
  complete: true, // le déclenchement supplémentaire est géré par le moteur (events.ts)
  statics: [
    { label: "Jouer des terrains depuis le dessus de la bibliothèque", appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && isLand(cardData(db, o)), landFromTop: true },
    { label: "Lancer des Oiseaux depuis le dessus de la bibliothèque", appliesTo: (db, s, me, o) => yourTop(db, s, me, o) && subtypes(cardData(db, o)).includes("Bird"), castFromTop: true },
  ],
});

defineCard("Gilded Goose", {
  complete: true,
  triggered: [{ label: "Créer une Nourriture", event: "etb", condition: self, resolve: ({ state, controller }) => createFood(state, controller) }],
  activated: [
    { label: "{1}{G}, {T} : créer une Nourriture", cost: { mana: "{1}{G}", tap: true }, resolve: ({ state, controller }) => createFood(state, controller) },
    {
      label: "{T}, sacrifier une Nourriture : un mana de n'importe quelle couleur",
      cost: { tap: true, sacrifice: { n: 1, label: "une Nourriture", filter: (db, _s, inst) => cardData(db, inst).typeLine.includes("Food") } },
      isMana: true,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Gilded Goose : quelle couleur de mana ?", modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "addColor", data: {} }),
    },
  ],
});

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
defineChoice("addColor", (_db, state, player, answer) => {
  state.players[player].manaPool[COLORS[answer.mode ?? 0]]++;
});

defineCard("Food", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : gagner 3 PV",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 3);
        log(state, `${playerName(state, controller)} gagne 3 PV.`);
      },
    },
  ],
});

defineCard("Construct", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par artefact que tu contrôles",
      appliesTo: (db, _s, me, o) => o.iid === me.iid && /gets \+1\/\+1 for each artifact/i.test(cardData(db, me).oracleText),
      power: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isArtifact(cardData(db, i))).length,
      toughness: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isArtifact(cardData(db, i))).length,
    },
  ],
});

defineCard("Goldvein Hydra", {
  complete: true,
  triggered: [
    {
      label: "Meurt : des Trésors engagés égaux à sa force",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller, event }) => createTreasures(state, controller, event.snapshot ? power(db, state, event.snapshot) : 0, true),
    },
  ],
});

defineCard("Icetill Explorer", {
  complete: true,
  statics: [
    {
      label: "Jouer des terrains depuis ton cimetière",
      appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)),
      landFromGraveyard: true,
    },
  ],
  triggered: [
    {
      label: "Atterrissage : meule 1",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        if (top) moveCard(state, top, "graveyard");
      },
    },
  ],
});

defineCard("Kalonian Hydra", {
  complete: true,
  triggered: [{ label: "Attaque : doubler les marqueurs +1/+1 de tes créatures", event: "attacks", condition: self, resolve: ({ db, state, controller }) => doubleAll(db, state, controller) }],
});

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
function linkedTypes(db: CardDb, state: GameState, inst: CardInstance): number {
  const types = new Set<string>();
  for (const iid of inst.linked ?? []) {
    const c = state.cards[iid];
    if (c?.zone === "exile") for (const t of CARD_TYPES) if (cardData(db, c).typeLine.includes(t)) types.add(t);
  }
  return types.size;
}

const GRAVE_TARGET = { kind: "graveyardCard" as const, label: "Cible : une carte dans un cimetière" };

defineCard("Keen-Eyed Curator", {
  complete: true,
  statics: [
    { label: "Quatre types exilés : +4/+4 et piétinement", appliesTo: (db, s, me, o) => o.iid === me.iid && linkedTypes(db, s, me) >= 4, power: 4, toughness: 4, keywords: ["Trample"] },
  ],
  activated: [
    {
      label: "{1} : exiler une carte d'un cimetière",
      cost: { mana: "{1}" },
      targets: [GRAVE_TARGET],
      resolve: ({ state, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "exile");
        if (source?.zone === "battlefield") (source.linked ??= []).push(iid);
        log(state, `${state.cards[iid].name} est exilé.`);
      },
    },
  ],
});

defineCard("Kodama of the West Tree", {
  complete: true,
  statics: [
    {
      label: "Tes créatures modifiées ont le piétinement",
      appliesTo: (db, s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && isModified(s, o),
      keywords: ["Trample"],
    },
  ],
  triggered: [
    {
      label: "Une créature modifiée blesse un joueur : chercher un terrain de base",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isModified(state, c);
      },
      resolve: ({ db, state, controller }) => basicTapped(db, state, controller),
    },
  ],
});

defineCard("Lizard, Connors's Curse", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature devient un Lézard 4/4 sans capacités",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une autre créature" }],
      resolve: ({ state, source, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst || inst.iid === source?.iid) return;
        inst.suppressed = true;
        inst.animated = { power: 4, toughness: 4, type: "Lizard", keywords: [], colors: ["G"], lasting: true };
        log(state, `${inst.name} devient un Lézard vert 4/4 sans capacités.`);
      },
    },
  ],
});

defineCard("Quirion Beastcaller", {
  complete: true,
  triggered: [
    {
      label: "Tu lances une créature : marqueur +1/+1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Meurt : répartir ses marqueurs +1/+1",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ db, state, controller, event }) => distribute(db, state, controller, event.snapshot?.counters["+1/+1"] ?? 0),
    },
  ],
});

function distribute(db: CardDb, state: GameState, player: number, left: number) {
  if (left <= 0) return;
  const options = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
  choose(state, player, `Quirion Beastcaller : un marqueur +1/+1 sur quelle créature ? (encore ${left})`, options, 1, 1, "distribute", { left });
}

defineChoice("distribute", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) addCounters(state, iid, "+1/+1", 1);
  distribute(db, state, player, (data.left as number) - 1);
});

defineCard("Sakura-Tribe Elder", {
  complete: true,
  activated: [{ label: "Se sacrifier : chercher un terrain de base", cost: { sacrificeSelf: true }, resolve: ({ db, state, controller }) => basicTapped(db, state, controller) }],
});

defineCard("Sandman, Shifting Scoundrel", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de tes terrains",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isLand(cardData(db, i))).length,
      toughness: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isLand(cardData(db, i))).length,
    },
  ],
  activated: [
    {
      label: "{3}{G}{G} : revenir du cimetière avec un terrain",
      zone: "graveyard",
      cost: { mana: "{3}{G}{G}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "graveyard") return;
        moveCard(state, source.iid, "battlefield");
        state.cards[source.iid].tapped = true;
        log(state, `${source.name} revient sur le champ de bataille engagé.`);
        const lands = state.players[controller].graveyard.filter((i) => isLand(cardData(db, state.cards[i])));
        choose(state, controller, "Sandman : quel terrain de ton cimetière revient engagé ?", lands, 1, 1, "landTapped");
      },
    },
  ],
});

defineCard("Sazh's Chocobo", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : marqueur +1/+1",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Scavenging Ooze", {
  complete: true,
  activated: [
    {
      label: "{G} : exiler une carte d'un cimetière",
      cost: { mana: "{G}" },
      targets: [GRAVE_TARGET],
      resolve: ({ db, state, controller, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "exile");
        log(state, `${state.cards[iid].name} est exilé.`);
        if (isCreature(cardData(db, state.cards[iid]))) {
          if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
          gainLife(state, controller, 1);
        }
      },
    },
  ],
});

defineCard("Scythecat Cub", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : marqueur +1/+1 (doublé la deuxième fois)",
      event: "landfall",
      condition: yourLandfall,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!alive(state, iid) || !source) return;
        source.activations.cub = (source.activations.cub ?? 0) + 1;
        if (source.activations.cub === 2) doubleCounters(state, iid!);
        else addCounters(state, iid!, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Surrak, Elusive Hunter", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures est ciblée par un adversaire : piocher",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        return !!t && (t.zone === "battlefield" || t.zone === "stack") && t.controller === me.controller && e.controller !== undefined && isOpponent(state, me.controller, e.controller) && isCreature(cardData(db, t));
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Walking Ballista", {
  complete: true,
  activated: [
    {
      label: "{4} : marqueur +1/+1",
      cost: { mana: "{4}" },
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
    {
      label: "Retirer un marqueur +1/+1 : 1 blessure",
      cost: { removeCounters: { kind: "+1/+1", n: 1 } },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => dealDamage(state, db, source ?? null, targets[0], 1),
    },
  ],
});

defineCard("Yorvo, Lord of Garenbrig", {
  complete: true,
  etb: { counters: () => 4 },
  triggered: [
    {
      label: "Une autre créature verte arrive : marqueur(s) +1/+1",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c)) && cardData(db, c).colors.includes("G");
      },
      resolve: ({ db, state, source, event }) => {
        if (!alive(state, source?.iid)) return;
        addCounters(state, source!.iid, "+1/+1", 1);
        const c = alive(state, event.iid);
        if (c && power(db, state, c) > power(db, state, source!)) addCounters(state, source!.iid, "+1/+1", 1);
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Green Sun's Zenith", {
  targets: [],
  summary: "Cherche une créature verte de valeur de mana X ou moins et la met sur le champ de bataille.",
  resolve: ({ db, state, controller, item }) => {
    searchLibrary(db, state, controller, (c) => isCreature(c) && c.colors.includes("G") && c.cmc <= item.x, { to: "battlefield", prompt: `Choisis une créature verte de valeur de mana ${item.x} ou moins.` });
    if (item.iid && state.cards[item.iid]?.zone === "stack") {
      moveCard(state, item.iid, "library");
      shuffle(state, state.players[controller].library);
    }
  },
});

spell("Crop Rotation", {
  targets: [],
  additional: { label: "un terrain à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isLand(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier un terrain. Cherche un terrain et le met sur le champ de bataille.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, landFilter("land"), { to: "battlefield", prompt: "Choisis un terrain." }),
});

spell("Legolas's Quick Reflexes", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Dégage une créature ; elle gagne portée, défense talismanique, et inflige sa force quand elle s'engage.",
  resolve: ({ state, targets }) => {
    const inst = alive(state, targetCard(targets[0]));
    if (!inst) return;
    inst.tapped = false;
    inst.grants.push("Reach", "Hexproof", "Legolas");
  },
});

spell("Origin of Metalbending", {
  targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
  alt: [
    {
      key: "counter",
      label: "Mode 2 : marqueur +1/+1 et indestructible",
      cost: "{1}{G}",
      instant: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (!inst) return;
        addCounters(state, inst.iid, "+1/+1", 1);
        inst.grants.push("Indestructible");
      },
    },
  ],
  summary: "Détruit un artefact ou un enchantement (ou : marqueur +1/+1 et indestructible).",
  resolve: ({ db, state, targets }) => {
    const iid = targetCard(targets[0]);
    if (iid && destroy(state, db, iid)) log(state, `${state.cards[iid]?.name ?? "Le jeton"} est détruit.`);
  },
});

spell("Ram Through", {
  targets: [
    { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
    { kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" },
  ],
  summary: "Ta créature inflige des blessures égales à sa force ; avec le piétinement, l'excédent va au contrôleur.",
  resolve: ({ db, state, targets }) => {
    const mine = alive(state, targetCard(targets[0]));
    const theirs = alive(state, targetCard(targets[1]));
    if (!mine || !theirs) return;
    const n = power(db, state, mine);
    const trample = mine.grants.includes("Trample") || cardData(db, mine).keywords.includes("Trample") || hasKw(db, state, mine, "Trample");
    const lethal = Math.max(0, toughness(db, state, theirs) - theirs.damage);
    const toCreature = trample ? Math.min(n, lethal) : n;
    const owner = theirs.controller;
    dealDamage(state, db, mine, { kind: "card", iid: theirs.iid }, toCreature);
    if (trample && n > toCreature) dealDamage(state, db, mine, { kind: "player", player: owner }, n - toCreature);
  },
});

import { hasKeyword as hasKw } from "../characteristics.ts";

spell("Worldly Tutor", {
  targets: [],
  summary: "Cherche une créature et la met sur le dessus de ta bibliothèque.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c), { to: "library-top", reveal: true, prompt: "Choisis une créature (elle ira sur le dessus)." }),
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Agatha's Soul Cauldron", {
  complete: true, // capacités données et mana de n'importe quelle couleur : gérés par le moteur
  activated: [
    {
      label: "{T} : exiler une carte d'un cimetière",
      cost: { tap: true },
      targets: [GRAVE_TARGET],
      resolve: ({ db, state, controller, source, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "exile");
        if (source?.zone === "battlefield") (source.linked ??= []).push(iid);
        log(state, `${state.cards[iid].name} est exilé avec Agatha's Soul Cauldron.`);
        if (isCreature(cardData(db, state.cards[iid]))) {
          const options = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
          choose(state, controller, "Agatha's Soul Cauldron : marqueur +1/+1 sur quelle créature ?", options, 1, 1, "counterOn");
        }
      },
    },
  ],
});

defineChoice("counterOn", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) addCounters(state, iid, "+1/+1", 1);
});

defineCard("Hunter's Bow", {
  complete: true,
  statics: [{ label: "La créature équipée a ward {2}", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, ward: 2 }],
  triggered: [
    {
      label: "S'attacher à une créature, qui blesse une créature adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const host = alive(state, targetCard(targets[0]));
        if (!host || source?.zone !== "battlefield") return;
        source.attachedTo = host.iid;
        log(state, `${source.name} est attaché à ${host.name}.`);
        const options = state.battlefield.filter((i) => state.cards[i].controller !== controller && isCreature(cardData(db, state.cards[i])));
        choose(state, controller, `${host.name} inflige des blessures égales à sa force à quelle créature ?`, options, 0, 1, "bowHit", { host: host.iid });
      },
    },
  ],
});

defineChoice("bowHit", (db, state, _p, answer, data) => {
  const host = alive(state, data.host as string);
  const iid = answer.iids?.[0];
  if (host && iid) dealDamage(state, db, host, { kind: "card", iid }, power(db, state, host));
});

defineCard("Ozolith, the Shattered Spire", {
  complete: true,
  activated: [
    {
      label: "{1}{G}, {T} : marqueur +1/+1 sur un artefact ou une créature",
      cost: { mana: "{1}{G}", tap: true },
      sorcery: true,
      targets: [{ kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (alive(state, iid)) addCounters(state, iid!, "+1/+1", 1);
      },
    },
    // Cyclage {2} : reconnu par le compilateur.
  ],
});

defineCard("Shadowspear", {
  complete: true,
  activated: [
    {
      label: "{1} : les permanents adverses perdent défense talismanique et indestructible",
      cost: { mana: "{1}" },
      resolve: ({ state, controller }) => {
        for (const iid of state.battlefield) if (isOpponent(state, controller, state.cards[iid].controller)) state.cards[iid].grants.push("NoProtection");
        log(state, "Les permanents adverses perdent la défense talismanique et l'indestructible jusqu'à la fin du tour.");
      },
    },
  ],
});

defineCard("Skullclamp", {
  complete: true,
  triggered: [
    {
      label: "La créature équipée meurt : piocher deux cartes",
      event: "dies",
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid),
      resolve: ({ state, controller }) => drawCards(state, controller, 2),
    },
  ],
});

defineCard("The Great Henge", {
  complete: true,
  selfReduction: (db, state, player) => Math.max(0, ...battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => power(db, state, i))),
  triggered: [
    {
      label: "Une créature non-jeton arrive : marqueur +1/+1 et piocher",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && !c.isToken && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller, event }) => {
        if (alive(state, event.iid)) addCounters(state, event.iid!, "+1/+1", 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

const jitteMode = (label: string, extra: Partial<ActivatedAbility>, resolve: ActivatedAbility["resolve"]): ActivatedAbility => ({
  label: `Retirer un marqueur de charge : ${label}`,
  cost: { removeCounters: { kind: "charge", n: 1 } },
  ...extra,
  resolve,
});

defineCard("Umezawa's Jitte", {
  complete: true,
  triggered: [
    {
      label: "La créature équipée inflige des blessures de combat : deux marqueurs de charge",
      event: "damage",
      condition: (_db, state, me, e) => !!e.combat && !!me.attachedTo && e.iid === me.attachedTo && !state.triggers.some((t) => t.source === me.iid),
      resolve: ({ state, source }) => {
        if (alive(state, source?.iid)) addCounters(state, source!.iid, "charge", 2);
      },
    },
  ],
  activated: [
    jitteMode("la créature équipée gagne +2/+2", {}, ({ state, source }) => {
      const host = alive(state, source?.attachedTo);
      if (host) host.boost = [host.boost[0] + 2, host.boost[1] + 2];
    }),
    jitteMode("une créature prend -1/-1", { targets: [{ kind: "creature", label: "Cible : une créature" }] }, ({ state, targets }) => {
      const inst = alive(state, targetCard(targets[0]));
      if (inst) inst.boost = [inst.boost[0] - 1, inst.boost[1] - 1];
    }),
    jitteMode("gagner 2 PV", {}, ({ state, controller }) => gainLife(state, controller, 2)),
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Earthbender Ascension", {
  complete: true,
  triggered: [
    {
      label: "Earthbend 2, puis chercher un terrain de base",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        earthbend(db, state, controller, 2);
        basicTapped(db, state, controller);
      },
    },
    {
      label: "Atterrissage : marqueur de quête",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ db, state, controller, source }) => {
        if (!alive(state, source?.iid)) return;
        addCounters(state, source!.iid, "quest", 1);
        if ((source!.counters.quest ?? 0) < 4) return;
        const options = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Earthbender Ascension : marqueur +1/+1 et piétinement sur quelle créature ?", options, 1, 1, "counterTrample");
      },
    },
  ],
});

defineChoice("counterTrample", (_db, state, _p, answer) => {
  const inst = alive(state, answer.iids?.[0]);
  if (!inst) return;
  addCounters(state, inst.iid, "+1/+1", 1);
  inst.grants.push("Trample");
});

const bigCreature = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).some((i) => isCreature(cardData(db, i)) && power(db, state, i) >= 4);

defineCard("Garruk's Uprising", {
  complete: true,
  triggered: [
    {
      label: "Arrive : piocher si tu as une créature de force 4 ou plus",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        if (bigCreature(db, state, controller)) drawCards(state, controller, 1);
      },
    },
    {
      label: "Une créature de force 4 ou plus arrive : piocher",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isCreature(cardData(db, c)) && power(db, state, c) >= 4;
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Utopia Sprawl", {
  complete: true, // mana supplémentaire : géré par le moteur (tapForMana)
  spell: {
    targets: [{ kind: "land", label: "Cible : une Forêt à enchanter", where: (state, db, iid) => isForest(db, state, state.cards[iid]) }],
    summary: "Aura (enchanter une Forêt) : un mana de plus de la couleur choisie.",
    resolve: ({ state, item, targets, controller }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const t = targets[0];
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "card") return;
      aura.attachedTo = t.iid;
      ask(state, { kind: "chooseMode", player: controller, prompt: "Utopia Sprawl : quelle couleur ?", modes: ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], key: "sprawlColor", data: { iid: aura.iid } });
    },
  },
});

defineChoice("sprawlColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenColor = COLORS[answer.mode ?? 4];
  log(state, `${inst.name} : couleur choisie ${["blanc", "bleu", "noir", "rouge", "vert"][COLORS.indexOf(inst.chosenColor)]}.`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Ba Sing Se", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).some((i) => cardData(db, i).typeLine.includes("Basic")) },
  activated: [{ label: "{2}{G}, {T} : earthbend 2", cost: { mana: "{2}{G}", tap: true }, sorcery: true, resolve: ({ db, state, controller }) => earthbend(db, state, controller, 2) }],
});

const pumpType = (type: string): ActivatedAbility["resolve"] => ({ state, targets }) => {
  const inst = alive(state, targetCard(targets[0]));
  if (inst) inst.boost = [inst.boost[0] + 1, inst.boost[1] + 1];
  void type;
};

defineCard("Blinkmoth Nexus", {
  complete: true,
  activated: [
    animate("{1} : devient un Blinkmoth 1/1 volant", "{1}", { power: 1, toughness: 1, type: "Blinkmoth", keywords: ["Flying"], artifact: true }),
    {
      label: "{1}, {T} : un Blinkmoth gagne +1/+1",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "creature", label: "Cible : un Blinkmoth", where: (state, db, iid) => hasCreatureType(db, state, state.cards[iid], "Blinkmoth") }],
      resolve: pumpType("Blinkmoth"),
    },
  ],
});

defineCard("Mishra's Factory", {
  complete: true,
  activated: [
    animate("{1} : devient un Assembly-Worker 2/2", "{1}", { power: 2, toughness: 2, type: "Assembly-Worker", keywords: [], artifact: true }),
    {
      label: "{T} : un Assembly-Worker gagne +1/+1",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : un Assembly-Worker", where: (state, db, iid) => hasCreatureType(db, state, state.cards[iid], "Assembly-Worker") }],
      resolve: pumpType("Assembly-Worker"),
    },
  ],
});

defineCard("Treetop Village", {
  complete: true,
  activated: [animate("{1}{G} : devient un Singe 3/3 piétinement", "{1}{G}", { power: 3, toughness: 3, type: "Ape", keywords: ["Trample"], colors: ["G"] })],
});

defineCard("Lair of the Hydra", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => isLand(cardData(db, i))).length <= 2 },
  activated: [
    {
      label: "{X}{G} : devient une Hydre X/X",
      cost: { mana: "{X}{G}" },
      restriction: () => null,
      resolve: ({ state, source, x }) => {
        if (source?.zone !== "battlefield" || x < 1) return;
        source.animated = { power: x, toughness: x, type: "Hydra", keywords: [], colors: ["G"] };
        log(state, `${source.name} devient une Hydre ${x}/${x}.`);
      },
    },
  ],
});

defineCard("Boseiju, Who Endures", {
  complete: true,
  activated: [
    {
      label: "Canalisation {1}{G} : détruire un artefact, un enchantement ou un terrain non-base adverse",
      zone: "hand",
      cost: { mana: "{1}{G}", discardSelf: true },
      costFor: (db, state, inst) => {
        const legends = battlefieldOf(state, inst.owner).filter((i) => isCreature(cardData(db, i)) && isLegendary(cardData(db, i))).length;
        return { mana: legends >= 1 ? "{G}" : "{1}{G}", discardSelf: true };
      },
      targets: [{ kind: "artifactEnchantmentNonbasicOpponent", label: "Cible : un artefact, un enchantement ou un terrain non-base adverse" }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || !alive(state, iid)) return;
        const { controller: who, name } = state.cards[iid];
        if (!destroy(state, db, iid)) return;
        log(state, `${name} est détruit.`);
        askYesNo(state, who, "Boseiju : chercher un terrain ayant un type de terrain de base ?", "basicTypeLand", {});
      },
    },
  ],
});

const BASIC_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
defineChoice("basicTypeLand", (db, state, player, answer) => {
  if (!answer.yes) return;
  searchLibrary(db, state, player, (c) => isLand(c) && BASIC_TYPES.some((t) => c.typeLine.includes(t)), { to: "battlefield", prompt: "Choisis un terrain ayant un type de terrain de base." });
});

defineCard("Cabaretti Courtyard", {
  complete: true,
  triggered: [
    {
      label: "Se sacrifier : chercher une Montagne, Forêt ou Plaine de base, gagner 1 PV",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!alive(state, source?.iid)) return;
        moveCard(state, source!.iid, "graveyard");
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic") && ["Mountain", "Forest", "Plains"].some((t) => c.typeLine.includes(t)), {
          to: "battlefield",
          tapped: true,
          prompt: "Choisis une Montagne, une Forêt ou une Plaine de base.",
        });
        gainLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Gemstone Caverns", { complete: true }); // mise en jeu de départ et mana : gérés par le moteur
defineChoice("gemstone", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].sick = false;
  state.cards[iid].counters.luck = 1;
  log(state, `${playerName(state, player)} commence avec Gemstone Caverns sur le champ de bataille.`);
  const hand = state.players[player].hand;
  choose(state, player, "Gemstone Caverns : exile une carte de ta main.", hand, 1, 1, "exileChosen");
  void db;
});

defineCard("Ghost Quarter", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : détruire un terrain",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "land", label: "Cible : un terrain" }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || !alive(state, iid)) return;
        const { controller: who, name } = state.cards[iid];
        if (!destroy(state, db, iid)) return;
        log(state, `${name} est détruit.`);
        askYesNo(state, who, "Ghost Quarter : chercher un terrain de base ?", "basicLand", {});
      },
    },
  ],
});

defineChoice("basicLand", (db, state, player, answer) => {
  if (answer.yes) searchLibrary(db, state, player, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", prompt: "Choisis un terrain de base." });
});

defineCard("Gingerbread Cabin", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => isForest(db, state, i)).length >= 3 },
  triggered: [
    {
      label: "Arrive dégagé : créer une Nourriture",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      resolve: ({ state, controller }) => createFood(state, controller),
    },
  ],
});

defineCard("Urza's Saga", {
  complete: true,
  etb: { saga: 3 },
  activated: [
    {
      label: "{2}, {T} : créer un Construct",
      cost: { mana: "{2}", tap: true },
      restriction: (_db, _s, inst) => ((inst.counters.lore ?? 0) >= 2 ? null : "Disponible à partir du chapitre II."),
      resolve: ({ state, controller }) => {
        createToken(state, controller, CONSTRUCT, 1);
        log(state, `${playerName(state, controller)} crée un Construct.`);
      },
    },
  ],
  triggered: [
    {
      label: "Chapitre III : chercher un artefact de coût {0} ou {1}",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (e.amount ?? 0) === 3,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => isArtifact(c) && (c.manaCost === "{0}" || c.manaCost === "{1}"), { to: "battlefield", prompt: "Choisis un artefact de coût {0} ou {1}." }),
    },
  ],
});

defineCard("Yavimaya Hollow", {
  complete: true,
  activated: [
    {
      label: "{G}, {T} : régénérer une créature",
      cost: { mana: "{G}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const inst = alive(state, targetCard(targets[0]));
        if (inst) inst.regen = (inst.regen ?? 0) + 1;
      },
    },
  ],
});

void isEnchantment;
void isInstant;
void isSorcery;
void isPlaneswalker;
