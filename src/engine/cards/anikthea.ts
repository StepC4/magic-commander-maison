// Cartes du deck « Anikthea, Hand of Erebos » (bracket 3, Archidekt) : enchantements, Sagas, cimetière.
// Règles ajoutées au moteur : Out of the Tombs (ops.ts : drawCards, pioche dans une bibliothèque vide), Living Plane et Starfield of Nyx
// (game/stateBased.ts : syncWorldAnimators, CardInstance.worldAnimated), Omnipresence (game/costs.ts : altModes, mode « omnipresence »),
// coût « renvoyer ce permanent dans la main » (AbilityCost.returnSelf : Shigeki, Jukai Visionary).
import type { Card, CardDb } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, isLegendary, isPlaneswalker, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, castWithoutPaying, newInstance } from "../game.ts";
import { addCounters, createToken, destroy, drawCards, log, mill, moveCard, opponents, playerName, random, sacrifice, tokenDef } from "../ops.ts";
import { isActive } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, creaturesOf, make, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens } from "./lib/actions.ts";
import { phaseOut } from "./lib/common.ts";
import { classLevel, levelUp } from "./lib/keywords.ts";
import { surveil } from "./lib/library.ts";
import { flicker, reanimate } from "./lib/zones.ts";
import { myriadNext } from "./isshin.ts";
import { emitReflexive, reflexiveTrigger, viaChoice } from "./lib/abilityTargets.ts";

// ───────────────────────── Aides ─────────────────────────

const typeOf = (db: CardDb, state: GameState, iid: string) => cardData(db, state.cards[iid]);
const chapter =
  (...n: number[]) =>
  (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) =>
    e.iid === me.iid && n.includes(me.counters.lore ?? 0);
const upkeepOf = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;
const endStepOf = upkeepOf;
const isSaga = (card: Card) => card.typeLine.includes("Saga");
const isAura = (card: Card) => card.typeLine.includes("Aura");

/** Constellation : ce permanent ou un autre enchantement de son contrôleur arrive. */
const constellation = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string }) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.zone === "battlefield" && c.controller === me.controller && isEnchantment(cardData(db, { ...c, animated: undefined }));
};

const tokenYouControl = (label: string, notSaga = false): TargetSpec => ({
  kind: "permanentYouControl",
  label,
  where: (state, db, iid) => !!state.cards[iid]?.isToken && !(notSaga && isSaga(cardData(db, state.cards[iid]))),
});

/** Jeton copie d'un permanent (jeton ou carte), éventuellement légendaire. */
function copyOf(db: CardDb, state: GameState, controller: number, inst: CardInstance, legendary = false): string[] {
  const card = structuredClone(cardData(db, { ...inst, animated: undefined }));
  const def: Card = { ...card, typeLine: legendary && !card.typeLine.includes("Legendary") ? `Legendary ${card.typeLine}` : card.typeLine, layout: card.layout === "token" ? "token" : "copy" };
  const ids = createToken(state, controller, def, 1);
  for (const iid of ids) applyEtbRules(db, state, iid, 0);
  log(state, `${playerName(state, controller)} crée un jeton copie de ${inst.name}.`);
  return ids;
}

/** « Exilez cette carte. Créez un jeton copie de cette carte, sauf que c'est un Zombie noir 3/3 en plus de ses autres types » (Anikthea). */
function zombieCopy(db: CardDb, state: GameState, controller: number, iid: string) {
  const card = structuredClone(cardData(db, state.cards[iid]));
  moveCard(state, iid, "exile");
  const [left, right] = card.typeLine.split(" — ");
  const types = left.includes("Creature") ? left : left.replace("Enchantment", "Enchantment Creature");
  const subtypes = right ? (right.split(" ").includes("Zombie") ? right : `${right} Zombie`) : "Zombie";
  const def: Card = { ...card, typeLine: `${types} — ${subtypes}`, power: "3", toughness: "3", colors: ["B"], layout: "copy", faces: undefined };
  const ids = createToken(state, controller, def, 1);
  for (const t of ids) applyEtbRules(db, state, t, 0);
  log(state, `${playerName(state, controller)} exile ${card.name} et crée un jeton copie (Zombie noir 3/3 en plus).`);
}

/** Carte(s) de cimetière qui sont des enchantements (Aura exclues quand `noAura`). */
const enchantmentsInYard = (db: CardDb, state: GameState, player: number, noAura: boolean) =>
  state.players[player].graveyard.filter((i) => isEnchantment(typeOf(db, state, i)) && !(noAura && isAura(typeOf(db, state, i))));

// ───────────────────────── Anikthea, Hand of Erebos ─────────────────────────

const aniktheaResolve = viaChoice("anikZombie");
const aniktheaTargets: TriggeredAbility["anyTargets"] = {
  spec: { kind: "yourGraveyardCard", label: "Cible : un enchantement non-Aura de ton cimetière", where: (s, d, iid) => isEnchantment(cardData(d, s.cards[iid])) && !isAura(cardData(d, s.cards[iid])) },
  prompt: "Anikthea : quel enchantement non-Aura de ton cimetière exiler, pour en créer une copie Zombie 3/3 ? (facultatif)",
  max: 1,
};
defineChoice("anikZombie", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") zombieCopy(_db, state, player, iid);
});
defineCard("Anikthea, Hand of Erebos", {
  complete: true, // menace aux autres créatures-enchantements : compilateur
  triggered: [
    { label: "Arrive : exile un enchantement non-Aura de ton cimetière, jeton copie Zombie 3/3", event: "etb", condition: self, anyTargets: aniktheaTargets, resolve: aniktheaResolve },
    { label: "Attaque : exile un enchantement non-Aura de ton cimetière, jeton copie Zombie 3/3", event: "attacks", condition: self, anyTargets: aniktheaTargets, resolve: aniktheaResolve },
  ],
});

// ───────────────────────── Rituels et éphémères ─────────────────────────

spell("Extinguish All Hope", {
  targets: [],
  summary: "Détruit toutes les créatures qui ne sont pas des enchantements.",
  resolve: ({ db, state }) => {
    for (const i of [...state.battlefield]) {
      const c = state.cards[i];
      if (c && isCreature(cardData(db, c)) && !isEnchantment(cardData(db, c))) destroy(state, db, i);
    }
  },
});

spell("Mulch", {
  targets: [],
  summary: "Révèle les quatre cartes du dessus : les terrains en main, le reste au cimetière.",
  resolve: ({ db, state, controller }) => {
    const top = state.players[controller].library.slice(0, 4);
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    for (const i of top) moveCard(state, i, isLand(typeOf(db, state, i)) ? "hand" : "graveyard");
  },
});

function salvage(state: GameState, player: number, top: string[], chosen: string | undefined) {
  if (chosen && state.cards[chosen]?.zone === "library") moveCard(state, chosen, "hand");
  for (const i of top) if (state.cards[i]?.zone === "library") moveCard(state, i, "graveyard");
}
spell("Grisly Salvage", {
  targets: [],
  summary: "Révèle les cinq cartes du dessus : une créature ou un terrain en main (facultatif), le reste au cimetière.",
  resolve: ({ db, state, controller }) => {
    const top = state.players[controller].library.slice(0, 5);
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    const options = top.filter((i) => isCreature(typeOf(db, state, i)) || isLand(typeOf(db, state, i)));
    if (options.length) choose(state, controller, "Grisly Salvage : quelle carte de créature ou de terrain mettre en main ? (facultatif)", options, 0, 1, "anikSalvage", { top });
    else salvage(state, controller, top, undefined);
  },
});
defineChoice("anikSalvage", (_db, state, player, answer, data) => salvage(state, player, data.top as string[], answer.iids?.[0]));

spell("Unmarked Grave", {
  targets: [],
  summary: "Cherche une carte non légendaire et la met au cimetière.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => !isLegendary(c), { to: "graveyard", prompt: "Unmarked Grave : choisis une carte non légendaire (elle va au cimetière)." }),
});

/** Peupler N fois : un jeton de créature copié à chaque fois. */
function populate(db: CardDb, state: GameState, player: number, n: number) {
  if (n <= 0) return;
  const options = creaturesOf(db, state, player).filter((c) => c.isToken).map((c) => c.iid);
  if (options.length) choose(state, player, `Peupler (encore ${n} fois) : quel jeton de créature copier ?`, options, 1, 1, "anikPopulate", { n });
}
defineChoice("anikPopulate", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) copyTokens(db, state, player, c, 1);
  populate(db, state, player, (data.n as number) - 1);
});
spell("Full Flowering", {
  targets: [],
  summary: "Peupler X fois.",
  resolve: ({ db, state, controller, x }) => populate(db, state, controller, x),
});

spell("Replenish", {
  targets: [],
  summary: "Ramène tous les enchantements de ton cimetière sur le champ de bataille.",
  resolve: ({ db, state, controller }) => {
    for (const i of enchantmentsInYard(db, state, controller, false)) reanimate(db, state, i, controller);
  },
});

// ───────────────────────── Cartes préparées (Grave Researcher, Eiganjo Dynastorian) ─────────────────────────

const colorsOfCost = (cost: string) => (["W", "U", "B", "R", "G"] as const).filter((c) => cost.includes(`{${c}}`));
const cmcOfCost = (cost: string) => [...cost.matchAll(/\{([^}]+)\}/g)].reduce((n, m) => n + (/^\d+$/.test(m[1]) ? parseInt(m[1], 10) : 1), 0);

/** « Une créature préparée : vous pouvez lancer une copie de son sort » (rituel : à la vitesse d'un rituel ; elle cesse d'être préparée). */
export function preparedCast(spellName: string): ActivatedAbility {
  return {
    label: `Préparé — lancer une copie de ${spellName}`,
    cost: { mana: "" },
    costFor: (db, _s, inst) => ({ mana: cardData(db, inst).faces?.[1]?.manaCost ?? "" }),
    sorcery: true,
    immediate: true,
    restriction: (_db, _s, me) => (me.prepared ? null : "Cette créature n'est pas préparée."),
    resolve: ({ db, state, controller, source }) => {
      const me = alive(state, source?.iid);
      if (!me?.prepared) return;
      delete me.prepared;
      const card = cardData(db, me);
      const face = card.faces![1];
      const copy: Card = { ...card, name: face.name, manaCost: face.manaCost, cmc: cmcOfCost(face.manaCost), typeLine: face.typeLine, oracleText: face.oracleText, colors: [...colorsOfCost(face.manaCost)], colorIdentity: [...colorsOfCost(face.manaCost)], keywords: [], faces: undefined, power: undefined, toughness: undefined, layout: "copy" };
      const iid = `t${state.nextId++}`;
      state.cards[iid] = { ...newInstance(iid, copy.name, controller, "exile", false), isToken: true, token: copy };
      state.players[controller].exile.push(iid);
      if (!castWithoutPaying(db, state, controller, iid)) {
        state.players[controller].exile = state.players[controller].exile.filter((i) => i !== iid);
        delete state.cards[iid];
      }
    },
  };
}

const creatureCardsInYard = (db: CardDb, state: GameState, player: number) => state.players[player].graveyard.filter((i) => isCreature(typeOf(db, state, i))).length;
function prepareIfThree(db: CardDb, state: GameState, player: number, iid: string | undefined) {
  const me = alive(state, iid);
  if (me && creatureCardsInYard(db, state, player) >= 3) {
    me.prepared = true;
    log(state, `${me.name} devient préparée.`);
  }
}
defineChoice("anikResearcher", (db, state, player, answer, data) => {
  choiceHandler("surveilYard")?.(db, state, player, answer, data);
  prepareIfThree(db, state, player, data.src as string);
});
defineCard("Grave Researcher // Reanimate", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : surveillance 1, puis si tu as trois cartes de créature ou plus au cimetière, elle devient préparée",
      event: "upkeep",
      condition: upkeepOf,
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 1);
        if (top.length) choose(state, controller, "Grave Researcher — surveillance 1 : mettre cette carte au cimetière ?", top, 0, 1, "anikResearcher", { top, src: source?.iid });
        else prepareIfThree(db, state, controller, source?.iid);
      },
    },
  ],
  activated: [preparedCast("Reanimate")],
});

defineCard("Eiganjo Dynastorian // Replenish", {
  complete: true, // vigilance : texte de la carte
  triggered: [
    {
      label: "Tu attaques avec au moins deux créatures : elle devient préparée",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && (e.iids?.length ?? 0) >= 2,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) me.prepared = true;
      },
    },
  ],
  activated: [preparedCast("Replenish")],
});

// ───────────────────────── Sagas ─────────────────────────

defineCard("City of Death", {
  complete: true,
  etb: { saga: 6 },
  triggered: [
    { label: "I — crée un Trésor", event: "lore", condition: chapter(1), resolve: ({ state, controller }) => createTreasures(state, controller, 1) },
    {
      label: "II à VI — crée un jeton copie d'un jeton (pas une Saga) que tu contrôles",
      event: "lore",
      condition: chapter(2, 3, 4, 5, 6),
      targets: [tokenYouControl("Cible : un jeton que tu contrôles (pas une Saga)", true)],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) copyOf(db, state, controller, t);
      },
    },
  ],
});

const MOUSE = tokenDef("Mouse", "Token Creature — Mouse", 1, 1, ["W"]);
defineCard("Three Blind Mice", {
  complete: true,
  etb: { saga: 4 },
  triggered: [
    { label: "I — crée un jeton Souris blanc 1/1", event: "lore", condition: chapter(1), resolve: ({ state, controller }) => void make(state, controller, MOUSE) },
    {
      label: "II, III — crée un jeton copie d'un jeton que tu contrôles",
      event: "lore",
      condition: chapter(2, 3),
      targets: [tokenYouControl("Cible : un jeton que tu contrôles")],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) copyOf(db, state, controller, t);
      },
    },
    {
      label: "IV — tes créatures gagnent +1/+1 et la vigilance jusqu'à la fin du tour",
      event: "lore",
      condition: chapter(4),
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          pump(state, c.iid, 1, 1);
          grantUntilEndOfTurn(state, c.iid, "Vigilance");
        }
      },
    },
  ],
});

defineCard("The Eldest Reborn", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "I — chaque adversaire sacrifie une créature ou un planeswalker de son choix",
      event: "lore",
      condition: chapter(1),
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) {
          const options = battlefieldOf(state, o).filter((c) => isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c))).map((c) => c.iid);
          choose(state, o, "The Eldest Reborn : sacrifie une créature ou un planeswalker.", options, 1, 1, "anikSacrifice");
        }
      },
    },
    {
      label: "II — chaque adversaire défausse une carte",
      event: "lore",
      condition: chapter(2),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) choose(state, o, "The Eldest Reborn : défausse une carte.", [...state.players[o].hand], 1, 1, "kykDiscard");
      },
    },
    {
      label: "III — une carte de créature ou de planeswalker d'un cimetière arrive sous ton contrôle",
      event: "lore",
      condition: chapter(3),
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature ou de planeswalker dans un cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) || isPlaneswalker(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
  ],
});
defineChoice("anikSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

defineCard("Binding the Old Gods", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "I — détruit un permanent non-terrain d'un adversaire",
      event: "lore",
      condition: chapter(1),
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain d'un adversaire" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) destroy(state, db, t.iid);
      },
    },
    {
      label: "II — cherche une carte de Forêt, qui arrive engagée",
      event: "lore",
      condition: chapter(2),
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Forest"), { to: "battlefield", tapped: true, prompt: "Binding the Old Gods : choisis une carte de Forêt (elle arrive engagée)." }),
    },
    {
      label: "III — tes créatures gagnent le contact mortel jusqu'à la fin du tour",
      event: "lore",
      condition: chapter(3),
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Deathtouch");
      },
    },
  ],
});

defineCard("Summon: Titan", {
  complete: true, // portée, piétinement : texte de la carte
  etb: { saga: 3 },
  triggered: [
    { label: "I — meule cinq cartes", event: "lore", condition: chapter(1), resolve: ({ state, controller }) => void mill(state, controller, 5) },
    {
      label: "II — ramène tous les terrains de ton cimetière sur le champ de bataille, engagés",
      event: "lore",
      condition: chapter(2),
      resolve: ({ db, state, controller }) => {
        for (const i of [...state.players[controller].graveyard]) if (isLand(typeOf(db, state, i))) reanimate(db, state, i, controller, { tapped: true });
      },
    },
    {
      label: "III — une autre créature que tu contrôles gagne le piétinement et +X/+X (X = tes terrains) jusqu'à la fin du tour",
      event: "lore",
      condition: chapter(3),
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_state, _db, iid, src) => iid !== src }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        const x = battlefieldOf(state, controller).filter((c) => isLand(cardData(db, c))).length;
        pump(state, t.iid, x, x);
        grantUntilEndOfTurn(state, t.iid, "Trample");
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Agent of Erebos", {
  complete: true,
  triggered: [
    {
      label: "Constellation : exile le cimetière d'un joueur",
      event: "etb",
      condition: constellation,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const yard = [...state.players[t.player].graveyard];
        for (const i of yard) moveCard(state, i, "exile");
        log(state, `${playerName(state, t.player)} : ${yard.length} carte(s) du cimetière exilée(s).`);
      },
    },
  ],
});

defineCard("Legion Loyalty", {
  complete: true,
  statics: [
    {
      label: "Tes créatures ont la myriade",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      triggered: [
        {
          label: "Myriade",
          event: "attacks",
          condition: (_db, _s, me, e) => e.iid === me.iid,
          resolve: ({ db, state, controller, source, event }) => {
            void db;
            if (source) myriadNext(db, state, controller, source.iid, opponents(state, controller).filter((d) => d !== event.defender));
          },
        },
      ],
    },
  ],
});

defineCard("Starfield of Nyx", {
  complete: true, // la seconde capacité : game/stateBased.ts (syncWorldAnimators)
  triggered: [
    {
      label: "Ton entretien : tu peux ramener un enchantement de ton cimetière sur le champ de bataille",
      event: "upkeep",
      condition: upkeepOf,
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : un enchantement de ton cimetière", where: (s, d, iid) => isEnchantment(cardData(d, s.cards[iid])) && !isAura(cardData(d, s.cards[iid])) }, prompt: "Starfield of Nyx : quel enchantement de ton cimetière revient sur le champ de bataille ? (facultatif)", max: 1 },
      resolve: viaChoice("anikStarfield"),
    },
  ],
});
defineChoice("anikStarfield", (db, state, player, answer) => void reanimate(db, state, answer.iids?.[0], player));

defineCard("Cemetery Tampering", {
  complete: true,
  triggered: [
    {
      label: "Repaire 5 : regarde les cinq cartes du dessus, en exile une face cachée",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const top = state.players[controller].library.slice(0, 5);
        if (top.length) choose(state, controller, "Cemetery Tampering (repaire 5) : quelle carte exiler face cachée ? (les autres vont au-dessous dans un ordre aléatoire)", top, 1, 1, "hideaway", { top, src: source?.iid });
      },
    },
    {
      label: "Ton entretien : tu peux meuler trois cartes ; avec vingt cartes ou plus au cimetière, tu peux jouer la carte exilée sans payer son coût",
      event: "upkeep",
      condition: upkeepOf,
      resolve: ({ state, controller, source }) => askYesNo(state, controller, "Cemetery Tampering : meuler trois cartes ?", "anikTamper", { src: source?.iid }),
    },
  ],
});
defineChoice("anikTamper", (_db, state, player, answer, data) => {
  if (answer.yes) mill(state, player, 3);
  const me = state.cards[data.src as string];
  const hidden = (me?.linked ?? []).find((i) => state.cards[i]?.zone === "exile");
  if (hidden && state.players[player].graveyard.length >= 20) askYesNo(state, player, `Cemetery Tampering : jouer ${state.cards[hidden].name} sans payer son coût ?`, "hideawayPlay", { iid: hidden });
});

defineCard("Out of the Tombs", {
  complete: true, // pioche dans une bibliothèque vide : ops.ts (drawCards)
  triggered: [
    {
      label: "Ton entretien : deux marqueurs éon, puis meule autant de cartes que de marqueurs éon",
      event: "upkeep",
      condition: upkeepOf,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "eon", 2);
        mill(state, controller, me.counters.eon ?? 0);
      },
    },
  ],
});
defineChoice("outOfTombs", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) reanimate(db, state, iid, player);
});

defineCard("Deadbridge Chant", {
  complete: true,
  triggered: [
    { label: "Arrive : meule dix cartes", event: "etb", condition: self, resolve: ({ state, controller }) => void mill(state, controller, 10) },
    {
      label: "Ton entretien : une carte de ton cimetière au hasard : créature sur le champ de bataille, sinon en main",
      event: "upkeep",
      condition: upkeepOf,
      resolve: ({ db, state, controller }) => {
        const yard = state.players[controller].graveyard;
        if (!yard.length) return;
        const iid = yard[Math.floor(random(state) * yard.length)];
        log(state, `Deadbridge Chant choisit ${state.cards[iid].name} au hasard.`);
        if (isCreature(typeOf(db, state, iid))) reanimate(db, state, iid, controller);
        else moveCard(state, iid, "hand");
      },
    },
  ],
});

defineCard("Oppression", {
  complete: true,
  triggered: [
    {
      label: "Un joueur lance un sort : il défausse une carte",
      event: "cast",
      condition: (_db, _s, _me, e) => e.player !== undefined,
      resolve: ({ state, event }) => {
        const p = event.player!;
        choose(state, p, "Oppression : défausse une carte.", [...state.players[p].hand], 1, 1, "kykDiscard");
      },
    },
  ],
});

defineCard("Living Plane", { complete: true }); // tous les terrains sont des créatures 1/1 : game/stateBased.ts (syncWorldAnimators)

defineCard("Oubliette", {
  complete: true, // retour en phase quand elle quitte le champ de bataille : game/stateBased.ts
  triggered: [
    {
      label: "Arrive : une créature passe hors phase jusqu'à ce que cet enchantement quitte le champ de bataille (elle revient engagée)",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, source, targets }) => {
        const me = alive(state, source?.iid);
        const t = alive(state, targetCard(targets[0]));
        if (!me || !t) return;
        const attached = state.battlefield.filter((i) => state.cards[i]?.attachedTo === t.iid);
        const all = [t.iid, ...attached];
        t.tapped = true;
        phaseOut(state, controller, all);
        for (const i of all) state.cards[i].phasedBy = me.iid;
      },
    },
  ],
});

defineCard("Teleportation Circle", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de fin : exile un artefact ou une créature que tu contrôles, puis renvoie-le sur le champ de bataille",
      event: "endStep",
      condition: endStepOf,
      anyTargets: { spec: { kind: "artifactOrCreatureYouControl", label: "Cible : un de tes artefacts ou une de tes créatures" }, prompt: "Teleportation Circle : quel artefact ou quelle créature exiler puis renvoyer ? (facultatif)", max: 1 },
      resolve: viaChoice("anikCircle"),
    },
  ],
});
defineChoice("anikCircle", (db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && alive(state, iid)) flicker(db, state, [iid]);
});

defineCard("Omnipresence", { complete: true }); // lancer gratuitement : game/costs.ts (mode « omnipresence »)

// ── Caretaker's Talent (Classe) ──

const talentTwo: ActivatedAbility = {
  ...levelUp(2, "{W}"),
  resolve: (ctx) => {
    levelUp(2, "{W}").resolve(ctx);
    if (ctx.source?.zone !== "battlefield") return;
    emitReflexive(ctx.state, ctx.source.iid, "anikTalent2"); // « quand cette Classe passe au niveau 2 » : la cible se choisit alors
  },
};
defineChoice("anikTalent", (db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) copyOf(db, state, player, t);
});
defineCard("Caretaker's Talent", {
  complete: true,
  activated: [talentTwo, levelUp(3, "{3}{W}")],
  triggered: [
    reflexiveTrigger("anikTalent2", "Niveau 2 : crée un jeton copie d'un jeton que tu contrôles", {
      targets: [{ kind: "permanentYouControl", label: "Cible : un jeton que tu contrôles", where: (s, _d, iid) => !!s.cards[iid].isToken }],
      resolve: viaChoice("anikTalent"),
    }),
    {
      label: "Un ou plusieurs jetons que tu contrôles arrivent : pioche une carte (une fois par tour)",
      event: "tokensCreated",
      condition: (_db, state, me, e) => e.player === me.controller && !me.activations[`talent:${state.turn}`],
      resolve: ({ state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        if (!me || me.activations[`talent:${state.turn}`]) return;
        me.activations[`talent:${state.turn}`] = 1;
        drawCards(state, controller, 1);
      },
    },
  ],
  statics: [
    {
      label: "Niveau 3 : tes jetons de créature reçoivent +2/+2",
      appliesTo: (db, _s, me, o) => classLevel(me) >= 3 && o.zone === "battlefield" && o.controller === me.controller && o.isToken && isCreature(cardData(db, o)),
      power: 2,
      toughness: 2,
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Gravebreaker Lamia", {
  complete: true, // lien vital : texte de la carte
  triggered: [
    {
      label: "Arrive : cherche une carte et mets-la au cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "graveyard", prompt: "Gravebreaker Lamia : choisis une carte (elle va au cimetière)." }),
    },
  ],
  costReductions: [{ label: "Tes sorts lancés depuis ton cimetière coûtent {1} de moins", amount: (_db, _s, me, spell) => (spell.owner === me.controller && (spell.zone === "graveyard" || (spell.zone === "stack" && spell.castFrom === "graveyard")) ? 1 : 0) }],
});

defineCard("Nyx Weaver", {
  complete: true, // portée : texte de la carte
  triggered: [{ label: "Ton entretien : meule deux cartes", event: "upkeep", condition: upkeepOf, resolve: ({ state, controller }) => void mill(state, controller, 2) }],
  activated: [
    {
      label: "{1}{B}{G}, exile cette créature : une carte de ton cimetière revient en main",
      cost: { mana: "{1}{B}{G}", exileSelf: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de ton cimetière" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});

defineCard("Aftermath Analyst", {
  complete: true,
  triggered: [{ label: "Arrive : meule trois cartes", event: "etb", condition: self, resolve: ({ state, controller }) => void mill(state, controller, 3) }],
  activated: [
    {
      label: "{3}{G}, sacrifie cette créature : ramène tous les terrains de ton cimetière sur le champ de bataille, engagés",
      cost: { mana: "{3}{G}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const i of [...state.players[controller].graveyard]) if (isLand(typeOf(db, state, i))) reanimate(db, state, i, controller, { tapped: true });
      },
    },
  ],
});

const copyableAbilities = (db: CardDb, state: GameState, player: number) =>
  state.stack.filter((s) => s.ability && s.controller === player && !!s.source && !!state.cards[s.source] && isEnchantment(cardData(db, { ...state.cards[s.source], animated: undefined })));
defineCard("Weaver of Harmony", {
  complete: true, // +1/+1 aux autres créatures-enchantements : compilateur
  activated: [
    {
      label: "{G}, {T} : copie une capacité activée ou déclenchée que tu contrôles venant d'un enchantement",
      cost: { mana: "{G}", tap: true },
      copiesAbility: true,
      restriction: (db, state, inst) => (copyableAbilities(db, state, inst.controller).length ? null : "Aucune capacité d'une source enchantement à toi n'est sur la pile."),
      resolve: ({ db, state, controller }) => {
        const items = copyableAbilities(db, state, controller);
        if (items.length) ask(state, { kind: "chooseMode", player: controller, prompt: "Weaver of Harmony : quelle capacité copier ?", modes: items.map((s) => s.label), key: "elCopyAbility", data: { ids: items.map((s) => s.id) } });
      },
    },
  ],
});

defineCard("Shigeki, Jukai Visionary", {
  complete: true,
  activated: [
    {
      label: "{1}{G}, {T}, renvoie Shigeki en main : révèle les quatre cartes du dessus, un terrain peut arriver engagé, le reste au cimetière",
      cost: { mana: "{1}{G}", tap: true, returnSelf: true },
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        const lands = top.filter((i) => isLand(typeOf(db, state, i)));
        if (lands.length) choose(state, controller, "Shigeki : quel terrain mettre sur le champ de bataille engagé ? (facultatif)", lands, 0, 1, "anikShigeki", { top });
        else for (const i of top) moveCard(state, i, "graveyard");
      },
    },
    {
      label: "Canalisation — {X}{X}{G}{G}, défausse cette carte : X cartes non légendaires de ton cimetière reviennent en main",
      zone: "hand",
      cost: { mana: "{X}{X}{G}{G}", discardSelf: true },
      costFor: () => ({ mana: "{X}{X}{G}{G}", discardSelf: true }),
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une carte non légendaire de ton cimetière", where: (s, d, iid) => !isLegendary(typeOf(d, s, iid)) },
        prompt: "Shigeki (canalisation) : choisis X carte(s) non légendaire(s) à remettre en main.",
        min: (_s, _c, _src, x) => x ?? 0,
        max: (_s, _c, _src, x) => x ?? 0,
      },
      resolve: viaChoice("anikChannel"),
    },
  ],
});
defineChoice("anikShigeki", (_db, state, player, answer, data) => {
  const chosen = answer.iids?.[0];
  for (const i of data.top as string[]) {
    if (state.cards[i]?.zone !== "library") continue;
    if (i === chosen) {
      moveCard(state, i, "battlefield");
      state.cards[i].controller = player;
      state.cards[i].tapped = true;
      applyEtbRules(_db, state, i, 0, true);
    } else moveCard(state, i, "graveyard");
  }
});
defineChoice("anikChannel", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
});

defineCard("Yuna, Hope of Spira", {
  complete: true,
  statics: [
    {
      label: "Pendant ton tour, Yuna et tes créatures-enchantements ont le piétinement, le lien vital et la protection {2}",
      appliesTo: (db, state, me, o) =>
        o.zone === "battlefield" && o.controller === me.controller && isActive(state, me.controller) && (o.iid === me.iid || (isCreature(cardData(db, o)) && isEnchantment(cardData(db, { ...o, animated: undefined })))),
      keywords: ["Trample", "Lifelink"],
      ward: 2,
    },
  ],
  triggered: [
    {
      label: "Ton étape de fin : un enchantement de ton cimetière revient avec un marqueur de finalité",
      event: "endStep",
      condition: endStepOf,
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte d'enchantement de ton cimetière", where: (s, d, iid) => isEnchantment(cardData(d, s.cards[iid])) }, prompt: "Yuna : quel enchantement de ton cimetière revient (avec un marqueur de finalité) ? (facultatif)", max: 1 },
      resolve: viaChoice("anikYuna"),
    },
  ],
});
defineChoice("anikYuna", (db, state, player, answer) => {
  const c = reanimate(db, state, answer.iids?.[0], player);
  if (c) addCounters(state, c.iid, "finality", 1);
});

defineCard("Calix, Guided by Fate", {
  complete: true,
  triggered: [
    {
      label: "Constellation : un marqueur +1/+1 sur une créature",
      event: "etb",
      condition: constellation,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
    {
      label: "Calix ou une créature enchantée que tu contrôles blesse un joueur : tu peux créer un jeton copie d'un enchantement non légendaire (une fois par tour)",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || c.controller !== me.controller || !isCreature(cardData(db, c))) return false;
        return c.iid === me.iid || state.battlefield.some((i) => state.cards[i]?.attachedTo === c.iid && isEnchantment(cardData(db, state.cards[i])));
      },
      resolve: ({ db, state, controller, source }) => {
        if (!source || source.activations[`calix:${state.turn}`]) return;
        const options = battlefieldOf(state, controller).filter((c) => isEnchantment(cardData(db, { ...c, animated: undefined })) && !isLegendary(cardData(db, { ...c, animated: undefined }))).map((c) => c.iid);
        choose(state, controller, "Calix : quel enchantement non légendaire copier ? (facultatif)", options, 0, 1, "anikCalix", { src: source.iid });
      },
    },
  ],
});
defineChoice("anikCalix", (db, state, player, answer, data) => {
  const src = state.cards[data.src as string];
  const t = alive(state, answer.iids?.[0]);
  if (!src || !t || src.activations[`calix:${state.turn}`]) return;
  src.activations[`calix:${state.turn}`] = 1;
  copyOf(db, state, player, t);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Surveillance Room", { complete: true }); // surveillance 1 et mana : compilateur

defineCard("Adagia, Windswept Bastion", {
  complete: true, // arrive engagé, {T} : {W} : compilateur
  activated: [
    {
      label: "Station : engage une autre créature ; autant de marqueurs de charge que sa force",
      sorcery: true,
      cost: { tapCreatures: { n: 1, label: "une autre créature dégagée", filter: (db, _s, i, src) => isCreature(cardData(db, i)) && i.iid !== src?.iid } },
      resolve: ({ db, state, source, item }) => {
        const iid = ((item.data?.costChoices as string[] | undefined) ?? [])[0];
        if (!source || !iid || !state.cards[iid]) return;
        addCounters(state, source.iid, "charge", Math.max(0, power(db, state, state.cards[iid])));
      },
    },
    {
      label: "12+ — {3}{W}, {T} : jeton copie légendaire d'un artefact ou d'un enchantement que tu contrôles (rituel)",
      sorcery: true,
      cost: { mana: "{3}{W}", tap: true },
      targets: [{ kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement que tu contrôles", where: (state, _db, iid, src) => !src || state.cards[iid]?.controller === state.cards[src]?.controller }],
      restriction: (_db, _s, inst) => ((inst.counters.charge ?? 0) >= 12 ? null : "Il faut 12 marqueurs de charge ou plus."),
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) copyOf(db, state, controller, t, true);
      },
    },
  ],
});
