// Cartes du deck Daretti, Scrap Savant : artefacts recyclés, défausse, gros golems et destructions de masse.
// Règles dans le moteur : Blood Moon (comme Magus of the Moon), Gauntlet of Power (mana des terrains de base),
// Mirrex (mana de n'importe quelle couleur le tour où il arrive), jeton Powerstone, jeton qui ne peut pas bloquer,
// blessures de combat retenues pour Steel Hellkite, coût supplémentaire « défausser », emblème de Koth.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemAbility, type AdditionalCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isForest, isLand, isMoonLand, isPermanentCard } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules } from "../game.ts";
import { dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, playerName, random, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, becomeCreature, make, self, targetCard, targetOptions } from "./brago.ts";
import { choose, createTreasures, delay } from "./urdragon.ts";

const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];
const artifactInst = (db: CardDb, _s: GameState, i: CardInstance) => isArtifact(cardData(db, i));

/** Coût supplémentaire : défausser N cartes. */
const discardCost = (n = 1): AdditionalCost => ({ label: n > 1 ? `${n} cartes à défausser` : "une carte à défausser", zone: "hand", discard: true, count: n, filter: () => true });

/** Met une carte sur le champ de bataille sous le contrôle de `controller` et applique ses règles d'arrivée. */
function putOnBattlefield(db: CardDb, state: GameState, iid: string, controller?: number) {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  if (controller !== undefined) inst.controller = controller;
  applyEtbRules(db, state, iid, 0);
}

function isMountain(db: CardDb, state: GameState, inst: CardInstance): boolean {
  const c = cardData(db, inst);
  return isLand(c) && (c.typeLine.includes("Mountain") || isMoonLand(db, state, inst));
}

/** Le terrain a-t-il ce type de terrain de base (Blood Moon et Yavimaya compris) ? */
function hasLandType(db: CardDb, state: GameState, inst: CardInstance, type: string): boolean {
  const c = cardData(db, inst);
  if (!isLand(c)) return false;
  if (isMoonLand(db, state, inst)) return type === "Mountain";
  if (type === "Forest" && isForest(db, state, inst)) return true;
  return c.typeLine.includes(type);
}

const POWERSTONE = tokenDef("Powerstone", "Token Artifact — Powerstone", null, null, [], [], "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.");
const CONSTRUCT = tokenDef("Construct", "Token Artifact Creature — Construct", 1, 1, []);
const SERVO = tokenDef("Servo", "Token Artifact Creature — Servo", 1, 1, []);
const PHYREXIAN_MYR = tokenDef("Phyrexian Myr", "Token Artifact Creature — Phyrexian Myr", 1, 1, []);
const MITE = tokenDef("Phyrexian Mite", "Token Artifact Creature — Phyrexian Mite", 1, 1, [], ["Toxic"], "Toxic 1\nThis token can't block.");
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const GOLEM_FLYING = tokenDef("Golem (vol)", "Token Artifact Creature — Golem", 3, 3, [], ["Flying"]);
const GOLEM_VIGILANCE = tokenDef("Golem (vigilance)", "Token Artifact Creature — Golem", 3, 3, [], ["Vigilance"]);
const GOLEM_TRAMPLE = tokenDef("Golem (piétinement)", "Token Artifact Creature — Golem", 3, 3, [], ["Trample"]);
for (const t of ["Powerstone", "Phyrexian Myr", "Phyrexian Mite", "Golem (vol)", "Golem (vigilance)", "Golem (piétinement)"]) defineCard(t, { complete: true });

// ───────────────────────── Créatures ─────────────────────────

defineCard("Bosh, Iron Golem", {
  complete: true,
  activated: [
    {
      label: "{3}{R}, sacrifier un artefact : blessures égales à sa valeur de mana à n'importe quelle cible",
      cost: { mana: "{3}{R}", sacrifice: { n: 1, label: "un artefact", filter: artifactInst } },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, item, source, targets }) => {
        const mv = (item.data?.costMv as number[] | undefined)?.[0] ?? 0;
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], mv);
      },
    },
  ],
});

function levelerDestroy(db: CardDb, state: GameState, controller: number, sourceIid?: string) {
  const opts = targetOptions(db, state, { kind: "nonlandPermanent", label: "" }, controller, sourceIid);
  choose(state, controller, "Cityscape Leveler : détruire jusqu'à un permanent non-terrain (son contrôleur crée un Powerstone engagé)", opts, 0, 1, "levelerDestroy");
}
defineChoice("levelerDestroy", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  const ctrl = t.controller;
  if (destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
  const [tok] = make(state, ctrl, POWERSTONE);
  if (tok) state.cards[tok].tapped = true;
});
defineCard("Cityscape Leveler", {
  complete: true,
  triggered: [
    { label: "Quand tu le lances : détruire jusqu'à un permanent non-terrain", event: "cast", condition: (_db, _s, me, e) => e.iid === me.iid, fromGraveyard: true, resolve: ({ db, state, controller, item }) => levelerDestroy(db, state, controller, item.source) },
    { label: "Attaque : détruire jusqu'à un permanent non-terrain", event: "attacks", condition: self, resolve: ({ db, state, controller, source }) => levelerDestroy(db, state, controller, source?.iid) },
  ],
  activated: [
    {
      label: "Exhumation {8}",
      zone: "graveyard",
      sorcery: true,
      cost: { mana: "{8}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "graveyard") return;
        putOnBattlefield(db, state, source.iid, controller);
        const inst = state.cards[source.iid];
        inst.unearthed = true;
        inst.grants.push("Haste");
        delay(state, "unearthExile", controller, { iid: inst.iid });
        log(state, `${inst.name} est exhumé.`);
      },
    },
  ],
});

defineCard("Feldon of the Third Path", {
  complete: true,
  activated: [
    {
      label: "{2}{R}, {T} : copie (artefact, célérité) d'une carte de créature de ton cimetière, sacrifiée à la fin du tour",
      cost: { mana: "{2}{R}", tap: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        const card = cardData(db, state.cards[iid]);
        const def = { ...card, typeLine: card.typeLine.includes("Artifact") ? card.typeLine : `Artifact ${card.typeLine}` };
        const [tok] = make(state, controller, def);
        if (!tok) return;
        state.cards[tok].grants.push("Haste");
        state.cards[tok].sacrificeAtEnd = true;
        applyEtbRules(db, state, tok, 0);
      },
    },
  ],
});

defineCard("Meteor Golem", {
  complete: true,
  triggered: [
    {
      label: "Détruire un permanent non-terrain d'un adversaire",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain d'un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && destroy(state, db, t.iid)) log(state, `${t.name} est détruit.`);
      },
    },
  ],
});

defineCard("Mishra, Excavation Prodigy", {
  complete: true,
  activated: [{ label: "{1}, {T}, défausser une carte : pioche une carte", cost: { mana: "{1}", tap: true, discard: 1 }, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
  triggered: [
    {
      label: "Tu te défausses d'une carte d'artefact : ajouter {R}{R} (une fois par tour)",
      event: "toGraveyard",
      condition: (db, state, me, e) => {
        if (e.from !== "hand" || e.player !== me.controller || !e.iid || me.activations.mishra) return false;
        if (!isArtifact(cardData(db, state.cards[e.iid]))) return false;
        me.activations.mishra = 1;
        return true;
      },
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.R += 2;
        log(state, `${playerName(state, controller)} ajoute {R}{R} (Mishra).`);
      },
    },
  ],
});

defineCard("Myr Sire", {
  complete: true,
  triggered: [{ label: "Meurt : créer un Myr phyrexian 1/1", event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => void make(state, controller, PHYREXIAN_MYR) }],
});

defineCard("Soul of New Phyrexia", {
  complete: true,
  activated: [
    { label: "{5} : tes permanents gagnent l'indestructible jusqu'à la fin du tour", cost: { mana: "{5}" }, resolve: ({ state, controller }) => allIndestructible(state, controller) },
    { label: "{5}, exiler depuis ton cimetière : tes permanents gagnent l'indestructible", zone: "graveyard", cost: { mana: "{5}", exileSelf: true }, resolve: ({ state, controller }) => allIndestructible(state, controller) },
  ],
});
function allIndestructible(state: GameState, controller: number) {
  for (const i of battlefieldOf(state, controller)) grantUntilEndOfTurn(state, i.iid, "Indestructible");
  log(state, `Les permanents de ${playerName(state, controller)} gagnent l'indestructible jusqu'à la fin du tour.`);
}

defineCard("Steel Hellkite", {
  complete: true,
  activated: [
    { label: "{2} : +1/+0 jusqu'à la fin du tour", cost: { mana: "{2}" }, resolve: ({ state, source }) => source && pump(state, source.iid, 1, 0) },
    {
      label: "{X} : détruire les permanents non-terrain de valeur X des joueurs qu'il a blessés en combat ce tour (une fois par tour)",
      cost: { mana: "{X}" },
      oncePerTurn: true,
      resolve: ({ db, state, source, x }) => {
        const hit = state.players.filter((p) => source?.activations[`hit${p.id}`]).map((p) => p.id);
        if (!hit.length) {
          log(state, "Steel Hellkite n'a blessé aucun joueur en combat ce tour-ci.");
          return;
        }
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (!c || !hit.includes(c.controller)) continue;
          const card = cardData(db, c);
          if (isLand(card) || card.cmc !== x) continue;
          if (destroy(state, db, iid)) log(state, `${c.name} est détruit (Steel Hellkite).`);
        }
      },
    },
  ],
});

const LAND_TYPES = ["Plains", "Island", "Swamp", "Mountain", "Forest"];
const LAND_TYPE_FR: Record<string, string> = { Plains: "Plaine", Island: "Île", Swamp: "Marais", Mountain: "Montagne", Forest: "Forêt" };
function titanStep(db: CardDb, state: GameState, player: number, from: number, picked: string[]) {
  for (let i = from; i < LAND_TYPES.length; i++) {
    const type = LAND_TYPES[i];
    const opts = state.battlefield.filter((iid) => state.cards[iid] && hasLandType(db, state, state.cards[iid], type));
    if (!opts.length) continue;
    choose(state, player, `Sundering Titan : choisis un terrain ${LAND_TYPE_FR[type]} à détruire.`, opts, 1, 1, "titanPick", { i, picked });
    return;
  }
  for (const iid of new Set(picked)) {
    const t = alive(state, iid);
    if (t && destroy(state, db, iid)) log(state, `${t.name} est détruit (Sundering Titan).`);
  }
}
defineChoice("titanPick", (db, state, player, answer, data) => {
  const picked = [...(data.picked as string[]), ...(answer.iids ?? [])];
  titanStep(db, state, player, (data.i as number) + 1, picked);
});
const titanTrigger = (event: "etb" | "leaves"): TriggeredAbility => ({
  label: event === "etb" ? "Arrive : détruire un terrain de chaque type de base" : "Quitte le champ de bataille : détruire un terrain de chaque type de base",
  event,
  condition: self,
  fromGraveyard: event === "leaves",
  resolve: ({ db, state, controller }) => titanStep(db, state, controller, 0, []),
});
defineCard("Sundering Titan", { complete: true, triggered: [titanTrigger("etb"), titanTrigger("leaves")] });

defineCard("Scuttling Doom Engine", {
  complete: true, // « ne peut pas être bloquée par les créatures de force 2 ou moins » : dans le moteur
  triggered: [
    {
      label: "Meurt : 6 blessures à un adversaire ou un planeswalker",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      targets: [{ kind: "opponentOrPlaneswalker", label: "Cible : un adversaire ou un planeswalker" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 6);
      },
    },
  ],
});

defineCard("Triplicate Titan", {
  complete: true,
  triggered: [
    {
      label: "Meurt : trois Golems 3/3 (vol, vigilance, piétinement)",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller }) => {
        make(state, controller, GOLEM_FLYING);
        make(state, controller, GOLEM_VIGILANCE);
        make(state, controller, GOLEM_TRAMPLE);
      },
    },
  ],
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineEmblemAbility("koth", {
  appliesTo: (db, state, inst) => isMountain(db, state, inst),
  ability: {
    label: "{T} : 1 blessure à n'importe quelle cible (emblème de Koth)",
    cost: { tap: true },
    targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
    resolve: ({ db, state, source, targets }) => {
      if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
    },
  },
});
defineCard("Koth of the Hammer", {
  complete: true,
  activated: [
    {
      label: "+1 : dégager une Montagne, qui devient une créature 4/4 jusqu'à la fin du tour",
      cost: { loyalty: 1 },
      sorcery: true,
      targets: [{ kind: "land", label: "Cible : une Montagne", where: (s, db, iid) => isMountain(db, s, s.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.tapped = false;
        t.animated = { power: 4, toughness: 4, type: "Elemental", keywords: [], colors: ["R"] };
        log(state, `${t.name} devient une créature Élémental 4/4 rouge jusqu'à la fin du tour.`);
      },
    },
    {
      label: "−2 : ajouter {R} par Montagne que tu contrôles",
      cost: { loyalty: -2 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const n = battlefieldOf(state, controller).filter((i) => isMountain(db, state, i)).length;
        state.players[controller].manaPool.R += n;
        log(state, `${playerName(state, controller)} ajoute ${n} mana rouge.`);
      },
    },
    {
      label: "−5 : emblème (tes Montagnes : « {T} : 1 blessure à n'importe quelle cible »)",
      cost: { loyalty: -5 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("koth");
        log(state, `${playerName(state, controller)} obtient l'emblème de Koth.`);
      },
    },
  ],
});

defineCard("Ugin, the Spirit Dragon", {
  complete: true,
  activated: [
    {
      label: "+2 : 3 blessures à n'importe quelle cible",
      cost: { loyalty: 2 },
      sorcery: true,
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 3);
      },
    },
    {
      label: "−X : exiler chaque permanent de couleur de valeur de mana X ou moins",
      cost: { loyalty: 0 },
      sorcery: true,
      resolve: ({ state, controller, source }) => {
        const max = source?.counters.loyalty ?? 0;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Ugin : combien de loyauté retirer (X) ?", modes: Array.from({ length: max + 1 }, (_, i) => `X = ${i}`), key: "uginSpiritX", data: { iid: source?.iid } });
      },
    },
    {
      label: "−10 : gagner 7 PV, piocher sept cartes, puis mettre jusqu'à sept permanents de ta main en jeu",
      cost: { loyalty: -10 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        gainLife(state, controller, 7);
        drawCards(state, controller, 7);
        const opts = state.players[controller].hand.filter((i) => isPermanentCard(cardData(db, state.cards[i])));
        choose(state, controller, "Ugin : quels permanents de ta main mettre sur le champ de bataille ? (jusqu'à sept)", opts, 0, 7, "putManyFromHand");
      },
    },
  ],
});
defineChoice("uginSpiritX", (db, state, _p, answer, data) => {
  const x = answer.mode ?? 0;
  const ugin = state.cards[data.iid as string];
  if (ugin?.zone === "battlefield") ugin.counters.loyalty = Math.max(0, (ugin.counters.loyalty ?? 0) - x);
  const gone = state.battlefield.filter((iid) => {
    const c = cardData(db, state.cards[iid]);
    return c.colors.length > 0 && c.cmc <= x;
  });
  for (const iid of gone) moveCard(state, iid, "exile");
  log(state, `Ugin exile ${gone.length} permanent(s) de couleur de valeur de mana ${x} ou moins.`);
});
defineChoice("putManyFromHand", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    putOnBattlefield(db, state, iid, player);
    log(state, `${state.cards[iid].name} est mis sur le champ de bataille depuis la main.`);
  }
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const spell = (name: string, s: NonNullable<Parameters<typeof defineCard>[1]["spell"]>, extra: Parameters<typeof defineCard>[1] = {}) => defineCard(name, { complete: true, spell: s, ...extra });

spell("All Is Dust", {
  targets: [],
  summary: "Chaque joueur sacrifie tous ses permanents de couleur.",
  resolve: ({ db, state }) => {
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && cardData(db, c).colors.length > 0) moveCard(state, iid, "graveyard");
    }
    log(state, "Chaque joueur sacrifie ses permanents de couleur.");
  },
});

spell("Big Score", {
  targets: [],
  additional: discardCost(),
  summary: "Coût supplémentaire : défausser une carte. Pioche deux cartes et crée deux Trésors.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    createTreasures(state, controller, 2);
  },
});

spell(
  "Blasphemous Act",
  {
    targets: [],
    summary: "Coûte {1} de moins par créature sur le champ de bataille. 13 blessures à chaque créature.",
    resolve: ({ db, state, item }) => {
      const src = item.iid ? state.cards[item.iid] : null;
      for (const iid of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) dealDamage(state, db, src, { kind: "card", iid }, 13);
    },
  },
  { selfReduction: (db, state) => state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i]))).length },
);

spell("Cathartic Reunion", {
  targets: [],
  additional: discardCost(2),
  summary: "Coût supplémentaire : défausser deux cartes. Pioche trois cartes.",
  resolve: ({ state, controller }) => drawCards(state, controller, 3),
});

spell("Chaos Warp", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Le propriétaire mélange le permanent dans sa bibliothèque, puis révèle la carte du dessus : si c'est un permanent, il la met sur le champ de bataille.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const owner = t.owner;
    if (t.isCommander) moveCard(state, t.iid, "command");
    else moveCard(state, t.iid, "library");
    log(state, `${t.name} est mélangé dans la bibliothèque de ${playerName(state, owner)}${t.isCommander ? " (le commandant retourne dans la zone de commandement)" : ""}.`);
    const lib = state.players[owner].library;
    shuffle(state, lib);
    const top = lib[0];
    if (!top) return;
    const card = cardData(db, state.cards[top]);
    log(state, `${playerName(state, owner)} révèle ${card.name}.`);
    if (isPermanentCard(card) && !(card.typeLine.includes("Aura") && isEnchantment(card))) putOnBattlefield(db, state, top, owner);
  },
});

spell("Gamble", {
  targets: [],
  summary: "Cherche une carte et la met dans ta main, puis défausse une carte au hasard.",
  resolve: ({ state, controller }) => {
    const lib = state.players[controller].library;
    if (!lib.length) return;
    choose(state, controller, "Gamble : choisis une carte de ta bibliothèque (tu en défausseras une au hasard ensuite).", [...lib], 1, 1, "gamble");
  },
});
defineChoice("gamble", (_db, state, player, answer) => {
  const p = state.players[player];
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") moveCard(state, iid, "hand");
  shuffle(state, p.library);
  if (!p.hand.length) return;
  const lost = p.hand[Math.floor(random(state) * p.hand.length)];
  moveCard(state, lost, "graveyard");
  log(state, `${p.name} prend une carte, puis défausse ${state.cards[lost].name} au hasard.`);
});

spell("Ruination", {
  targets: [],
  summary: "Détruit tous les terrains non-base.",
  resolve: ({ db, state }) => {
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      const card = c && cardData(db, c);
      if (card && isLand(card) && !card.typeLine.includes("Basic")) destroy(state, db, iid);
    }
    log(state, "Tous les terrains non-base sont détruits.");
  },
});

spell("Scrap Mastery", {
  targets: [],
  summary: "Chaque joueur exile les artefacts de son cimetière, sacrifie ses artefacts, puis met les cartes exilées sur le champ de bataille.",
  resolve: ({ db, state }) => {
    const exiled: Record<number, string[]> = {};
    for (const p of state.players.filter((x) => !x.lost)) {
      exiled[p.id] = p.graveyard.filter((i) => isArtifact(cardData(db, state.cards[i])));
      for (const i of exiled[p.id]) moveCard(state, i, "exile");
    }
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && isArtifact(cardData(db, c))) moveCard(state, iid, "graveyard");
    }
    for (const [pid, ids] of Object.entries(exiled)) for (const i of ids) if (state.cards[i]?.zone === "exile") putOnBattlefield(db, state, i, Number(pid));
    log(state, "Scrap Mastery : les artefacts des cimetières remplacent ceux du champ de bataille.");
  },
});

spell("Seize the Spoils", {
  targets: [],
  additional: discardCost(),
  summary: "Coût supplémentaire : défausser une carte. Pioche deux cartes et crée un Trésor.",
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 2);
    createTreasures(state, controller, 1);
  },
});

spell("Thrill of Possibility", { targets: [], additional: discardCost(), summary: "Coût supplémentaire : défausser une carte. Pioche deux cartes.", resolve: ({ state, controller }) => drawCards(state, controller, 2) });
spell("Tormenting Voice", { targets: [], additional: discardCost(), summary: "Coût supplémentaire : défausser une carte. Pioche deux cartes.", resolve: ({ state, controller }) => drawCards(state, controller, 2) });

spell("Trash for Treasure", {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte d'artefact de ton cimetière", where: (s, db, iid) => isArtifact(cardData(db, s.cards[iid])) }],
  additional: { label: "un artefact à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier un artefact. Renvoie un artefact de ton cimetière sur le champ de bataille.",
  resolve: ({ db, state, controller, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid || state.cards[iid]?.zone !== "graveyard") return;
    putOnBattlefield(db, state, iid, controller);
    log(state, `${state.cards[iid].name} revient sur le champ de bataille.`);
  },
});

spell("Warp World", {
  targets: [],
  summary: "Chaque joueur mélange ses permanents dans sa bibliothèque, révèle autant de cartes et met les artefacts, créatures, terrains puis enchantements révélés sur le champ de bataille.",
  resolve: ({ db, state }) => {
    const players = state.players.filter((p) => !p.lost);
    const counts: Record<number, number> = {};
    for (const p of players) counts[p.id] = 0;
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (!c || counts[c.owner] === undefined) continue;
      if (c.isCommander) {
        moveCard(state, iid, "command");
        continue;
      }
      counts[c.owner]++;
      moveCard(state, iid, "library");
    }
    const revealed: Record<number, string[]> = {};
    for (const p of players) {
      shuffle(state, p.library);
      revealed[p.id] = p.library.slice(0, counts[p.id]);
      log(state, `${p.name} révèle ${revealed[p.id].length} carte(s).`);
    }
    const isAura = (iid: string) => cardData(db, state.cards[iid]).typeLine.includes("Aura");
    const first = (iid: string) => ((c) => isArtifact(c) || isCreature(c) || isLand(c))(cardData(db, state.cards[iid])) && !isAura(iid);
    const second = (iid: string) => isEnchantment(cardData(db, state.cards[iid])) && !isAura(iid);
    for (const p of players) for (const iid of revealed[p.id].filter(first)) putOnBattlefield(db, state, iid, p.id);
    for (const p of players) for (const iid of revealed[p.id].filter((i) => state.cards[i]?.zone === "library" && second(i))) putOnBattlefield(db, state, iid, p.id);
    for (const p of players) for (const iid of revealed[p.id].filter((i) => state.cards[i]?.zone === "library")) moveCard(state, iid, "library", "bottom");
  },
});

spell("Whipflare", {
  targets: [],
  summary: "2 blessures à chaque créature non-artefact.",
  resolve: ({ db, state, item }) => {
    const src = item.iid ? state.cards[item.iid] : null;
    for (const iid of state.battlefield.filter((i) => ((c) => isCreature(c) && !isArtifact(c))(cardData(db, state.cards[i])))) dealDamage(state, db, src, { kind: "card", iid }, 2);
  },
});

// ───────────────────────── Artefacts et enchantement ─────────────────────────

defineCard("Blood Moon", { complete: true }); // dans le moteur (characteristics.ts)

defineCard("Darksteel Forge", {
  complete: true,
  statics: [{ label: "Tes artefacts ont l'indestructible", appliesTo: (db, _s, me, o) => o.controller === me.controller && isArtifact(cardData(db, o)), keywords: ["Indestructible"] }],
});

defineCard("Feldon's Cane", {
  complete: true,
  activated: [
    {
      label: "{T}, exiler : mélanger ton cimetière dans ta bibliothèque",
      cost: { tap: true, exileSelf: true },
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        for (const iid of [...p.graveyard]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        log(state, `${p.name} mélange son cimetière dans sa bibliothèque.`);
      },
    },
  ],
});

defineCard("Gauntlet of Power", {
  complete: true, // mana supplémentaire des terrains de base : dans le moteur (game.ts)
  triggered: [
    {
      label: "Arrive : choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Gauntlet of Power : quelle couleur ?", modes: COLOR_NAMES, key: "gauntletColor", data: { iid: source?.iid } }),
    },
  ],
  statics: [
    {
      label: "Les créatures de la couleur choisie gagnent +1/+1",
      appliesTo: (db, _s, me, o) => !!me.chosenColor && isCreature(cardData(db, o)) && cardData(db, o).colors.includes(me.chosenColor as never),
      power: 1,
      toughness: 1,
    },
  ],
});
defineChoice("gauntletColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (!inst) return;
  inst.chosenColor = WUBRG[answer.mode ?? 0];
  log(state, `Gauntlet of Power : couleur choisie ${COLOR_NAMES[answer.mode ?? 0].toLowerCase()}.`);
});

defineCard("Manifold Key", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : dégager un autre artefact",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "artifact", label: "Cible : un autre artefact", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
      },
    },
    {
      label: "{3}, {T} : une créature ne peut pas être bloquée ce tour-ci",
      cost: { mana: "{3}", tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Unblockable");
      },
    },
  ],
});

defineCard("Nevinyrral's Disk", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : détruire tous les artefacts, créatures et enchantements",
      cost: { mana: "{1}", tap: true },
      resolve: ({ db, state }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && ((x) => isArtifact(x) || isCreature(x) || isEnchantment(x))(cardData(db, c))) destroy(state, db, iid);
        }
        log(state, "Nevinyrral's Disk détruit les artefacts, créatures et enchantements.");
      },
    },
  ],
});

const schematic = (token: typeof SERVO, name: string): Parameters<typeof defineCard>[1] => ({
  complete: true,
  triggered: [
    { label: `Arrive : créer un ${name} 1/1`, event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, token) },
    { label: `Va au cimetière depuis le champ de bataille : créer un ${name} 1/1`, event: "dies", condition: self, fromGraveyard: true, resolve: ({ state, controller }) => void make(state, controller, token) },
  ],
});
defineCard("Nimblewright Schematic", schematic(CONSTRUCT, "Construct"));
defineCard("Servo Schematic", schematic(SERVO, "Servo"));

defineCard("Planar Bridge", {
  complete: true,
  activated: [
    {
      label: "{8}, {T} : chercher un permanent et le mettre sur le champ de bataille",
      cost: { mana: "{8}", tap: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, isPermanentCard, { to: "battlefield", prompt: "Planar Bridge : choisis une carte de permanent." }),
    },
  ],
});

defineCard("Portal to Phyrexia", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque adversaire sacrifie trois créatures",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) {
          const opts = battlefieldOf(state, o).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
          choose(state, o, "Portal to Phyrexia : choisis trois créatures à sacrifier.", opts, 3, 3, "sacrificeChosen");
        }
      },
    },
    {
      label: "Entretien : mettre une carte de créature d'un cimetière sur le champ de bataille sous ton contrôle",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature dans un cimetière", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        putOnBattlefield(db, state, iid, controller);
        log(state, `${state.cards[iid].name} arrive sous le contrôle de ${playerName(state, controller)} (Portal to Phyrexia).`);
      },
    },
  ],
});

defineCard("Voltaic Key", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : dégager un artefact",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "artifact", label: "Cible : un artefact" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
      },
    },
  ],
});

defineCard("Wayfarer's Bauble", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : chercher un terrain de base et le mettre en jeu engagé",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, prompt: "Wayfarer's Bauble : choisis un terrain de base." }),
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Den of the Bugbear", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => battlefieldOf(state, ctrl).filter((i) => isLand(cardData(db, i))).length - 1 < 2 },
  activated: [becomeCreature("{3}{R} : devient une créature Gobelin 3/2 rouge jusqu'à la fin du tour", "{3}{R}", { power: 3, toughness: 2, type: "Goblin", keywords: [], colors: ["R"] })],
  triggered: [
    {
      label: "Attaque : créer un Gobelin 1/1 engagé et attaquant",
      event: "attacks",
      condition: (db, state, me, e) => e.iid === me.iid && !!me.animated,
      resolve: ({ state, controller, source }) => {
        const [tok] = make(state, controller, GOBLIN);
        if (!tok) return;
        state.cards[tok].tapped = true;
        const attack = state.combat?.attacks.find((a) => a.attacker === source?.iid);
        if (attack && state.combat) state.combat.attacks.push({ attacker: tok, defender: attack.defender, planeswalker: attack.planeswalker });
      },
    },
  ],
});

defineCard("Geier Reach Sanitarium", {
  complete: true,
  activated: [
    {
      label: "{2}, {T} : chaque joueur pioche une carte, puis se défausse d'une carte",
      cost: { mana: "{2}", tap: true },
      resolve: ({ state, controller }) => {
        const order = [controller, ...opponents(state, controller)];
        for (const p of order) drawCards(state, p, 1);
        for (const p of order) choose(state, p, "Geier Reach Sanitarium : défausse une carte.", [...state.players[p].hand], 1, 1, "discardCards");
      },
    },
  ],
});

defineCard("Mirrex", {
  complete: true, // mana : dans le moteur
  activated: [{ label: "{3}, {T} : créer un Mite phyrexian 1/1 (toxique 1, ne peut pas bloquer)", cost: { mana: "{3}", tap: true }, resolve: ({ state, controller }) => void make(state, controller, MITE) }],
});

defineCard("Phyrexia's Core", {
  complete: true,
  activated: [{ label: "{1}, {T}, sacrifier un artefact : gagner 1 PV", cost: { mana: "{1}", tap: true, sacrifice: { n: 1, label: "un artefact", filter: artifactInst } }, resolve: ({ state, controller }) => gainLife(state, controller, 1) }],
});
