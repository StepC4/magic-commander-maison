// Cartes du deck « Hakbal of the Surging Soul » (ondins qui explorent).
// Ailleurs : explorer (cards/lib/library.ts, avec Topography Tracker), taxe de Kopala (ward.ts, game/stack.ts,
// game/abilities.ts), épuisement (game/abilities.ts), Île imposée (characteristics.ts, game/lands.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemTrigger, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isLand, isLandType, power } from "../characteristics.ts";
import { adapt, ask } from "../effects.ts";
import { askYesNo, counterItem } from "../game.ts";
import { addCounters, destroy, drawCards, gainLife, log, moveCard, playerName, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { encore } from "./ashling.ts";
import {
  alive, choose, counterUnlessPays, delay, explore, exploreAll, make, modalSpell, orderCards, putOnto, self, spell, targetCard, targetSpellItem,
} from "./lib/index.ts";

// ───────────────────────── Aides ─────────────────────────

const isMerfolk = (db: CardDb, state: GameState, c: CardInstance) => hasCreatureType(db, state, c, "Merfolk");
const myMerfolk = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => isMerfolk(db, state, c) && isCreature(cardData(db, c))).map((c) => c.iid);
const otherMine = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isMerfolk(db, state, o);
const landsInHand = (db: CardDb, state: GameState, player: number) => state.players[player].hand.filter((i) => isLand(cardData(db, state.cards[i])));

const FISH = tokenDef("Merfolk", "Token Creature — Merfolk", 1, 1, ["U"], ["Hexproof"]);
const SCION = tokenDef("Scion of the Deep", "Token Legendary Creature — Octopus", 8, 8, ["U"]);
const MAP = tokenDef("Map", "Token Artifact — Map", null, null, [], [], "{1}, {T}, Sacrifice this artifact: Target creature you control explores. Activate only as a sorcery.");

const exploresOnEntry = (name: string) =>
  defineCard(name, {
    complete: true,
    triggered: [{ label: "Arrive : explore", event: "etb", condition: self, resolve: ({ db, state, source }) => void (source && explore(db, state, source.iid)) }],
  });
exploresOnEntry("Cenote Scout");
exploresOnEntry("River Herald Scout");
exploresOnEntry("Merfolk Branchwalker");

/** Mettre un terrain de la main sur le champ de bataille (engagé ou non). */
function putLand(db: CardDb, state: GameState, player: number, iid: string | undefined, tapped = false): boolean {
  if (!iid || state.cards[iid]?.zone !== "hand" || !isLand(cardData(db, state.cards[iid]))) return false;
  log(state, `${playerName(state, player)} met ${state.cards[iid].name} sur le champ de bataille${tapped ? " engagé" : ""}.`);
  putOnto(db, state, iid, player);
  const landed = alive(state, iid);
  if (tapped && landed) landed.tapped = true;
  return true;
}

// ───────────────────────── Commandant et créatures ─────────────────────────

defineCard("Hakbal of the Surging Soul", {
  complete: true,
  triggered: [
    {
      label: "Début de ton combat : chaque Ondin que tu contrôles explore",
      event: "beginCombat",
      condition: (_db, state, me) => state.activePlayer === me.controller,
      resolve: ({ db, state, controller }) => exploreAll(db, state, myMerfolk(db, state, controller)),
    },
    {
      label: "Attaque : tu peux mettre un terrain de ta main en jeu ; sinon pioche",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = landsInHand(db, state, controller);
        if (!lands.length) return void drawCards(state, controller, 1);
        choose(state, controller, "Hakbal : mettre quel terrain de ta main sur le champ de bataille ? (aucun : tu pioches)", lands, 0, 1, "hkHakbal");
      },
    },
  ],
});
defineChoice("hkHakbal", (db, state, player, answer) => {
  if (!putLand(db, state, player, answer.iids?.[0])) drawCards(state, player, 1);
});

defineCard("Attuma, Atlantean Warlord", {
  complete: true,
  statics: [{ label: "Tes autres Ondins ont +1/+1", appliesTo: (db, state, me, o) => otherMine(db, state, me, o), power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Tes Ondins attaquent un joueur : pioche une carte",
      event: "attacks",
      condition: (db, state, me, e) => {
        const a = e.iid ? state.cards[e.iid] : undefined;
        if (!a || a.controller !== me.controller || !isMerfolk(db, state, a) || e.target) return false;
        // Une seule fois par joueur attaqué : seul le premier Ondin qui l'attaque compte.
        const first = state.combat?.attacks.find((x) => x.defender === e.defender && !x.planeswalker && state.cards[x.attacker]?.controller === me.controller && isMerfolk(db, state, state.cards[x.attacker]));
        return first?.attacker === e.iid;
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Benthic Biomancer", {
  complete: true,
  activated: [{ label: "{1}{U} : Adaptation 1", cost: { mana: "{1}{U}" }, resolve: ({ state, source }) => adapt(state, source?.iid, 1) }],
  triggered: [
    {
      label: "Des marqueurs +1/+1 sont mis dessus : pioche puis défausse",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "+1/+1",
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        discard(state, controller, 1, "Benthic Biomancer");
      },
    },
  ],
});

function discard(state: GameState, player: number, n: number, who: string) {
  const hand = [...state.players[player].hand];
  const k = Math.min(n, hand.length);
  if (k) choose(state, player, `${who} : défausse ${k} carte(s).`, hand, k, k, "hkDiscard");
}
defineChoice("hkDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});

defineCard("Burgeoning", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire joue un terrain : tu peux mettre un terrain de ta main en jeu",
      event: "landPlayed",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ db, state, controller }) => {
        const lands = landsInHand(db, state, controller);
        if (lands.length) choose(state, controller, "Burgeoning : mettre quel terrain sur le champ de bataille ? (facultatif)", lands, 0, 1, "hkBurgeon");
      },
    },
  ],
});
defineChoice("hkBurgeon", (db, state, player, answer) => void putLand(db, state, player, answer.iids?.[0]));

defineCard("Cold-Eyed Selkie", {
  complete: true, // traversée des îles : mot-clé de la carte
  triggered: [
    {
      label: "Blesse un joueur au combat : tu peux piocher autant de cartes",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => {
        const n = event.amount ?? 0;
        if (n > 0) askYesNo(state, controller, `Cold-Eyed Selkie : piocher ${n} carte(s) ?`, "hkSelkie", { n });
      },
    },
  ],
});
defineChoice("hkSelkie", (_db, state, player, answer, data) => void (answer.yes && drawCards(state, player, data.n as number)));

defineCard("Kiora, the Rising Tide", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pioche deux cartes puis défausse deux cartes",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 2);
        discard(state, controller, 2, "Kiora");
      },
    },
    {
      label: "Seuil : attaque avec sept cartes au cimetière, tu peux créer Scion of the Deep (8/8)",
      event: "attacks",
      condition: (_db, state, me, e) => e.iid === me.iid && state.players[me.controller].graveyard.length >= 7,
      resolve: ({ state, controller }) => {
        if (state.players[controller].graveyard.length >= 7) askYesNo(state, controller, "Kiora : créer Scion of the Deep, une Pieuvre légendaire 8/8 ?", "hkScion", {});
      },
    },
  ],
});
defineChoice("hkScion", (_db, state, player, answer) => void (answer.yes && make(state, player, SCION)));

defineCard("Kopala, Warden of Waves", { complete: true }); // taxe de ciblage : ward.ts (kopalaTax)

defineCard("Lord of Atlantis", {
  complete: true,
  statics: [
    {
      label: "Les autres Ondins ont +1/+1 et la traversée des îles",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && isCreature(cardData(db, o)) && isMerfolk(db, state, o),
      power: 1,
      toughness: 1,
      keywords: ["Islandwalk"],
    },
  ],
});

defineCard("Mindspring Merfolk", {
  complete: true,
  activated: [
    {
      label: "Épuisement {X}{U}{U}, {T} : pioche X cartes, un marqueur +1/+1 sur chacun de tes Ondins",
      cost: { mana: "{X}{U}{U}", tap: true },
      exhaust: true,
      resolve: ({ db, state, controller, x }) => {
        if (x > 0) drawCards(state, controller, x);
        for (const iid of myMerfolk(db, state, controller)) addCounters(state, iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Mist Dancer", {
  complete: true,
  statics: [{ label: "Tes autres Ondins ont +1/+0 et le vol", appliesTo: (db, state, me, o) => otherMine(db, state, me, o), power: 1, keywords: ["Flying"] }],
  activated: [encore("{5}{U}{U}")],
});

defineCard("Namor the Sub-Mariner", {
  complete: true,
  statics: [{ label: "Force égale au nombre d'Ondins que tu contrôles", appliesTo: (_db, _s, me, o) => o.iid === me.iid, power: (db, state, me) => myMerfolk(db, state, me.controller).length }],
  triggered: [
    {
      label: "Sort non-créature avec du mana bleu : autant de jetons Ondin 1/1",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && !isCreature(cardData(db, state.cards[e.iid])) && /\{[^}]*U[^}]*\}/.test(cardData(db, state.cards[e.iid]).manaCost),
      resolve: ({ db, state, controller, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        const n = c ? (cardData(db, c).manaCost.match(/\{[^}]*U[^}]*\}/g)?.length ?? 0) : 0;
        if (n) make(state, controller, FISH, n);
      },
    },
  ],
});

defineCard("Nicanzil, Current Conductor", {
  complete: true,
  triggered: [
    {
      label: "Ta créature explore un terrain : tu peux mettre un terrain de ta main en jeu, engagé",
      event: "explored",
      condition: (_db, _s, me, e) => e.player === me.controller && e.amount === 1,
      resolve: ({ db, state, controller }) => {
        const lands = landsInHand(db, state, controller);
        if (lands.length) choose(state, controller, "Nicanzil : mettre quel terrain sur le champ de bataille, engagé ? (facultatif)", lands, 0, 1, "hkNicanzil");
      },
    },
    {
      label: "Ta créature explore autre chose qu'un terrain : un marqueur +1/+1 sur Nicanzil",
      event: "explored",
      condition: (_db, _s, me, e) => e.player === me.controller && e.amount === 0,
      resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1)),
    },
  ],
});
defineChoice("hkNicanzil", (db, state, player, answer) => void putLand(db, state, player, answer.iids?.[0], true));

const BASIC_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
const LAND: TargetSpec = { kind: "land", label: "Cible : un terrain" };
defineCard("Reef Shaman", {
  complete: true,
  activated: [
    {
      label: "{T} : un terrain devient du type de base de ton choix jusqu'à la fin du tour",
      cost: { tap: true },
      targets: [LAND],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || !alive(state, iid)) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: `Reef Shaman : ${state.cards[iid].name} devient…`, modes: ["Plaine", "Île", "Marais", "Montagne", "Forêt"], key: "hkReef", data: { iid } } as never);
      },
    },
  ],
});
defineChoice("hkReef", (_db, state, _p, answer, data) => {
  const c = alive(state, data.iid as string);
  const type = BASIC_TYPES[answer.mode ?? 1];
  if (!c) return;
  c.grants = c.grants.filter((g) => !g.startsWith("LandType:"));
  c.grants.push(`LandType:${type}`);
  log(state, `${c.name} devient un terrain de type ${type} jusqu'à la fin du tour.`);
});

defineCard("Seafloor Oracle", {
  complete: true,
  triggered: [
    {
      label: "Un de tes Ondins blesse un joueur au combat : pioche une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isMerfolk(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

const mapMaker = (label: string, event: "etb" | "attacks"): TriggeredAbility => ({
  label,
  event,
  condition: self,
  resolve: ({ state, controller }) => void make(state, controller, MAP),
});
defineCard("Sentinel of the Nameless City", {
  complete: true, // vigilance : mot-clé de la carte
  triggered: [mapMaker("Arrive : un jeton Carte", "etb"), mapMaker("Attaque : un jeton Carte", "attacks")],
});
defineCard("Topography Tracker", {
  complete: true, // l'exploration doublée : cards/lib/library.ts
  triggered: [mapMaker("Arrive : un jeton Carte", "etb")],
});

defineCard("Stonybrook Banneret", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts d'Ondin et de Sorcier coûtent {1} de moins",
      amount: (db, state, _me, s) => (hasCreatureType(db, state, s, "Merfolk") || hasCreatureType(db, state, s, "Wizard") ? 1 : 0),
    },
  ],
});

defineCard("Svyelun of Sea and Sky", {
  complete: true,
  statics: [
    {
      label: "Indestructible avec au moins deux autres Ondins",
      appliesTo: (db, state, me, o) => o.iid === me.iid && state.battlefield.filter((i) => i !== me.iid && state.cards[i].controller === me.controller && isMerfolk(db, state, state.cards[i])).length >= 2,
      keywords: ["Indestructible"],
    },
    { label: "Tes autres Ondins ont ward {1}", appliesTo: (db, state, me, o) => otherMine(db, state, me, o), ward: 1 },
  ],
  triggered: [{ label: "Attaque : pioche une carte", event: "attacks", condition: self, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

defineCard("Tatyova, Benthic Druid", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : gagne 1 PV et pioche une carte",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Tide Shaper", {
  complete: true,
  spell: { targets: [], summary: "Kicker {1}.", alt: [{ key: "kicked", label: "Avec kicker {1}", cost: "{1}{U}", targets: [] }], resolve: () => undefined },
  statics: [
    {
      label: "+1/+1 tant qu'un adversaire contrôle une Île",
      appliesTo: (db, state, me, o) => o.iid === me.iid && state.battlefield.some((i) => isOpponent(state, me.controller, state.cards[i].controller) && isLand(cardData(db, state.cards[i])) && isLandType(db, state, state.cards[i], "Island")),
      power: 1,
      toughness: 1,
    },
  ],
  triggered: [
    {
      label: "Arrive (kické) : un terrain devient une Île tant que Tide Shaper reste en jeu",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "kicked",
      targets: [LAND],
      resolve: ({ state, source, targets }) => {
        const land = alive(state, targetCard(targets[0]));
        if (!land || source?.zone !== "battlefield") return;
        land.tideIsland = source.iid;
        log(state, `${land.name} devient une Île tant que Tide Shaper reste en jeu.`);
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Deeproot Pilgrimage", {
  complete: true,
  triggered: [
    {
      label: "Tes Ondins non-jetons sont engagés : un jeton Ondin avec la défense contre les maléfices",
      event: "tapped",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        // « Un ou plusieurs » : un seul déclenchement pour un même groupe d'engagements.
        return !!c && c.controller === me.controller && !c.isToken && isMerfolk(db, state, c) && !state.triggers.some((t) => t.source === me.iid);
      },
      resolve: ({ state, controller }) => void make(state, controller, FISH),
    },
  ],
});

defineCard("Deeproot Waters", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort d'Ondin : un jeton Ondin avec la défense contre les maléfices",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isMerfolk(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => void make(state, controller, FISH),
    },
  ],
});

defineCard("Sphere Grid", {
  complete: true,
  triggered: [
    {
      label: "Ta créature blesse un joueur au combat : un marqueur +1/+1 sur elle",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, event }) => void (event.iid && alive(state, event.iid) && addCounters(state, event.iid, "+1/+1", 1)),
    },
  ],
  statics: [
    {
      label: "Tes créatures avec des marqueurs +1/+1 ont la portée et le piétinement",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && (o.counters["+1/+1"] ?? 0) > 0 && isCreature(cardData(db, o)),
      keywords: ["Reach", "Trample"],
    },
  ],
});

// ───────────────────────── Saga ─────────────────────────

const SEA = ["Kraken", "Leviathan", "Merfolk", "Octopus", "Serpent"];
const isSea = (db: CardDb, state: GameState, c: CardInstance) => SEA.some((t) => hasCreatureType(db, state, c, t));
const chapter = (...n: number[]) => (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid && n.includes(me.counters.lore ?? 0);
defineCard("Summon: Leviathan", {
  complete: true, // ward {2} : texte de la carte
  etb: { saga: 3 },
  triggered: [
    {
      label: "I — renvoie en main chaque créature qui n'est pas Kraken, Léviathan, Ondin, Pieuvre ou Serpent",
      event: "lore",
      condition: chapter(1),
      resolve: ({ db, state }) => {
        const back = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && !isSea(db, state, state.cards[i]));
        for (const iid of back) moveCard(state, iid, "hand");
        log(state, `Summon: Leviathan renvoie ${back.length} créature(s) en main.`);
      },
    },
    {
      label: "II, III — jusqu'à la fin du tour, chaque attaque d'un monstre marin te fait piocher",
      event: "lore",
      condition: chapter(2, 3),
      resolve: ({ state, controller }) => {
        const emblems = (state.players[controller].emblems ??= []);
        if (!emblems.includes("hkLevi")) emblems.push("hkLevi");
        delay(state, "hkLeviTurn", controller, {});
      },
    },
  ],
});
defineChoice("hkLeviTurn", () => undefined);
defineEmblemTrigger("hkLevi", {
  label: "Summon: Leviathan : un monstre marin attaque, pioche une carte",
  event: "attacks",
  condition: (db, state, player, e) => {
    const o = e.iid ? state.cards[e.iid] : undefined;
    return !!o && isSea(db, state, o) && (state.delayed ?? []).some((d) => d.key === "hkLeviTurn" && d.controller === player);
  },
  resolve: ({ state, controller }) => void drawCards(state, controller, 1),
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const collective = modalSpell({
  cost: "{1}{G}",
  instant: true,
  pick: "any",
  costOf: (combo) => `{1}{G}${"{G}".repeat(combo.length - 1)}`,
  summary: "Surenchère {G} : détruire un artefact, un enchantement, ou donner défense contre les maléfices et indestructible.",
  modes: [
    { name: "Détruire un artefact", targets: [{ kind: "artifact", label: "Cible : un artefact" }], run: ({ db, state }, t) => destroyTarget(db, state, targetCard(t[0])) },
    { name: "Détruire un enchantement", targets: [{ kind: "enchantment", label: "Cible : un enchantement" }], run: ({ db, state }, t) => destroyTarget(db, state, targetCard(t[0])) },
    {
      name: "Défense contre les maléfices et indestructible",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      run: ({ state }, t) => void alive(state, targetCard(t[0]))?.grants.push("Hexproof", "Indestructible"),
    },
  ],
});
function destroyTarget(db: CardDb, state: GameState, iid: string | null) {
  if (iid && alive(state, iid)) destroy(state, db, iid);
}
spell("Collective Resistance", collective);

spell("Dig Through Time", {
  targets: [],
  delve: true,
  summary: "Delve. Regarde les sept cartes du dessus : deux en main, le reste au-dessous.",
  resolve: ({ state, controller }) => {
    const top = state.players[controller].library.slice(0, 7);
    if (!top.length) return;
    const n = Math.min(2, top.length);
    choose(state, controller, "Dig Through Time : quelles cartes prendre en main ?", top, n, n, "hkDig", { top });
  },
});
defineChoice("hkDig", (_db, state, player, answer, data) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  for (const iid of chosen) moveCard(state, iid, "hand");
  const rest = (data.top as string[]).filter((i) => !chosen.includes(i) && state.cards[i]?.zone === "library");
  if (rest.length) orderCards(state, player, rest, "bottom");
});

const NONCREATURE: TargetSpec = { kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) };
spell("Stubborn Denial", {
  targets: [NONCREATURE],
  summary: "Contrecarre un sort non-créature à moins de payer {1} ; férocité : contrecarre-le.",
  resolve: ({ db, state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (!item) return;
    const ferocious = battlefieldOf(state, controller).some((c) => isCreature(cardData(db, c)) && power(db, state, c) >= 4);
    if (ferocious) counterItem(db, state, item);
    else counterUnlessPays(state, item, "{1}", "Stubborn Denial");
  },
});

spell("Temporal Trespass", {
  targets: [],
  delve: true,
  summary: "Delve. Un tour supplémentaire, puis exile Temporal Trespass.",
  resolve: ({ state, controller, item }) => {
    (state.extraTurns ??= []).unshift(controller);
    log(state, `${playerName(state, controller)} jouera un tour supplémentaire.`);
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});

