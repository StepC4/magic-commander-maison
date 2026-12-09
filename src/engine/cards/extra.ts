// Cartes supplémentaires demandées par Stéphane (data/extra-cards.txt), hors decks fournis :
// terrains bicolores et tricolores, liste Animar, Slivers façon The First Sliver.
// Les règles générales qu'elles amènent sont dans le moteur : prévention (Cautery, Lymph),
// Pulmonic Sliver, Hullbreacher, Aluren, Intruder Alarm, Urborg / Prismatic Omen / Leyline,
// Gaea's Cradle, Reflecting Pool, Purphoros (dévotion), Hall of Echoes, Phantasmal Image.
import { isOpponent } from "../teams.ts";
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, setActivationCostHook, type ActivatedAbility, type AbilityCost, type SpellScript, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import {
  battlefieldOf,
  cardData,
  cardHasType,
  controlsSwamp,
  hasCreatureType,
  hasKeyword,
  isArtifact,
  isCreature,
  isEnchantment,
  isForest,
  isLand,
  isLegendary,
  isPlaneswalker,
  isSliverCard,
  power,
  subtypes,
} from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, landFilter, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askCreatureType, askYesNo, counterItem, landManaBonus } from "../game.ts";
import { addCounters, becomeMonarch, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { possibleTargets } from "../targets.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { convoke } from "./animar.ts";
import { alive, becomeCreature, self, targetCard } from "./brago.ts";
import { choose, delay } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const COLOR_WORDS = ["white", "blue", "black", "red", "green"];

const SLIVER_TOKEN = tokenDef("Sliver", "Token Creature — Sliver", 1, 1);
const SLIVER_ARMY = tokenDef("Sliver Army", "Token Creature — Sliver Army", 0, 0, ["B"]);
const BEAST = tokenDef("Beast", "Token Creature — Beast", 3, 3, ["G"]);

const isSliver = (db: CardDb, state: GameState, inst: CardInstance) => inst.zone === "battlefield" && isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Sliver");
/** « All Slivers » : tous les Slivers en jeu, quel que soit leur contrôleur. */
const allSlivers: StaticAbility["appliesTo"] = (db, state, _me, o) => isSliver(db, state, o);
/** « Sliver creatures you control ». */
const yourSlivers: StaticAbility["appliesTo"] = (db, state, me, o) => isSliver(db, state, o) && o.controller === me.controller;

const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
const ofType = (db: CardDb, state: GameState, player: number, type: string) => creaturesOf(db, state, player).filter((i) => hasCreatureType(db, state, i, type));

/** Le permanent qui a infligé les blessures (ou son instantané s'il a disparu) est-il un Sliver ? */
function damageBySliver(db: CardDb, state: GameState, e: { iid?: string; snapshot?: CardInstance }): boolean {
  const inst = e.snapshot ?? (e.iid ? state.cards[e.iid] : undefined);
  return !!inst && isSliverCard(cardData(db, inst));
}

const spell = (name: string, s: SpellScript, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

/** Met une carte (cimetière, bibliothèque…) sur le champ de bataille sous le contrôle de `controller`. */
function putOnto(db: CardDb, state: GameState, iid: string, controller: number) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst) return;
  inst.controller = controller;
  applyEtbRules(db, state, iid, 0);
}

function untap(state: GameState, inst: CardInstance) {
  if (!inst.tapped) return;
  inst.tapped = false;
  state.events.push({ kind: "untapped", iid: inst.iid, player: inst.controller });
}

function tap(state: GameState, inst: CardInstance) {
  if (inst.tapped) return;
  inst.tapped = true;
  state.events.push({ kind: "tapped", iid: inst.iid, player: inst.controller });
}

/** « Quand vous lancez ce sort » (la carte sur la pile voit son propre lancement). */
export function onCast(label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility {
  return { label, event: "cast", fromGraveyard: true, condition: (_db, _s, me, e) => e.iid === me.iid, targets, resolve };
}

/** Annihilateur N : le joueur défenseur sacrifie N permanents de son choix. */
export function annihilator(n: number): TriggeredAbility {
  return {
    label: `Annihilateur ${n}`,
    event: "attacks",
    condition: self,
    resolve: ({ state, event }) => {
      const d = event.defender;
      if (d === undefined) return;
      const options = battlefieldOf(state, d).map((i) => i.iid);
      if (!options.length) return;
      choose(state, d, `Annihilateur ${n} : choisis ${n} permanent(s) à sacrifier.`, options, n, n, "annihilate");
    },
  };
}
defineChoice("annihilate", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

/** Évocation : sacrifiée en arrivant si elle a été lancée pour son coût d'évocation. */
const evokeSacrifice: TriggeredAbility = {
  label: "Évoquée : sacrifiée",
  event: "etb",
  condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "evoke",
  resolve: ({ state, source }) => {
    if (source?.zone === "battlefield") sacrifice(state, source.iid);
  },
};

/** Persistance : revient avec un marqueur -1/-1 si elle n'en avait pas. */
const persist: TriggeredAbility = {
  label: "Persistance : revient avec un marqueur -1/-1",
  event: "dies",
  fromGraveyard: true,
  condition: (_db, _s, me, e) => e.iid === me.iid && !((e.snapshot?.counters["-1/-1"] ?? 0) > 0) && !e.snapshot?.isToken,
  resolve: ({ db, state, event }) => {
    const iid = event.iid;
    const inst = iid ? state.cards[iid] : undefined;
    if (!inst || inst.zone !== "graveyard") return;
    putOnto(db, state, inst.iid, inst.owner);
    addCounters(state, inst.iid, "-1/-1", 1, true);
    log(state, `${inst.name} revient avec un marqueur -1/-1 (persistance).`);
  },
};

/** Exhumation {N} : revient du cimetière avec la célérité, exilée à la prochaine étape de fin ou si elle part. */
export function unearth(cost: string): ActivatedAbility {
  return {
    label: `Exhumation ${cost}`,
    zone: "graveyard",
    sorcery: true,
    cost: { mana: cost },
    resolve: ({ db, state, controller, source }) => {
      if (source?.zone !== "graveyard") return;
      putOnto(db, state, source.iid, controller);
      const inst = state.cards[source.iid];
      inst.unearthed = true;
      inst.grants.push("Haste");
      delay(state, "unearthExile", controller, { iid: inst.iid });
      log(state, `${inst.name} est exhumé.`);
    },
  };
}

const sacDraw: ActivatedAbility = { label: "{1}, {T}, sacrifier : piocher une carte", cost: { mana: "{1}", tap: true, sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) };

/** Mana d'une couleur au choix (Wild Cantor, Three Tree City). */
/** `land` : le mana vient d'un terrain engagé (Mana Flare, Heartbeat of Spring en ajoutent un). */
function askManaColor(state: GameState, player: number, n: number, prompt: string, land = false) {
  if (n <= 0) return;
  ask(state, { kind: "chooseMode", player, prompt, modes: COLOR_NAMES, key: "manaColor", data: { n, ...(land ? { land } : {}) } });
}
defineChoice("manaColor", (db, state, player, answer, data) => {
  const c = WUBRG[answer.mode ?? 0];
  state.players[player].manaPool[c] += data.n as number;
  log(state, `${playerName(state, player)} ajoute ${data.n as number} mana ${COLOR_NAMES[answer.mode ?? 0].toLowerCase()}.`);
  if (data.land) landManaBonus(db, state, player, c);
});

/** Choisir un type de créature à la résolution d'un sort. */
function typeSpell(summary: string, key: string, prompt: string): SpellScript {
  return { targets: [], summary, resolve: ({ db, state, controller }) => askCreatureType(db, state, controller, prompt, key, {}) };
}
const chosenType = (data: Record<string, unknown>, answer: { mode?: number }) => (data.modes as string[])[answer.mode ?? 0];

// ───────────────────────── Terrains ─────────────────────────

for (const name of ["Ancient Ziggurat", "Beastcaller Savant", "Gaea's Cradle", "Reflecting Pool", "Urborg, Tomb of Yawgmoth", "Prismatic Omen", "Bloodbraid Elf", "Shardless Agent", "Changeling Outcast", "Hullbreacher", "Lymph Sliver", "Aluren"]) {
  defineCard(name, { complete: true }); // gérées par le moteur (mana, cascade, blocage, remplacement…)
}

for (const name of ["Horizon Canopy", "Nurturing Peatland", "Silent Clearing", "Sunbaked Canyon"]) defineCard(name, { complete: true, activated: [sacDraw] });

defineCard("Mutavault", {
  complete: true,
  activated: [becomeCreature("{1} : devient une créature 2/2 de tous les types jusqu'à la fin du tour", "{1}", { power: 2, toughness: 2, type: "Shapeshifter", keywords: ["Changeling"] })],
});

defineCard("Hall of Echoes", {
  complete: true,
  activated: [
    {
      label: "{5} : devient une copie d'une de tes créatures jusqu'à la fin du tour",
      cost: { mana: "{5}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || source?.zone !== "battlefield") return;
        source.copied = structuredClone(cardData(db, { ...t, animated: undefined }));
        source.grants.push("CopyUntilEndOfTurn");
        state.players[controller].noLegendRuleTurn = state.turn;
        log(state, `${source.name} devient une copie de ${t.name} jusqu'à la fin du tour (pas de règle des légendes ce tour-ci).`);
      },
    },
  ],
});

defineCard("Three Tree City", {
  complete: true,
  etb: { chooseType: true },
  activated: [
    {
      label: "{2}, {T} : un mana d'une couleur par créature du type choisi",
      cost: { mana: "{2}", tap: true },
      isMana: true,
      resolve: ({ db, state, controller, source }) => {
        const type = source?.chosenType;
        const n = type ? ofType(db, state, controller, type).length : 0;
        if (n <= 0) log(state, "Three Tree City : aucune créature du type choisi.");
        askManaColor(state, controller, n, `Three Tree City : ${n} mana de quelle couleur ?`, true);
      },
    },
  ],
});

defineCard("The World Tree", {
  complete: true,
  statics: [
    {
      label: "Avec six terrains ou plus, tes terrains produisent du mana de toutes les couleurs",
      appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.controller === me.controller && isLand(cardData(db, o)) && battlefieldOf(state, me.controller).filter((i) => isLand(cardData(db, i))).length >= 6,
      manaAny: true,
    },
  ],
  activated: [
    {
      label: "{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}, {T}, sacrifier : chercher des Dieux",
      cost: { mana: "{W}{W}{U}{U}{B}{B}{R}{R}{G}{G}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => subtypes(c).includes("God"), { to: "battlefield", max: 99, prompt: "Choisis autant de Dieux que tu veux." }),
    },
  ],
});

defineCard("Leyline of the Guildpact", { complete: true }); // couleurs et types de terrain : gérés par le moteur
defineChoice("leylineStart", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].sick = false;
  log(state, `${playerName(state, player)} commence avec ${state.cards[iid].name} sur le champ de bataille.`);
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Abrupt Decay", {
  targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain de valeur de mana 3 ou moins", where: (state, db, iid) => cardData(db, state.cards[iid]).cmc <= 3 }],
  summary: "Ne peut pas être contrecarré. Détruit un permanent non-terrain de valeur de mana 3 ou moins.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (t && destroy(state, db, t)) log(state, `${state.cards[t]?.name ?? "Le jeton"} est détruit.`);
  },
});

spell("Assassin's Trophy", {
  targets: [{ kind: "permanent", label: "Cible : un permanent d'un adversaire", where: (state, _db, iid, src) => !!src && state.cards[iid].controller !== state.cards[src]?.owner }],
  summary: "Détruit un permanent adverse ; son contrôleur peut chercher un terrain de base.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (!t) return;
    const ctrl = state.cards[t].controller;
    if (destroy(state, db, t)) log(state, `${state.cards[t]?.name ?? "Le jeton"} est détruit.`);
    searchLibrary(db, state, ctrl, landFilter("basic land"), { to: "battlefield", prompt: "Assassin's Trophy : tu peux chercher un terrain de base." });
  },
});

spell("Beast Within", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Détruit un permanent ; son contrôleur crée une Bête 3/3.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (!t) return;
    const ctrl = state.cards[t].controller;
    if (destroy(state, db, t)) log(state, `${state.cards[t]?.name ?? "Le jeton"} est détruit.`);
    createToken(state, ctrl, BEAST, 1);
    log(state, `${playerName(state, ctrl)} crée une Bête 3/3.`);
  },
});

spell("Mortify", {
  targets: [{ kind: "permanent", label: "Cible : une créature ou un enchantement", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) || isEnchantment(cardData(db, state.cards[iid])) }],
  summary: "Détruit une créature ou un enchantement.",
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (t && destroy(state, db, t)) log(state, `${state.cards[t]?.name ?? "Le jeton"} est détruit.`);
  },
});

spell("Eladamri's Call", {
  targets: [],
  summary: "Cherche une carte de créature et la met dans ta main.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c), { to: "hand", reveal: true, prompt: "Choisis une carte de créature." }),
});

spell("Hive Stirrings", {
  targets: [],
  summary: "Crée deux Slivers 1/1 incolores.",
  resolve: ({ state, controller }) => {
    createToken(state, controller, SLIVER_TOKEN, 2);
    log(state, `${playerName(state, controller)} crée deux jetons Sliver 1/1.`);
  },
});

// Le coût supplémentaire « payer X PV » est choisi à la résolution (avant que les créatures prennent -X/-X).
spell("Triumph of the Hordes", {
  targets: [],
  summary: "Jusqu'à la fin du tour, tes créatures gagnent +1/+1, le piétinement et l'infection.",
  resolve: ({ db, state, controller }) => {
    for (const c of creaturesOf(db, state, controller)) {
      pump(state, c.iid, 1, 1);
      grantUntilEndOfTurn(state, c.iid, "Trample", "Infect");
    }
    log(state, `Les créatures de ${playerName(state, controller)} gagnent +1/+1, le piétinement et l'infection jusqu'à la fin du tour.`);
  },
});

spell("Toxic Deluge", {
  targets: [],
  lifeX: true,
  summary: "Coût supplémentaire : payer X PV. Toutes les créatures prennent -X/-X jusqu'à la fin du tour.",
  resolve: ({ db, state, x }) => {
    for (const iid of state.battlefield) if (isCreature(cardData(db, state.cards[iid]))) pump(state, iid, -x, -x);
    log(state, `Toxic Deluge : toutes les créatures prennent -${x}/-${x}.`);
  },
});

spell("And They Shall Know No Fear", typeSpell("Tes créatures du type choisi gagnent +1/+0 et l'indestructible.", "noFear", "And They Shall Know No Fear : quel type de créature ?"));
defineChoice("noFear", (db, state, player, answer, data) => {
  const type = chosenType(data, answer);
  for (const c of ofType(db, state, player, type)) {
    pump(state, c.iid, 1, 0);
    c.grants.push("Indestructible");
  }
  log(state, `Les ${type} de ${playerName(state, player)} gagnent +1/+0 et l'indestructible.`);
});

const kindredDraw = (key: string, label: string) =>
  defineChoice(key, (db, state, player, answer, data) => {
    const type = chosenType(data, answer);
    const n = battlefieldOf(state, player).filter((i) => hasCreatureType(db, state, i, type) && (isCreature(cardData(db, i)) || cardData(db, i).typeLine.includes("Kindred"))).length;
    drawCards(state, player, n);
    log(state, `${label} : ${playerName(state, player)} pioche ${n} carte(s) (${type}).`);
  });
spell("Distant Melody", typeSpell("Pioche une carte par permanent du type choisi.", "kindredDraw", "Distant Melody : quel type de créature ?"));
spell("Harmonized Crescendo", typeSpell("Convocation. Pioche une carte par permanent du type choisi.", "kindredDraw", "Harmonized Crescendo : quel type de créature ?"), { activated: [convoke] });
kindredDraw("kindredDraw", "Pioche tribale");

spell("Raise the Palisade", typeSpell("Renvoie dans la main toutes les créatures qui ne sont pas du type choisi.", "palisade", "Raise the Palisade : quel type de créature épargner ?"));
defineChoice("palisade", (db, state, _p, answer, data) => {
  const type = chosenType(data, answer);
  let n = 0;
  for (const iid of [...state.battlefield]) {
    const c = state.cards[iid];
    if (c && isCreature(cardData(db, c)) && !hasCreatureType(db, state, c, type)) {
      moveCard(state, iid, "hand");
      n++;
    }
  }
  log(state, `${n} créature(s) retourne(nt) dans la main (type épargné : ${type}).`);
});

spell("Kindred Summons", typeSpell("Révèle jusqu'à X créatures du type choisi (X = tes créatures de ce type) et les met en jeu.", "kindredSummons", "Kindred Summons : quel type de créature ?"));
defineChoice("kindredSummons", (db, state, player, answer, data) => {
  const type = chosenType(data, answer);
  const x = ofType(db, state, player, type).length;
  const p = state.players[player];
  const found: string[] = [];
  const revealed: string[] = [];
  while (found.length < x && p.library.length) {
    const iid = p.library.shift()!;
    const card = cardData(db, state.cards[iid]);
    if (isCreature(card) && cardHasType(card, type)) found.push(iid);
    else revealed.push(iid);
  }
  p.library.unshift(...found, ...revealed);
  for (const iid of found) putOnto(db, state, iid, player);
  shuffle(state, p.library);
  log(state, `Kindred Summons : ${found.map((i) => state.cards[i].name).join(", ") || "aucune créature"} (${type}) arrive(nt) sur le champ de bataille.`);
});

spell("Return of the Wildspeaker", {
  targets: [],
  summary: "Au choix : piocher autant que la plus grande force parmi tes non-Humains, ou +3/+3 à tes créatures non-Humaines.",
  resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Return of the Wildspeaker : quel mode ?", modes: ["Piocher (plus grande force parmi tes non-Humains)", "Tes créatures non-Humaines gagnent +3/+3"], key: "wildspeaker", data: {} }),
});
defineChoice("wildspeaker", (db, state, player, answer) => {
  const nonHumans = creaturesOf(db, state, player).filter((c) => !hasCreatureType(db, state, c, "Human"));
  if ((answer.mode ?? 0) === 0) {
    const n = Math.max(0, ...nonHumans.map((c) => powerOf(db, state, c)));
    drawCards(state, player, n);
    log(state, `${playerName(state, player)} pioche ${n} carte(s).`);
  } else {
    for (const c of nonHumans) pump(state, c.iid, 3, 3);
    log(state, `Les créatures non-Humaines de ${playerName(state, player)} gagnent +3/+3.`);
  }
});

const powerOf = (db: CardDb, state: GameState, inst: CardInstance) => power(db, state, inst);

// ───────────────────────── Créatures (liste Animar) ─────────────────────────

defineCard("Artisan of Kozilek", {
  complete: true,
  triggered: [
    onCast(
      "Quand tu le lances : renvoyer une créature de ton cimetière sur le champ de bataille",
      ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t && state.cards[t]?.zone === "graveyard") {
          putOnto(db, state, t, controller);
          log(state, `${state.cards[t].name} revient sur le champ de bataille.`);
        }
      },
      [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
    ),
    annihilator(2),
  ],
});

defineCard("Kozilek, Butcher of Truth", {
  complete: true,
  triggered: [
    onCast("Quand tu le lances : piocher quatre cartes", ({ state, controller }) => drawCards(state, controller, 4)),
    annihilator(4),
    {
      label: "Mis dans un cimetière : son propriétaire mélange son cimetière dans sa bibliothèque",
      event: "toGraveyard",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        if (!source) return;
        const p = state.players[source.owner];
        for (const iid of [...p.graveyard]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        log(state, `${p.name} mélange son cimetière dans sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Nulldrifter", {
  complete: true,
  spell: { targets: [], summary: "Eldrazi 4/4 volant, annihilateur 1 ; pioche 2 cartes au lancement ; évocation {2}{U}.", alt: [{ key: "evoke", label: "Évocation {2}{U}", cost: "{2}{U}", targets: [] }], resolve: () => undefined },
  triggered: [onCast("Quand tu le lances : piocher deux cartes", ({ state, controller }) => drawCards(state, controller, 2)), annihilator(1), evokeSacrifice],
});

defineCard("Hydroid Krasis", {
  complete: true,
  triggered: [
    onCast("Quand tu le lances : gagner X/2 PV et piocher X/2 cartes", ({ state, controller, event }) => {
      const x = state.stack.find((s) => s.iid === event.iid)?.x ?? 0;
      const half = Math.floor(x / 2);
      gainLife(state, controller, half);
      drawCards(state, controller, half);
      log(state, `${playerName(state, controller)} gagne ${half} PV et pioche ${half} carte(s).`);
    }),
  ],
});

defineCard("Coiling Oracle", {
  complete: true,
  triggered: [
    {
      label: "Révéler le dessus : terrain en jeu, sinon en main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const inst = state.cards[top];
        log(state, `${playerName(state, controller)} révèle ${inst.name}.`);
        if (isLand(cardData(db, inst))) putOnto(db, state, top, controller);
        else moveCard(state, top, "hand");
      },
    },
  ],
});

defineCard("Deceiver Exarch", {
  complete: true,
  triggered: [
    {
      label: "Dégager un de tes permanents, ou engager un permanent adverse",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un de tes permanents (dégagé) ou un permanent adverse (engagé)" }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        if (t.controller === controller) untap(state, t);
        else tap(state, t);
        log(state, `${t.name} est ${t.controller === controller ? "dégagé" : "engagé"}.`);
      },
    },
  ],
});

defineCard("Pestermite", {
  complete: true,
  triggered: [
    {
      label: "Engager ou dégager un permanent",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un permanent (engagé s'il est dégagé, dégagé s'il est engagé)" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        if (t.tapped) untap(state, t);
        else tap(state, t);
        log(state, `${t.name} est ${t.tapped ? "engagé" : "dégagé"}.`);
      },
    },
  ],
});

defineCard("Dream Stalker", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer un de tes permanents dans ta main",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => choose(state, controller, "Dream Stalker : quel permanent renvoyer dans ta main ?", battlefieldOf(state, controller).map((i) => i.iid), 1, 1, "bounceToHand"),
    },
  ],
});
defineChoice("bounceToHand", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "battlefield") continue;
    const name = state.cards[iid].name;
    moveCard(state, iid, "hand");
    log(state, `${name} retourne dans la main de son propriétaire.`);
  }
});

defineCard("Farhaven Elf", {
  complete: true,
  triggered: [
    {
      label: "Chercher un terrain de base (engagé)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, landFilter("basic land"), { to: "battlefield", tapped: true, prompt: "Choisis un terrain de base (tu peux ne rien prendre)." }),
    },
  ],
});

defineCard("Wood Elves", {
  complete: true,
  triggered: [
    {
      label: "Chercher une carte de Forêt",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, landFilter("Forest"), { to: "battlefield", prompt: "Choisis une carte de Forêt." }),
    },
  ],
});

defineCard("Flametongue Kavu", {
  complete: true,
  triggered: [
    {
      label: "4 blessures à une créature",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 4);
      },
    },
  ],
});

defineCard("Man-o'-War", {
  complete: true,
  triggered: [
    {
      label: "Renvoyer une créature dans la main de son propriétaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de son propriétaire.`);
      },
    },
  ],
});

defineCard("Reclamation Sage", {
  complete: true,
  triggered: [
    {
      label: "Détruire un artefact ou un enchantement",
      event: "etb",
      condition: self,
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && destroy(state, db, t)) log(state, `${state.cards[t]?.name ?? "Le jeton"} est détruit.`);
      },
    },
  ],
});

defineCard("Gilded Drake", {
  complete: true,
  triggered: [
    {
      label: "Échanger le contrôle avec une créature adverse (sinon sacrifier)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        const options = possibleTargets(state, db, { kind: "creatureOpponent", label: "" }, controller, source.iid).flatMap((t) => (t.kind === "card" ? [t.iid] : []));
        if (!options.length || source.zone !== "battlefield") {
          if (source.zone === "battlefield") sacrifice(state, source.iid);
          return;
        }
        choose(state, controller, "Gilded Drake : avec quelle créature adverse échanger le contrôle ? (aucune = sacrifier Gilded Drake)", options, 0, 1, "gildedDrake", { drake: source.iid });
      },
    },
  ],
});
defineChoice("gildedDrake", (_db, state, player, answer, data) => {
  const drake = alive(state, data.drake as string);
  const other = alive(state, answer.iids?.[0]);
  if (!drake) return;
  if (!other) {
    sacrifice(state, drake.iid);
    return;
  }
  const theirs = other.controller;
  drake.controller = theirs;
  other.controller = player;
  drake.sick = true;
  other.sick = true;
  log(state, `${playerName(state, player)} échange ${drake.name} contre ${other.name}.`);
});

defineCard("Glen Elendra Archmage", {
  complete: true,
  activated: [
    {
      label: "{U}, se sacrifier : contrecarrer un sort non-créature",
      cost: { mana: "{U}", sacrificeSelf: true },
      targets: [{ kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, targets }) => {
        const iid = targetCard(targets[0]);
        const item = state.stack.find((s) => s.iid === iid && !s.ability);
        if (item) counterItem(db, state, item);
      },
    },
  ],
  triggered: [persist],
});

defineCard("Kiki-Jiki, Mirror Breaker", {
  complete: true,
  activated: [
    {
      label: "{T} : créer une copie (avec célérité) d'une de tes créatures non légendaires",
      cost: { tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature non légendaire que tu contrôles", where: (state, db, iid) => !isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const card = structuredClone(cardData(db, { ...t, animated: undefined }));
        const [tok] = createToken(state, controller, card, 1);
        const inst = state.cards[tok];
        inst.grants.push("Haste");
        inst.sacrificeAtEnd = true;
        applyEtbRules(db, state, tok, 0);
        log(state, `${playerName(state, controller)} crée une copie de ${t.name} (sacrifiée à la fin du tour).`);
      },
    },
  ],
});

defineCard("Myr Scrapling", {
  complete: true,
  activated: [
    {
      label: "Se sacrifier : marqueur +1/+1 sur une créature",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Orcish Lumberjack", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier une Forêt : ajouter trois mana parmi {R} et {G}",
      cost: { tap: true, sacrifice: { n: 1, label: "une Forêt", filter: (db, state, inst) => isForest(db, state, inst) } },
      isMana: true,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Orcish Lumberjack : quel mana ?", modes: ["{R}{R}{R}", "{R}{R}{G}", "{R}{G}{G}", "{G}{G}{G}"], key: "lumberjack", data: {} }),
    },
  ],
});
defineChoice("lumberjack", (_db, state, player, answer) => {
  const g = answer.mode ?? 0;
  state.players[player].manaPool.R += 3 - g;
  state.players[player].manaPool.G += g;
});

defineCard("Wild Cantor", {
  complete: true,
  activated: [
    {
      label: "Se sacrifier : ajouter un mana de la couleur de ton choix",
      cost: { sacrificeSelf: true },
      isMana: true,
      resolve: ({ state, controller }) => askManaColor(state, controller, 1, "Wild Cantor : quelle couleur ?"),
    },
  ],
});

defineCard("Phantasmal Image", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive comme une copie d'une créature (c'est aussi une Illusion, sacrifiée quand elle est ciblée).",
    resolve: ({ db, state, controller, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const options = state.battlefield.filter((i) => i !== inst.iid && isCreature(cardData(db, state.cards[i])));
      if (!options.length) return;
      inst.copyPending = true;
      choose(state, controller, "Phantasmal Image : quelle créature copier ? (aucune = 0/0)", options, 0, 1, "phantasmalCopy", { iid: inst.iid });
    },
  },
});
defineChoice("phantasmalCopy", (db, state, player, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  delete inst.copyPending;
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!model || inst.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  card.typeLine = card.typeLine.includes("—") ? `${card.typeLine} Illusion` : `${card.typeLine} — Illusion`;
  card.oracleText = `${card.oracleText}\nWhen this creature becomes the target of a spell or ability, sacrifice it.`;
  inst.copied = card;
  log(state, `${playerName(state, player)} : Phantasmal Image devient une copie de ${card.name}.`);
  state.events.push({ kind: "etb", iid: inst.iid, player: inst.controller, from: "stack" });
});
defineKeywordAbility("phantasmal", {
  label: "Ciblée : sacrifiée",
  event: "targeted",
  condition: () => false,
  resolve: ({ state, item }) => {
    const inst = alive(state, item.source);
    if (inst) sacrifice(state, inst.iid);
  },
});

defineCard("Prime Speaker Vannifar", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier une autre créature : chercher une créature de valeur de mana +1",
      cost: { tap: true },
      costFor: (_db, _s, me): AbilityCost => ({ tap: true, sacrifice: { n: 1, label: "une autre créature", filter: (db, _state, inst) => inst.iid !== me.iid && isCreature(cardData(db, inst)) } }),
      sorcery: true,
      resolve: ({ db, state, controller, item }) => {
        const mv = ((item.data?.costMv as number[] | undefined) ?? [])[0] ?? 0;
        searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc === mv + 1, { to: "battlefield", prompt: `Choisis une carte de créature de valeur de mana ${mv + 1}.` });
      },
    },
  ],
});

defineCard("Purphoros, God of the Forge", {
  complete: true, // pas une créature sans dévotion suffisante : géré par le moteur
  triggered: [
    {
      label: "Une autre créature arrive : 2 blessures à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.iid !== me.iid && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 2);
      },
    },
  ],
  activated: [
    {
      label: "{2}{R} : tes créatures gagnent +1/+0 jusqu'à la fin du tour",
      cost: { mana: "{2}{R}" },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) pump(state, c.iid, 1, 0);
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +1/+0.`);
      },
    },
  ],
});

defineCard("Unsettled Mariner", {
  complete: true,
  triggered: [
    {
      label: "Ciblé par un adversaire : contrecarrer à moins qu'il paie {1}",
      event: "targeted",
      condition: (_db, state, me, e) => {
        if (e.controller === undefined || e.controller === me.controller) return false;
        if (e.iid) return state.cards[e.iid]?.zone === "battlefield" && state.cards[e.iid].controller === me.controller;
        return e.player === me.controller;
      },
      resolve: ({ state, event }) => {
        const item = state.stack.find((s) => s.id === event.item);
        if (!item) return;
        ask(state, { kind: "yesNo", player: item.controller, prompt: `Unsettled Mariner : payer {1} pour que « ${item.label} » ne soit pas contrecarré ?`, key: "payOrCounter", data: { item: item.id, cost: "{1}" } });
      },
    },
  ],
});

defineCard("Amoeboid Changeling", {
  complete: true,
  activated: (["AllTypes", "NoTypes"] as const).map(
    (grant): ActivatedAbility => ({
      label: grant === "AllTypes" ? "{T} : une créature gagne tous les types de créature" : "{T} : une créature perd tous les types de créature",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.grants.push(grant);
        log(state, `${t.name} ${grant === "AllTypes" ? "gagne" : "perd"} tous les types de créature jusqu'à la fin du tour.`);
      },
    }),
  ),
});

// ───────────────────────── Slivers ─────────────────────────

/** Capacité donnée à tous les Slivers : « {coût}, sacrifier ce permanent : … ». */
const sliverSac = (label: string, mana: string | undefined, resolve: ActivatedAbility["resolve"], targets?: ActivatedAbility["targets"]): ActivatedAbility => ({ label, cost: { mana, sacrificeSelf: true }, targets, resolve });

defineCard("Acidic Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent infliger 2 blessures en se sacrifiant",
      appliesTo: allSlivers,
      activated: [sliverSac("{2}, se sacrifier : 2 blessures à n'importe quelle cible", "{2}", ({ db, state, source, targets }) => targets[0] && dealDamage(state, db, source ?? null, targets[0], 2), [{ kind: "any", label: "Cible : n'importe quelle cible" }])],
    },
  ],
});

defineCard("Basal Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent se sacrifier pour {B}{B}",
      appliesTo: allSlivers,
      activated: [{ label: "Se sacrifier : ajouter {B}{B}", cost: { sacrificeSelf: true }, isMana: true, resolve: ({ state, controller }) => void (state.players[controller].manaPool.B += 2) }],
    },
  ],
});

defineCard("Cautery Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent infliger 1 blessure ou en prévenir 1 en se sacrifiant",
      appliesTo: allSlivers,
      activated: [
        sliverSac("{1}, se sacrifier : 1 blessure à n'importe quelle cible", "{1}", ({ db, state, source, targets }) => targets[0] && dealDamage(state, db, source ?? null, targets[0], 1), [{ kind: "any", label: "Cible : n'importe quelle cible" }]),
        sliverSac(
          "{1}, se sacrifier : prévenir la prochaine blessure à un joueur, un planeswalker ou un Sliver",
          "{1}",
          ({ state, targets }) => {
            const t = targets[0];
            const holder = t?.kind === "player" ? state.players[t.player] : t ? state.cards[t.iid] : undefined;
            if (!holder) return;
            holder.prevent = (holder.prevent ?? 0) + 1;
            log(state, `La prochaine blessure infligée à ${"iid" in holder ? holder.name : playerName(state, holder.id)} ce tour-ci sera prévenue.`);
          },
          [{ kind: "any", label: "Cible : un joueur, un planeswalker ou un Sliver", where: (state, db, iid) => isPlaneswalker(cardData(db, state.cards[iid])) || hasCreatureType(db, state, state.cards[iid], "Sliver") }],
        ),
      ],
    },
  ],
});

const regenSelf = (label: string, cost: AbilityCost): ActivatedAbility => ({
  label,
  cost,
  resolve: ({ state, source }) => {
    const me = alive(state, source?.iid);
    if (!me) return;
    me.regen = (me.regen ?? 0) + 1;
    log(state, `${me.name} sera régénéré s'il doit être détruit ce tour-ci.`);
  },
});

defineCard("Clot Sliver", { complete: true, statics: [{ label: "Les Slivers peuvent se régénérer", appliesTo: allSlivers, activated: [regenSelf("{2} : régénérer ce Sliver", { mana: "{2}" })] }] });

defineCard("Sedge Sliver", {
  complete: true,
  statics: [
    { label: "Les Slivers ont +1/+1 si leur contrôleur contrôle un Marais", appliesTo: allSlivers, power: (db, state, _me, o) => (controlsSwamp(db, state, o.controller) ? 1 : 0), toughness: (db, state, _me, o) => (controlsSwamp(db, state, o.controller) ? 1 : 0) },
    { label: "Les Slivers peuvent se régénérer pour {B}", appliesTo: allSlivers, activated: [regenSelf("{B} : régénérer ce Sliver", { mana: "{B}" })] },
  ],
});

defineCard("Poultice Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent régénérer un Sliver",
      appliesTo: allSlivers,
      activated: [
        {
          label: "{2}, {T} : régénérer un Sliver ciblé",
          cost: { mana: "{2}", tap: true },
          targets: [{ kind: "sliver", label: "Cible : un Sliver" }],
          resolve: ({ state, targets }) => {
            const t = alive(state, targetCard(targets[0]));
            if (!t) return;
            t.regen = (t.regen ?? 0) + 1;
            log(state, `${t.name} sera régénéré s'il doit être détruit ce tour-ci.`);
          },
        },
      ],
    },
  ],
});

defineCard("Darkheart Sliver", {
  complete: true,
  statics: [{ label: "Les Slivers peuvent se sacrifier pour 3 PV", appliesTo: allSlivers, activated: [sliverSac("Se sacrifier : gagner 3 PV", undefined, ({ state, controller }) => gainLife(state, controller, 3))] }],
});

defineCard("Mnemonic Sliver", {
  complete: true,
  statics: [{ label: "Les Slivers peuvent se sacrifier pour piocher", appliesTo: allSlivers, activated: [sliverSac("{2}, se sacrifier : piocher une carte", "{2}", ({ state, controller }) => drawCards(state, controller, 1))] }],
});

defineCard("Firewake Sliver", {
  complete: true,
  statics: [
    { label: "Les Slivers ont la célérité", appliesTo: allSlivers, keywords: ["Haste"] },
    {
      label: "Les Slivers peuvent donner +2/+2 à un Sliver en se sacrifiant",
      appliesTo: allSlivers,
      activated: [
        sliverSac("{1}, se sacrifier : un Sliver gagne +2/+2", "{1}", ({ state, targets }) => {
          const t = alive(state, targetCard(targets[0]));
          if (t) pump(state, t.iid, 2, 2);
        }, [{ kind: "sliver", label: "Cible : un Sliver" }]),
      ],
    },
  ],
});

defineCard("Dormant Sliver", {
  complete: true,
  statics: [
    { label: "Les Slivers ont le défenseur", appliesTo: allSlivers, keywords: ["Defender"] },
    { label: "Les Slivers font piocher en arrivant", appliesTo: allSlivers, triggered: [{ label: "Piocher une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) }] },
  ],
});

defineCard("Dregscape Sliver", {
  complete: true,
  activated: [unearth("{2}")],
  statics: [
    {
      label: "Les cartes de créature Sliver de ton cimetière ont l'exhumation {2}",
      appliesTo: (db, _s, me, o) => o.zone === "graveyard" && o.owner === me.controller && o.name !== "Dregscape Sliver" && isCreature(cardData(db, o)) && isSliverCard(cardData(db, o)),
      activated: [unearth("{2}")],
    },
  ],
});

defineCard("Frenzy Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers ont la frénésie 1",
      appliesTo: allSlivers,
      triggered: [{ label: "Frénésie 1 : non bloqué, +1/+0", event: "unblocked", condition: self, resolve: ({ state, source }) => source && pump(state, source.iid, 1, 0) }],
    },
  ],
});

defineCard("Fungus Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers blessés reçoivent un marqueur +1/+1",
      appliesTo: allSlivers,
      triggered: [
        {
          label: "Blessé : marqueur +1/+1",
          event: "damage",
          condition: (_db, _s, me, e) => e.target === me.iid,
          resolve: ({ state, source }) => {
            const me = alive(state, source?.iid);
            if (me) addCounters(state, me.iid, "+1/+1", 1);
          },
        },
      ],
    },
  ],
});

defineCard("Hollowhead Sliver", {
  complete: true,
  statics: [{ label: "Tes Slivers peuvent piocher en défaussant", appliesTo: yourSlivers, activated: [{ label: "{T}, défausser une carte : piocher une carte", cost: { tap: true, discard: 1 }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }] }],
});

defineCard("Lazotep Sliver", {
  complete: true,
  statics: [
    {
      label: "Tes Slivers ont l'affliction 2",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Affliction 2 : le joueur défenseur perd 2 PV",
          event: "blocks",
          // Une seule fois, même avec plusieurs bloqueurs.
          condition: (_db, state, me, e) => e.target === me.iid && state.combat?.blocks.find((b) => b.attacker === me.iid)?.blocker === e.iid,
          resolve: ({ state, event }) => {
            if (event.player === undefined) return;
            loseLife(state, event.player, 2);
            log(state, `${playerName(state, event.player)} perd 2 PV (affliction).`);
          },
        },
      ],
    },
  ],
  triggered: [
    {
      label: "Un Sliver non-jeton meurt : amasser des Slivers 2",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && !e.snapshot.isToken && e.snapshot.controller === me.controller && isSliverCard(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller }) => {
        let army = battlefieldOf(state, controller).find((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Army"));
        if (!army) army = state.cards[createToken(state, controller, SLIVER_ARMY, 1)[0]];
        addCounters(state, army.iid, "+1/+1", 2);
        log(state, `${playerName(state, controller)} amasse des Slivers 2.`);
      },
    },
  ],
});

defineCard("Leeching Sliver", {
  complete: true,
  triggered: [
    {
      label: "Un de tes Slivers attaque : le joueur défenseur perd 1 PV",
      event: "attacks",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && isSliver(db, state, c);
      },
      resolve: ({ state, event }) => {
        if (event.defender === undefined) return;
        loseLife(state, event.defender, 1);
        log(state, `${playerName(state, event.defender)} perd 1 PV.`);
      },
    },
  ],
});

const sliversOnField = (db: CardDb, state: GameState) => state.battlefield.filter((i) => isSliver(db, state, state.cards[i])).length;

defineCard("Magma Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent donner +X/+0 à un Sliver",
      appliesTo: allSlivers,
      activated: [
        {
          label: "{T} : un Sliver gagne +X/+0 (X = nombre de Slivers)",
          cost: { tap: true },
          targets: [{ kind: "sliver", label: "Cible : un Sliver" }],
          resolve: ({ db, state, targets }) => {
            const t = alive(state, targetCard(targets[0]));
            if (!t) return;
            const x = sliversOnField(db, state);
            pump(state, t.iid, x, 0);
            log(state, `${t.name} gagne +${x}/+0.`);
          },
        },
      ],
    },
  ],
});

defineCard("Opaline Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers ciblés par un sort adverse font piocher",
      appliesTo: allSlivers,
      triggered: [
        {
          label: "Ciblé par un sort adverse : piocher une carte",
          event: "targeted",
          condition: (_db, state, me, e) => e.iid === me.iid && e.controller !== undefined && isOpponent(state, me.controller, e.controller) && !!state.stack.find((s) => s.id === e.item && !s.ability),
          resolve: ({ state, controller }) => drawCards(state, controller, 1),
        },
      ],
    },
  ],
});

defineCard("Plague Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers blessent leur contrôleur à son entretien",
      appliesTo: allSlivers,
      triggered: [{ label: "1 blessure à son contrôleur", event: "upkeep", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ db, state, controller, source }) => dealDamage(state, db, source ?? null, { kind: "player", player: controller }, 1) }],
    },
  ],
});

defineCard("Pulmonic Sliver", { complete: true, statics: [{ label: "Les Slivers ont le vol", appliesTo: allSlivers, keywords: ["Flying"] }] }); // retour sur la bibliothèque : géré par le moteur

defineCard("Regal Sliver", {
  complete: true,
  statics: [
    {
      label: "Tes Slivers donnent le titre de monarque en arrivant",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Monarque, ou +1/+1 à tes Slivers si tu l'es déjà",
          event: "etb",
          condition: self,
          resolve: ({ db, state, controller }) => {
            if (state.monarch !== controller) return becomeMonarch(state, controller);
            for (const c of battlefieldOf(state, controller)) if (isSliver(db, state, c)) pump(state, c.iid, 1, 1);
            log(state, `Les Slivers de ${playerName(state, controller)} gagnent +1/+1.`);
          },
        },
      ],
    },
  ],
});

defineCard("Screeching Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers peuvent faire meuler une carte",
      appliesTo: allSlivers,
      activated: [
        {
          label: "{T} : un joueur meule une carte",
          cost: { tap: true },
          targets: [{ kind: "player", label: "Cible : un joueur" }],
          resolve: ({ state, targets }) => {
            const t = targets[0];
            if (t?.kind !== "player") return;
            const top = state.players[t.player].library[0];
            if (!top) return;
            moveCard(state, top, "graveyard");
            log(state, `${playerName(state, t.player)} meule ${state.cards[top].name}.`);
          },
        },
      ],
    },
  ],
});

defineCard("Shadow Sliver", { complete: true, statics: [{ label: "Les Slivers ont l'ombre", appliesTo: allSlivers, keywords: ["Shadow"] }] });

defineCard("Sidewinder Sliver", {
  complete: true,
  statics: [
    {
      label: "Les Slivers ont le débordement",
      appliesTo: allSlivers,
      keywords: ["Flanking"],
      triggered: [
        {
          label: "Débordement : le bloqueur prend -1/-1",
          event: "blocks",
          condition: (db, state, me, e) => e.target === me.iid && !!e.iid && !!state.cards[e.iid] && !hasKeyword(db, state, state.cards[e.iid], "Flanking"),
          resolve: ({ state, event }) => {
            const b = alive(state, event.iid);
            if (!b) return;
            pump(state, b.iid, -1, -1);
            log(state, `${b.name} prend -1/-1 (débordement).`);
          },
        },
      ],
    },
  ],
});

defineCard("Taunting Sliver", {
  complete: true,
  statics: [
    {
      label: "Tes Slivers provoquent une créature en arrivant",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Provoquer une créature adverse",
          event: "etb",
          condition: self,
          targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire" }],
          resolve: ({ state, controller, targets }) => {
            const t = alive(state, targetCard(targets[0]));
            if (!t) return;
            t.goadedBy = controller;
            log(state, `${t.name} est provoqué.`);
          },
        },
      ],
    },
  ],
});

defineCard("Tempered Sliver", {
  complete: true,
  statics: [
    {
      label: "Tes Slivers grandissent en blessant un joueur",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Blessures de combat à un joueur : marqueur +1/+1",
          event: "combatDamagePlayer",
          condition: self,
          resolve: ({ state, source }) => {
            const me = alive(state, source?.iid);
            if (me) addCounters(state, me.iid, "+1/+1", 1);
          },
        },
      ],
    },
  ],
});

defineCard("Capricious Sliver", {
  complete: true,
  statics: [
    {
      label: "Tes Slivers exilent le dessus de ta bibliothèque en blessant un joueur",
      appliesTo: yourSlivers,
      triggered: [
        {
          label: "Blessures de combat à un joueur : exiler le dessus, jouable ce tour-ci",
          event: "combatDamagePlayer",
          condition: self,
          resolve: ({ state, controller }) => {
            const top = state.players[controller].library[0];
            if (!top) return;
            moveCard(state, top, "exile");
            state.cards[top].playable = { player: controller, until: state.turn };
            log(state, `${playerName(state, controller)} exile ${state.cards[top].name} : jouable ce tour-ci.`);
          },
        },
      ],
    },
  ],
});

defineCard("Toxin Sliver", {
  complete: true,
  triggered: [
    {
      label: "Un Sliver blesse une créature en combat : la détruire",
      event: "damage",
      condition: (db, state, _me, e) => !!e.combat && !!e.target && damageBySliver(db, state, e),
      resolve: ({ db, state, event }) => {
        const t = alive(state, event.target);
        if (!t) return;
        t.regen = 0; // ne peut pas être régénérée
        if (destroy(state, db, t.iid)) log(state, `${t.name} est détruite (Toxin Sliver).`);
      },
    },
  ],
});

defineCard("Ward Sliver", {
  complete: true,
  triggered: [
    {
      label: "Choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Ward Sliver : quelle couleur ?", modes: COLOR_NAMES, key: "sprawlColor", data: { iid: source?.iid } }),
    },
  ],
  statics: WUBRG.map((c, i) => ({
    label: `Les Slivers ont la protection contre le ${COLOR_NAMES[i].toLowerCase()}`,
    appliesTo: (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => me.chosenColor === c && isSliver(db, state, o),
    keywords: [`Protection from ${COLOR_WORDS[i]}`],
  })),
});

// ───────────────────────── Artefacts et enchantements ─────────────────────────

/** Le sort lancé (iid de l'événement) est-il du type choisi par ce permanent ? */
const castOfChosenType = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const spellInst = e.iid ? state.cards[e.iid] : undefined;
  return !!spellInst && !!me.chosenType && e.player === me.controller && cardHasType(cardData(db, spellInst), me.chosenType);
};
const yourChosen = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) =>
  !!me.chosenType && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, me.chosenType);

defineCard("Chronicle of Victory", {
  complete: true,
  etb: { chooseType: true },
  statics: [{ label: "Tes créatures du type choisi : +2/+2, initiative et piétinement", appliesTo: yourChosen, power: 2, toughness: 2, keywords: ["First strike", "Trample"] }],
  triggered: [{ label: "Sort du type choisi : piocher", event: "cast", condition: castOfChosenType, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Door of Destinies", {
  complete: true,
  etb: { chooseType: true },
  statics: [
    {
      label: "Tes créatures du type choisi : +1/+1 par marqueur de charge",
      appliesTo: yourChosen,
      power: (_db, _s, me) => me.counters.charge ?? 0,
      toughness: (_db, _s, me) => me.counters.charge ?? 0,
    },
  ],
  triggered: [
    {
      label: "Sort du type choisi : marqueur de charge",
      event: "cast",
      condition: castOfChosenType,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "charge", 1);
      },
    },
  ],
});

defineCard("Patchwork Banner", {
  complete: true,
  etb: { chooseType: true },
  statics: [{ label: "Tes créatures du type choisi : +1/+1", appliesTo: yourChosen, power: 1, toughness: 1 }],
});

/** Deux créatures partagent-elles au moins un type de créature ? */
function sharesCreatureType(db: CardDb, state: GameState, a: CardInstance, b: CardInstance): boolean {
  const ca = cardData(db, a);
  if (ca.keywords.includes("Changeling") || a.grants.includes("AllTypes")) return subtypes(cardData(db, b)).length > 0 || cardData(db, b).keywords.includes("Changeling") || b.grants.includes("AllTypes");
  return subtypes(ca).some((t) => hasCreatureType(db, state, b, t));
}

defineCard("Coat of Arms", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par autre créature qui partage un type de créature",
      appliesTo: (db, _s, _me, o) => o.zone === "battlefield" && isCreature(cardData(db, o)),
      power: (db, state, _me, o) => coatBonus(db, state, o),
      toughness: (db, state, _me, o) => coatBonus(db, state, o),
    },
  ],
});
function coatBonus(db: CardDb, state: GameState, o: CardInstance): number {
  return state.battlefield.filter((i) => i !== o.iid && isCreature(cardData(db, state.cards[i])) && sharesCreatureType(db, state, o, state.cards[i])).length;
}

defineCard("Cryptolith Rite", {
  complete: true,
  statics: [{ label: "Tes créatures produisent du mana de toutes les couleurs", appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)), manaAny: true }],
});

defineCard("Earthcraft", {
  complete: true,
  activated: [
    {
      label: "Engager une de tes créatures : dégager un terrain de base",
      cost: { tapCreatures: { n: 1, label: "une créature dégagée", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
      targets: [{ kind: "land", label: "Cible : un terrain de base", where: (state, db, iid) => cardData(db, state.cards[iid]).typeLine.includes("Basic") }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) untap(state, t);
      },
    },
  ],
});

defineCard("Intruder Alarm", {
  complete: true, // « ne se dégagent pas » : géré par le moteur
  triggered: [
    {
      label: "Une créature arrive : dégager toutes les créatures",
      event: "etb",
      condition: (db, state, _me, e) => !!alive(state, e.iid) && isCreature(cardData(db, state.cards[e.iid!])),
      resolve: ({ db, state }) => {
        for (const iid of state.battlefield) if (isCreature(cardData(db, state.cards[iid]))) untap(state, state.cards[iid]);
        log(state, "Toutes les créatures se dégagent (Intruder Alarm).");
      },
    },
  ],
});

defineCard("Mana Echoes", {
  complete: true,
  triggered: [
    {
      label: "Une créature arrive : {C} par créature qui partage un type avec elle",
      event: "etb",
      condition: (db, state, _me, e) => !!alive(state, e.iid) && isCreature(cardData(db, state.cards[e.iid!])),
      resolve: ({ db, state, controller, event }) => {
        const c = alive(state, event.iid);
        if (!c) return;
        const n = creaturesOf(db, state, controller).filter((o) => o.iid === c.iid || sharesCreatureType(db, state, c, o)).length;
        if (n > 0) askYesNo(state, controller, `Mana Echoes : ajouter ${n} mana incolore ?`, "manaEchoes", { n });
      },
    },
  ],
});
defineChoice("manaEchoes", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const n = data.n as number;
  state.players[player].manaPool.C += n;
  log(state, `${playerName(state, player)} ajoute ${n} mana incolore (Mana Echoes).`);
});

const PERMANENT_TYPES = ["Artifact", "Creature", "Enchantment", "Land", "Planeswalker", "Battle"];
const permanentTypes = (c: Card) => PERMANENT_TYPES.filter((t) => c.typeLine.split(" — ")[0].includes(t));

defineCard("Cloudstone Curio", {
  complete: true,
  triggered: [
    {
      label: "Un permanent non-artefact arrive : renvoyer un autre permanent du même type",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && !isArtifact(cardData(db, c));
      },
      resolve: ({ db, state, controller, event }) => {
        const c = alive(state, event.iid);
        if (!c) return;
        const types = permanentTypes(cardData(db, c));
        const options = battlefieldOf(state, controller)
          .filter((o) => o.iid !== c.iid && permanentTypes(cardData(db, o)).some((t) => types.includes(t)))
          .map((o) => o.iid);
        choose(state, controller, `Cloudstone Curio : renvoyer un autre permanent qui partage un type avec ${c.name} ? (facultatif)`, options, 0, 1, "bounceToHand");
      },
    },
  ],
});

defineCard("The Ozolith", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures part avec des marqueurs : ils vont sur The Ozolith",
      event: "leaves",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.iid !== me.iid && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) && Object.values(e.snapshot.counters).some((n) => n > 0),
      resolve: ({ state, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me || !event.snapshot) return;
        for (const [k, n] of Object.entries(event.snapshot.counters)) if (n > 0) addCounters(state, me.iid, k, n);
        log(state, `Les marqueurs de ${event.snapshot.name} vont sur The Ozolith.`);
      },
    },
    {
      label: "Début du combat : tu peux déplacer les marqueurs de The Ozolith sur une créature",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller && Object.values(me.counters).some((n) => n > 0),
      targets: [{ kind: "creature", label: "Cible : une créature (tu pourras encore refuser le déplacement)" }],
      resolve: ({ state, controller, source, targets }) => {
        const me = alive(state, source?.iid);
        const t = alive(state, targetCard(targets[0]));
        // « if The Ozolith has counters on it » : revérifié à la résolution.
        if (!me || !t || !Object.values(me.counters).some((n) => n > 0)) return;
        const what = Object.entries(me.counters).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ");
        askYesNo(state, controller, `The Ozolith : déplacer tous ses marqueurs (${what}) sur ${t.name} ? (Non : ils restent sur The Ozolith)`, "ozolithMove", { from: me.iid, to: t.iid });
      },
    },
  ],
});

defineChoice("ozolithMove", (_db, state, _p, answer, data) => {
  const me = alive(state, data.from as string);
  const t = alive(state, data.to as string);
  if (!me) return;
  if (!answer.yes || !t) {
    log(state, "Les marqueurs restent sur The Ozolith.");
    return;
  }
  const counters = { ...me.counters };
  me.counters = {};
  for (const [k, n] of Object.entries(counters)) if (n > 0) addCounters(state, t.iid, k, n);
  log(state, `Les marqueurs de The Ozolith vont sur ${t.name}.`);
});

defineCard("Training Grounds", { complete: true });
// Training Grounds : les capacités activées de tes créatures coûtent {2} de moins (sans descendre sous un mana).
// Power Artifact : les capacités activées de l'artefact enchanté coûtent {2} de moins (même plancher d'un mana).
// Biomancer's Familiar : même effet que Training Grounds (créatures de son contrôleur).
// Heartstone : {1} de moins pour les capacités de toutes les créatures.
// Zirda, the Dawnwaker : les capacités que son contrôleur active, sauf les capacités de mana, coûtent {2} de moins (même plancher).
setActivationCostHook((db, state, inst, cost, ab) => {
  if (!cost.mana) return cost;
  const onField = inst.zone === "battlefield";
  const activator = onField ? inst.controller : inst.owner;
  const named = (name: string) => state.battlefield.filter((i) => state.cards[i] && cardData(db, state.cards[i]).name === name && state.cards[i].controller === activator && !state.cards[i].suppressed).length;
  const grounds = onField && isCreature(cardData(db, inst)) ? named("Training Grounds") + named("Biomancer's Familiar") : 0;
  const powers = onField && isArtifact(cardData(db, inst)) ? state.battlefield.filter((i) => state.cards[i]?.attachedTo === inst.iid && cardData(db, state.cards[i]).name === "Power Artifact" && !state.cards[i].suppressed).length : 0;
  // Zirda : l'activateur est le contrôleur de la source (sauf capacités « n'importe quel joueur »).
  const zirda = ab.isMana || ab.anyPlayer ? 0 : named("Zirda, the Dawnwaker");
  // Heartstone : les capacités activées de toutes les créatures coûtent {1} de moins (même plancher).
  const heartstones = onField && isCreature(cardData(db, inst)) ? state.battlefield.filter((i) => state.cards[i] && cardData(db, state.cards[i]).name === "Heartstone" && !state.cards[i].suppressed).length : 0;
  const n = 2 * (grounds + powers + zirda) + heartstones;
  if (!n) return cost;
  const symbols = cost.mana.match(/\{[^}]+\}/g) ?? [];
  const generic = symbols.filter((s) => /^\{\d+\}$/.test(s)).reduce((a, s) => a + parseInt(s.slice(1), 10), 0);
  const others = symbols.filter((s) => !/^\{\d+\}$/.test(s) && s !== "{X}").length;
  const cut = Math.min(n, generic, generic + others - 1);
  if (cut <= 0) return cost;
  const rest = generic - cut;
  const mana = (rest > 0 ? `{${rest}}` : "") + symbols.filter((s) => !/^\{\d+\}$/.test(s)).join("");
  return { ...cost, mana };
});


// ───────────────────────── Choix de zone facultatifs (Pulmonic Sliver, commandant) ─────────────────────────

defineChoice("pulmonicKeep", (_db, state, _player, answer, data) => {
  const iid = data.iid as string;
  const inst = state.cards[iid];
  if (answer.yes || inst?.zone !== "library") return;
  moveCard(state, iid, "graveyard");
  // Il meurt finalement : il quitte le champ de bataille pour le cimetière.
  for (const e of state.events) if (e.kind === "toGraveyard" && e.iid === iid) e.from = "battlefield";
  if (state.cards[iid]?.zone === "graveyard") state.events.push({ kind: "dies", iid, snapshot: data.snapshot as CardInstance, player: (data.snapshot as CardInstance).controller, iids: [] });
  log(state, `${inst.name} va finalement au cimetière.`);
});

defineChoice("commanderZone", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  const inst = state.cards[iid];
  if (!answer.yes || !inst || inst.zone !== data.zone) return;
  moveCard(state, iid, "command");
  log(state, `${playerName(state, player)} remet ${inst.name} dans la zone de commandement.`);
});
