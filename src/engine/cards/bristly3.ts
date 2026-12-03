// Reste de la liste Bristly Bill complète de Stéphane (ajout du 2026-12-03, soir).
// Règles générales dans le moteur :
// - ops.ts : Vorinclex (marqueurs doublés / divisés par deux selon qui les pose), The Earth Crystal (doublement) ;
// - game.ts : Lotus Field et Incubation Druid (mana), Nissa (Forêts : un {G} de plus), selle (coût « force totale »),
//   début de la première phase principale (Jadzia Dax) ;
// - characteristics.ts : emblème de Nissa (terrains indestructibles), Kenrith's Transformation (seulement créature).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isForest, isLand, isPermanentCard, power } from "../characteristics.ts";
import { ask, pump, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game.ts";
import { addCounters, createToken, destroy, drawCards, gainLife, log, moveCard, playerName, tokenDef } from "../ops.ts";
import { possibleTargets, type TargetKind } from "../targets.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, self, targetCard } from "./brago.ts";
import { choose } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const INSECT = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["G"]);
const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const yourLandfall: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const yourCreatures = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));

/** Cibles possibles d'un type, réduites aux cartes (pour les « jusqu'à N cibles » choisies à la résolution). */
function targetable(db: CardDb, state: GameState, kind: TargetKind, player: number, source?: string, where?: (iid: string) => boolean): string[] {
  return possibleTargets(state, db, { kind, label: "" }, player, source)
    .flatMap((t) => (t.kind === "card" ? [t.iid] : []))
    .filter((iid) => !where || where(iid));
}

/** Adaptation N : N marqueurs +1/+1 si la créature n'en a aucun. */
function adapt(state: GameState, source: CardInstance | undefined, n: number) {
  const me = alive(state, source?.iid);
  if (!me) return;
  if ((me.counters["+1/+1"] ?? 0) > 0) {
    log(state, `${me.name} a déjà des marqueurs +1/+1 : l'adaptation ne fait rien.`);
    return;
  }
  addCounters(state, me.iid, "+1/+1", n);
}

/** Dévotion d'un joueur à une couleur : symboles de cette couleur dans les coûts de mana de ses permanents. */
export function devotion(db: CardDb, state: GameState, player: number, color: ManaColor): number {
  return battlefieldOf(state, player).reduce((n, c) => n + ((cardData(db, c).manaCost.split(" // ")[0].match(/\{[^}]*\}/g) ?? []).filter((sym) => sym.includes(color)).length), 0);
}

// ───────────────────────── Créatures ─────────────────────────

defineCard("Incubation Druid", {
  complete: true, // mana (trois avec un marqueur +1/+1) : géré par le moteur (manaOptions)
  activated: [{ label: "{3}{G}{G} : Adaptation 3", cost: { mana: "{3}{G}{G}" }, resolve: ({ state, source }) => adapt(state, source, 3) }],
});

defineCard("Jadzia Dax, Living Legacy", {
  complete: true,
  triggered: [
    {
      label: "Première phase principale : un marqueur +1/+1, puis {G} par marqueur",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        const n = Object.values(me.counters).reduce((a, b) => a + Math.max(0, b), 0);
        state.players[controller].manaPool.G += n;
        log(state, `${playerName(state, controller)} ajoute ${n} {G} (Jadzia Dax).`);
      },
    },
  ],
  activated: [
    {
      label: "Symbiote de transfert — {2}{G}, défausser cette carte : deux marqueurs +1/+1",
      zone: "hand",
      cost: { mana: "{2}{G}", discardSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 2);
      },
    },
  ],
});

defineCard("Mossborn Hydra", {
  complete: true,
  etb: { counters: () => 1 },
  triggered: [
    {
      label: "Atterrissage : doubler ses marqueurs +1/+1",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        const n = me?.counters["+1/+1"] ?? 0;
        if (me && n > 0) addCounters(state, me.iid, "+1/+1", n);
      },
    },
  ],
});

defineCard("Ornery Tumblewagg", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : un marqueur +1/+1 sur une créature",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
    {
      label: "Attaque en étant sellé : doubler les marqueurs +1/+1 d'une créature",
      event: "attacks",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.grants.includes("Saddled"),
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        const n = c?.counters["+1/+1"] ?? 0;
        if (c && n > 0) addCounters(state, c.iid, "+1/+1", n);
      },
    },
  ],
  activated: [
    {
      label: "Selle 2 (engager d'autres créatures de force totale 2 ou plus)",
      sorcery: true,
      cost: { tapCreatures: { n: 1, minPower: 2, label: "d'autres créatures de force totale 2 ou plus", filter: (db, _s, inst) => isCreature(cardData(db, inst)) && inst.name !== "Ornery Tumblewagg" } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.grants.push("Saddled");
        log(state, `${me.name} est sellé jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Ramunap Excavator", {
  complete: true,
  statics: [
    {
      label: "Jouer des terrains depuis ton cimetière",
      appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && isLand(cardData(db, o)),
      landFromGraveyard: true,
    },
  ],
});

defineCard("Scute Swarm", {
  complete: true,
  triggered: [
    {
      label: "Atterrissage : un Insecte 1/1, ou une copie avec six terrains",
      event: "landfall",
      condition: yourLandfall,
      resolve: ({ db, state, controller, source }) => {
        const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length;
        if (lands >= 6 && source) {
          createToken(state, controller, { ...cardData(db, source), layout: "token" }, 1);
          log(state, `${playerName(state, controller)} crée une copie de Scute Swarm.`);
          return;
        }
        createToken(state, controller, INSECT, 1);
        log(state, `${playerName(state, controller)} crée un Insecte 1/1.`);
      },
    },
  ],
});

defineCard("Vorinclex, Monstrous Raider", { complete: true }); // marqueurs doublés / divisés : géré par le moteur

// ───────────────────────── Éphémères et rituels ─────────────────────────

defineCard("Inspiring Call", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pioche une carte par créature avec un marqueur +1/+1 ; elles gagnent l'indestructible.",
    resolve: ({ db, state, controller }) => {
      const mine = yourCreatures(db, state, controller).filter((i) => (i.counters["+1/+1"] ?? 0) > 0);
      drawCards(state, controller, mine.length);
      for (const c of mine) c.grants.push("Indestructible");
      log(state, `${playerName(state, controller)} pioche ${mine.length} carte(s) ; ces créatures gagnent l'indestructible.`);
    },
  },
});

defineCard("Overwhelming Stampede", {
  complete: true,
  spell: {
    targets: [],
    summary: "Tes créatures gagnent le piétinement et +X/+X (X = la plus grande force parmi elles).",
    resolve: ({ db, state, controller }) => {
      const mine = yourCreatures(db, state, controller);
      const x = Math.max(0, ...mine.map((i) => power(db, state, i)));
      for (const c of mine) {
        pump(state, c.iid, x, x);
        c.grants.push("Trample");
      }
      log(state, `Les créatures de ${playerName(state, controller)} gagnent +${x}/+${x} et le piétinement.`);
    },
  },
});

// Season of Gathering : jusqu'à cinq {P} de modes, répétables ; les modes s'appliquent dans l'ordre imprimé.
const SEASON_MODES = [
  { pips: 1, label: "{P} : un marqueur +1/+1 sur une de tes créatures, vigilance et piétinement" },
  { pips: 2, label: "{P}{P} : détruire tous les artefacts ou tous les enchantements" },
  { pips: 3, label: "{P}{P}{P} : piocher autant que la plus grande force parmi tes créatures" },
];

function askSeason(state: GameState, player: number, counts: number[]) {
  const left = 5 - counts.reduce((n, k, i) => n + k * SEASON_MODES[i].pips, 0);
  const modes = SEASON_MODES.filter((m) => m.pips <= left);
  const chosen = counts.map((k, i) => (k ? `${k}× mode ${i + 1}` : "")).filter(Boolean).join(", ") || "aucun";
  ask(state, {
    kind: "chooseMode",
    player,
    prompt: `Season of Gathering : choisis un mode (${left} {P} restant(s) ; déjà : ${chosen}).`,
    modes: [...modes.map((m) => m.label), "Terminer"],
    key: "season",
    data: { counts, n: modes.length },
  });
}

defineCard("Season of Gathering", {
  complete: true,
  spell: { targets: [], summary: "Jusqu'à cinq {P} de modes (répétables).", resolve: ({ state, controller }) => askSeason(state, controller, [0, 0, 0]) },
});

defineChoice("season", (db, state, player, answer, data) => {
  const counts = [...(data.counts as number[])];
  const mode = answer.mode ?? 0;
  if (mode < (data.n as number)) {
    counts[mode]++;
    const left = 5 - counts.reduce((n, k, i) => n + k * SEASON_MODES[i].pips, 0);
    if (left > 0) return askSeason(state, player, counts);
  }
  log(state, `${playerName(state, player)} choisit : ${counts.map((k, i) => `${k}× mode ${i + 1}`).join(", ")}.`);
  seasonStep(db, state, player, counts);
});

/** Applique les modes dans l'ordre : marqueurs, destructions, pioche. */
function seasonStep(db: CardDb, state: GameState, player: number, counts: number[]) {
  if (counts[0] > 0) {
    const options = yourCreatures(db, state, player).map((i) => i.iid);
    const next = [counts[0] - 1, counts[1], counts[2]];
    if (!options.length) return seasonStep(db, state, player, [0, counts[1], counts[2]]);
    return choose(state, player, `Season of Gathering : quelle créature reçoit un marqueur +1/+1 (vigilance et piétinement) ? (encore ${counts[0]})`, options, 1, 1, "seasonCounter", { next });
  }
  if (counts[1] > 0) {
    return ask(state, { kind: "chooseMode", player, prompt: "Season of Gathering : détruire tous les…", modes: ["Artefacts", "Enchantements"], key: "seasonDestroy", data: { next: [0, counts[1] - 1, counts[2]] } });
  }
  for (let k = 0; k < counts[2]; k++) {
    const n = Math.max(0, ...yourCreatures(db, state, player).map((i) => power(db, state, i)));
    drawCards(state, player, n);
    log(state, `${playerName(state, player)} pioche ${n} carte(s).`);
  }
}

defineChoice("seasonCounter", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) {
    addCounters(state, c.iid, "+1/+1", 1);
    c.grants.push("Vigilance", "Trample");
  }
  seasonStep(db, state, player, data.next as number[]);
});

defineChoice("seasonDestroy", (db, state, player, answer, data) => {
  const artifacts = (answer.mode ?? 0) === 0;
  const victims = state.battlefield.filter((i) => (artifacts ? isArtifact : isEnchantment)(cardData(db, state.cards[i])));
  for (const iid of victims) destroy(state, db, iid);
  log(state, `Tous les ${artifacts ? "artefacts" : "enchantements"} sont détruits.`);
  seasonStep(db, state, player, data.next as number[]);
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Kenrith's Transformation", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature à enchanter" }],
    summary: "Aura : la créature perd toutes ses capacités et devient un Élan vert 3/3.",
    resolve: ({ state, item, targets }) => {
      const aura = item.iid ? state.cards[item.iid] : undefined;
      const c = alive(state, targetCard(targets[0]));
      if (!aura || aura.zone !== "battlefield" || !c) return;
      aura.attachedTo = c.iid;
      c.suppressed = true;
      c.suppressedBy = aura.iid;
      c.animated = { power: 3, toughness: 3, type: "Elk", keywords: [], colors: ["G"], lasting: true, onlyCreature: true };
      c.animatedBy = aura.iid;
      log(state, `${aura.name} enchante ${c.name}, qui devient un Élan vert 3/3 sans capacités.`);
    },
  },
  triggered: [{ label: "Arrive : piocher une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Necklace of Girion", {
  complete: true, // {T} : {G} : reconnu par le compilateur
  triggered: [
    {
      label: "Tu lances un sort vert : marqueur +1/+1 sur une de tes créatures",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && cardData(db, state.cards[e.iid]).colors.includes("G"),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
    {
      label: "Une Forêt arrive : marqueur +1/+1 sur une de tes créatures",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isForest(db, state, c);
      },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Terrasymbiosis", {
  complete: true,
  triggered: [
    {
      label: "Tu mets des marqueurs +1/+1 sur une de tes créatures : piocher autant (une fois par tour)",
      event: "counters",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return e.from === "+1/+1" && e.controller === me.controller && !!c && c.controller === me.controller && isCreature(cardData(db, c)) && me.activations.terraTurn !== state.turn;
      },
      resolve: ({ state, controller, source, event }) => {
        if (!source || source.activations.terraTurn === state.turn) return;
        askYesNo(state, controller, `Terrasymbiosis : piocher ${event.amount ?? 0} carte(s) ? (une seule fois par tour)`, "terrasymbiosis", { n: event.amount ?? 0, src: source.iid });
      },
    },
  ],
});

defineChoice("terrasymbiosis", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const src = state.cards[data.src as string];
  if (src) src.activations.terraTurn = state.turn;
  drawCards(state, player, data.n as number);
  log(state, `${playerName(state, player)} pioche ${data.n} carte(s) (Terrasymbiosis).`);
});

defineCard("The Earth Crystal", {
  complete: true, // marqueurs +1/+1 doublés : géré par le moteur (addCounters)
  costReductions: [{ label: "Sorts verts : {1} de moins", amount: (db, _s, _me, spell) => (cardData(db, spell).colors.includes("G") ? 1 : 0) }],
  activated: [
    {
      label: "{4}{G}{G}, {T} : répartir deux marqueurs +1/+1 entre une ou deux de tes créatures",
      cost: { mana: "{4}{G}{G}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        const options = targetable(db, state, "creatureYouControl", controller, source?.iid);
        choose(state, controller, "The Earth Crystal : une créature (deux marqueurs) ou deux créatures (un marqueur chacune).", options, 1, 2, "earthCrystal");
      },
    },
  ],
});

defineChoice("earthCrystal", (_db, state, _p, answer) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  for (const iid of iids) addCounters(state, iid, "+1/+1", iids.length === 1 ? 2 : 1);
});

defineCard("Tribute to the World Tree", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures arrive : piocher (force 3+) ou deux marqueurs +1/+1",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ db, state, controller, event }) => {
        const c = alive(state, event.iid);
        if (c && power(db, state, c) < 3) {
          addCounters(state, c.iid, "+1/+1", 2);
          return;
        }
        // La créature a quitté le champ de bataille : sa dernière force connue décide.
        const p = c ? power(db, state, c) : event.snapshot ? power(db, state, event.snapshot) : 3;
        if (p >= 3) drawCards(state, controller, 1);
      },
    },
  ],
});

// ───────────────────────── Planeswalker ─────────────────────────

defineCard("Nissa, Who Shakes the World", {
  complete: true, // Forêts : un {G} de plus, géré par le moteur (tapForMana)
  activated: [
    {
      label: "+1 : un terrain non-créature devient un Élémental 0/0 avec trois marqueurs",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller, source }) => {
        const options = targetable(db, state, "land", controller, source?.iid, (iid) => state.cards[iid].controller === controller && !isCreature(cardData(db, state.cards[iid])));
        choose(state, controller, "Nissa : jusqu'à un terrain non-créature ciblé que tu contrôles.", options, 0, 1, "nissaLand");
      },
    },
    {
      label: "−8 : emblème (terrains indestructibles) et chercher des Forêts",
      cost: { loyalty: -8 },
      resolve: ({ db, state, controller }) => {
        (state.players[controller].emblems ??= []).push("nissa");
        log(state, `${playerName(state, controller)} obtient un emblème : ses terrains sont indestructibles.`);
        const p = state.players[controller];
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Forest"), { to: "battlefield", tapped: true, max: p.library.length, prompt: "Choisis autant de cartes de Forêt que tu veux (elles arrivent engagées)." });
      },
    },
  ],
});

defineChoice("nissaLand", (_db, state, _p, answer) => {
  const land = alive(state, answer.iids?.[0]);
  if (!land) return;
  addCounters(state, land.iid, "+1/+1", 3);
  land.tapped = false;
  land.animated = { power: 0, toughness: 0, type: "Elemental", keywords: ["Vigilance", "Haste"], lasting: true };
  log(state, `${land.name} devient une créature Élémental 0/0 avec la vigilance et la célérité.`);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Lotus Field", {
  complete: true, // défense talismanique, arrive engagé, mana : gérés par le moteur
  triggered: [
    {
      label: "Arrive : sacrifier deux terrains",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const lands = battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
        const n = Math.min(2, lands.length);
        choose(state, controller, "Lotus Field : sacrifie deux terrains.", lands, n, n, "sacLands");
      },
    },
  ],
});

defineChoice("sacLands", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} sacrifie ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ")}.`);
});

defineCard("Nykthos, Shrine to Nyx", {
  complete: true, // {T} : {C} : reconnu par le compilateur
  activated: [
    {
      label: "{2}, {T} : mana d'une couleur égal à ta dévotion",
      cost: { mana: "{2}", tap: true },
      isMana: true,
      resolve: ({ db, state, controller }) =>
        ask(state, {
          kind: "chooseMode",
          player: controller,
          prompt: "Nykthos : quelle couleur ?",
          modes: COLORS.map((c, i) => `${COLOR_NAMES[i]} (dévotion ${devotion(db, state, controller, c)})`),
          key: "nykthos",
          data: {},
        }),
    },
  ],
});

defineChoice("nykthos", (db, state, player, answer) => {
  const color = COLORS[answer.mode ?? 0];
  const n = devotion(db, state, player, color);
  state.players[player].manaPool[color] += n;
  log(state, `${playerName(state, player)} ajoute ${n} mana ${COLOR_NAMES[answer.mode ?? 0].toLowerCase()} (Nykthos).`);
});

defineCard("Riveteers Overlook", {
  complete: true,
  triggered: [
    {
      label: "Se sacrifier : chercher un Marais, une Montagne ou une Forêt de base, gagner 1 PV",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!alive(state, source?.iid)) return;
        moveCard(state, source!.iid, "graveyard");
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic") && ["Swamp", "Mountain", "Forest"].some((t) => c.typeLine.includes(t)), {
          to: "battlefield",
          tapped: true,
          prompt: "Choisis un Marais, une Montagne ou une Forêt de base.",
        });
        gainLife(state, controller, 1);
      },
    },
  ],
});

/** Roiling Canopy : au moins cinq autres Forêts que celle qui arrive. */
function canopyReady(db: CardDb, state: GameState, player: number, entering: string | undefined): boolean {
  return battlefieldOf(state, player).filter((i) => i.iid !== entering && isForest(db, state, i)).length >= 5;
}

defineCard("Roiling Canopy", {
  complete: true,
  triggered: [
    {
      label: "Une Forêt arrive (avec cinq autres Forêts) : +3/+3 à une de tes créatures",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isForest(db, state, c) && canopyReady(db, state, me.controller, c.iid);
      },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, targets, event }) => {
        if (!canopyReady(db, state, controller, event.iid)) return;
        const c = alive(state, targetCard(targets[0]));
        if (c) pump(state, c.iid, 3, 3);
      },
    },
  ],
});

/** Délire : quatre types de carte ou plus parmi les cartes de ton cimetière. */
function delirium(db: CardDb, state: GameState, player: number): boolean {
  const TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
  const found = new Set<string>();
  for (const iid of state.players[player].graveyard) for (const t of TYPES) if (cardData(db, state.cards[iid]).typeLine.includes(t)) found.add(t);
  return found.size >= 4;
}

defineCard("Shifting Woodland", {
  complete: true,
  etb: { untappedIf: (db, state, player) => battlefieldOf(state, player).some((i) => isForest(db, state, i)) },
  activated: [
    {
      label: "Délire — {2}{G}{G} : devient une copie d'une carte de permanent de ton cimetière jusqu'à la fin du tour",
      cost: { mana: "{2}{G}{G}" },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de ton cimetière", where: (state, db, iid) => isPermanentCard(cardData(db, state.cards[iid])) }],
      restriction: (db, state, inst) => (delirium(db, state, inst.controller) ? null : "Délire : il faut quatre types de carte dans ton cimetière."),
      resolve: ({ db, state, source, targets }) => {
        const me = alive(state, source?.iid);
        const iid = targetCard(targets[0]);
        if (!me || !iid || state.cards[iid]?.zone !== "graveyard") return;
        me.copied = cardData(db, state.cards[iid]);
        me.grants.push("CopyUntilEndOfTurn");
        log(state, `${me.name} devient une copie de ${state.cards[iid].name} jusqu'à la fin du tour.`);
      },
    },
  ],
});
