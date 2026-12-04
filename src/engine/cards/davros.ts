// Cartes de la liste « Davros, Dalek Creator » de Stéphane (ajout du 2026-12-03, nuit).
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : pertes de vie comptées par tour (lifeLostThisTurn), Bloodletter of Aclazotz (perte doublée),
//   Grievous Wound (ne peut pas gagner de PV), Teferi's Ageless Insight (pioches doublées), « ne peut pas être sacrifiée » ;
// - game.ts : Bolas's Citadel (lancer le dessus en payant des PV), Academy Loremaster (sorts plus chers),
//   Public Enemy et Xantcha (attaques imposées), métal vivant, contrôle jusqu'à la fin du tour, Cruel Entertainment,
//   auras « Enchant player », Foreboding Ruins (révéler), Tainted Isle/Peak, jetons Or ;
// - events.ts : l'Anneau (capacités du porteur), ward « défausser » / « sacrifier », auras qui voient mourir leur créature ;
// - characteristics.ts : Maha (endurance de base 1), porteur de l'Anneau (légendaire, blocage), face convertie (Blitzwing).
import type { Card, CardDb } from "../../shared/cards.ts";
import { lookupCard } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, defineKeywordAbility, scriptFor, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isRingBearer, isSorcery, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying, copySpell, counterItem, finishPermanentSpell, livingMetal, offerNewTargets, stackItemSpecs, targetChoiceLabel } from "../game.ts";
import {
  addCounters,
  canBeSacrificed,
  createToken,
  dealDamage,
  describeTarget,
  destroy,
  drawCards,
  gainLife,
  lifeLostThisTurn,
  log,
  loseLife,
  moveCard,
  opponents,
  payLife,
  playerName,
  random,
  sacrifice,
  shuffle,
  tokenDef,
} from "../ops.ts";
import { possibleTargets, isValidTarget } from "../targets.ts";
import type { CardInstance, GameState, Pending, StackItem, Target } from "../types.ts";
import { alive, creaturesOf, crew, filterMana, karoo, self, targetCard, targetOptions } from "./brago.ts";
import { unearth } from "./extra.ts";
import { choose, createTreasures, delay } from "./urdragon.ts";

// ───────────────────────── Aides ─────────────────────────

const DALEK = tokenDef("Dalek", "Token Artifact Creature — Dalek", 3, 3, ["B"], ["Menace"]);
const WRAITH = tokenDef("Wraith", "Token Creature — Wraith", 3, 3, ["B"], ["Menace"]);
const ORC_ARMY = tokenDef("Orc Army", "Token Creature — Orc Army", 0, 0, ["B"]);
const GOLD = tokenDef("Gold", "Token Artifact — Gold", null, null, [], [], "Sacrifice this artifact: Add one mana of any color.");
/** Face cachée de Missy : une créature artefact Cyberman 2/2 sans nom ni capacités. */
const CYBERMAN: Card = {
  id: "facedown-cyberman",
  name: "Cyberman",
  manaCost: "",
  cmc: 0,
  typeLine: "Artifact Creature — Cyberman",
  oracleText: "",
  colors: [],
  colorIdentity: [],
  power: "2",
  toughness: "2",
  keywords: [],
  layout: "normal",
  legal: { commander: true, duel: true },
};

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
const cardTypes = (c: Card) => CARD_TYPES.filter((t) => c.typeLine.split(" // ")[0].split(" — ")[0].includes(t));

const yourEndStep: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player === me.controller;
const yourUpkeep = yourEndStep;
const opponentCasts: TriggeredAbility["condition"] = (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller;

function ask1(state: GameState, p: Pending) {
  ask(state, p);
}

/** Choix « scélérat » : l'adversaire choisit l'une des deux options. */
function villainousChoice(state: GameState, opponent: number, prompt: string, a: string, b: string, key: string, data: Record<string, unknown>) {
  ask1(state, { kind: "chooseMode", player: opponent, prompt: `Choix scélérat — ${prompt}`, modes: [a, b], key, data });
}

/** Meule N : les N cartes du dessus de la bibliothèque vont au cimetière. */
function mill(state: GameState, player: number, n: number) {
  const top = state.players[player].library.slice(0, n);
  for (const iid of top) moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} meule ${top.length} carte(s).`);
}

/** Amasser des Orcs N : un marqueur +1/+1 sur une Armée (créée 0/0 si on n'en a pas). */
export function amassOrcs(db: CardDb, state: GameState, player: number, n: number) {
  let army = battlefieldOf(state, player).find((i) => isCreature(cardData(db, i)) && hasCreatureType(db, state, i, "Army"));
  if (!army) army = state.cards[createToken(state, player, ORC_ARMY, 1)[0]];
  else if (!hasCreatureType(db, state, army, "Orc")) army.grants.push("Orc");
  addCounters(state, army.iid, "+1/+1", n);
  log(state, `${playerName(state, player)} amasse des Orcs ${n}.`);
}

/** Pile : l'élément de la pile qui porte cet id. */
const stackItem = (state: GameState, id: string | undefined) => state.stack.find((s) => s.id === id);

/** Prendre le contrôle d'un permanent (jusqu'à la fin du tour si `eot`). */
function gainControl(state: GameState, inst: CardInstance, player: number, eot: boolean) {
  if (inst.controller === player) return;
  if (eot && inst.eotControl === undefined) inst.eotControl = inst.controller;
  inst.controller = player;
  inst.sick = true;
  delete inst.attachedTo;
  log(state, `${playerName(state, player)} prend le contrôle de ${inst.name}${eot ? " jusqu'à la fin du tour" : ""}.`);
}

/** Pile ou face : renvoie true si le joueur gagne. */
function flipCoin(state: GameState, player: number): boolean {
  const win = random(state) < 0.5;
  log(state, `${playerName(state, player)} lance une pièce : ${win ? "gagné" : "perdu"}.`);
  return win;
}

/** Prochain tour d'un joueur (numéro de tour), en comptant les joueurs encore en vie. */
function nextTurnOf(state: GameState, player: number): number {
  const n = state.players.length;
  let turn = state.turn;
  let seat = state.activePlayer;
  for (let k = 0; k < n * 2; k++) {
    seat = (seat + 1) % n;
    if (state.players[seat].lost) continue;
    turn++;
    if (seat === player) return turn;
  }
  return state.turn + n;
}

// ───────────────────────── L'Anneau ─────────────────────────

/** L'Anneau tente le joueur : son niveau monte (4 au plus) et il choisit un porteur parmi ses créatures. */
export function ringTempts(db: CardDb, state: GameState, player: number, then?: { key: string; data: Record<string, unknown> }) {
  const p = state.players[player];
  p.ringLevel = Math.min(4, (p.ringLevel ?? 0) + 1);
  log(state, `L'Anneau tente ${p.name} (niveau ${p.ringLevel}).`);
  state.events.push({ kind: "ringTempts", player });
  const creatures = creaturesOf(db, state, player).map((i) => i.iid);
  if (creatures.length) {
    choose(state, player, "L'Anneau te tente : choisis ton porteur de l'Anneau.", creatures, 1, 1, "ringBearer", { then });
    return;
  }
  if (then) choiceHandler(then.key)?.(db, state, player, {}, then.data);
}
defineChoice("ringBearer", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c && c.controller === player) {
    state.players[player].ringBearer = c.iid;
    log(state, `${c.name} est le porteur de l'Anneau de ${playerName(state, player)}.`);
  }
  const then = data.then as { key: string; data: Record<string, unknown> } | undefined;
  if (then) choiceHandler(then.key)?.(db, state, player, {}, then.data);
});

defineKeywordAbility("ringLoot", {
  label: "Porteur de l'Anneau : piocher puis défausser",
  event: "attacks",
  condition: () => false,
  resolve: ({ state, controller }) => {
    drawCards(state, controller, 1);
    choose(state, controller, "L'Anneau : défausse une carte.", [...state.players[controller].hand], 1, 1, "discardCards");
  },
});
defineKeywordAbility("ringBlocked", {
  label: "Porteur de l'Anneau bloqué : le bloqueur sera sacrifié à la fin du combat",
  event: "blocks",
  condition: () => false,
  resolve: ({ state, item }) => {
    const b = alive(state, item.data?.blocker as string);
    if (!b) return;
    b.grants.push("SacrificeAtEndOfCombat");
    log(state, `${b.name} sera sacrifié à la fin du combat.`);
  },
});
defineKeywordAbility("ringDrain", {
  label: "Porteur de l'Anneau : chaque adversaire perd 3 PV",
  event: "combatDamagePlayer",
  condition: () => false,
  resolve: ({ state, controller }) => {
    for (const o of opponents(state, controller)) loseLife(state, o, 3);
    log(state, "Chaque adversaire perd 3 PV (l'Anneau).");
  },
});

// ───────────────────────── Ward « défausser » / « sacrifier » ─────────────────────────

defineChoice("wardOther", (db, state, player, answer, data) => {
  const item = stackItem(state, data.item as string);
  if (!item) return;
  const discard = !!data.discard;
  const options = discard
    ? [...state.players[player].hand]
    : battlefieldOf(state, player)
        .filter((i) => canBeSacrificed(i) && isLegendary(cardData(db, i)) && (isArtifact(cardData(db, i)) || isCreature(cardData(db, i))))
        .map((i) => i.iid);
  if (answer.yes && options.length) {
    choose(state, player, discard ? "Ward : défausse une carte." : "Ward : sacrifie un artefact ou une créature légendaire.", options, 1, 1, "wardOtherPay", { item: item.id, discard });
    return;
  }
  counterItem(db, state, item);
});
defineChoice("wardOtherPay", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  const item = stackItem(state, data.item as string);
  if (!iid) {
    if (item) counterItem(db, state, item);
    return;
  }
  if (data.discard) {
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid]?.name} (ward).`);
  } else sacrifice(state, iid);
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Davros, Dalek Creator", {
  complete: true,
  triggered: [
    {
      label: "Fin du tour : un Dalek si un adversaire a perdu 3 PV ou plus, puis choix scélérat",
      event: "endStep",
      condition: yourEndStep,
      resolve: ({ state, controller }) => {
        const hurt = opponents(state, controller).filter((o) => lifeLostThisTurn(state, o) >= 3);
        if (hurt.length) {
          createToken(state, controller, DALEK, 1);
          log(state, `${playerName(state, controller)} crée un Dalek 3/3 avec la menace.`);
        }
        for (const o of hurt) villainousChoice(state, o, `Davros : ${playerName(state, controller)} pioche une carte, ou tu te défausses d'une carte ?`, `${playerName(state, controller)} pioche une carte`, "Tu te défausses d'une carte", "davrosChoice", { by: controller });
      },
    },
  ],
});
defineChoice("davrosChoice", (_db, state, player, answer, data) => {
  const by = data.by as number;
  if ((answer.mode ?? 0) === 0) {
    drawCards(state, by, 1);
    log(state, `${playerName(state, by)} pioche une carte (Davros).`);
  } else choose(state, player, "Davros : défausse une carte.", [...state.players[player].hand], 1, 1, "discardCards");
});

defineCard("Academy Loremaster", {
  complete: true,
  triggered: [
    {
      label: "Étape de pioche : le joueur peut piocher une carte de plus (ses sorts coûtent alors {2} de plus ce tour-ci)",
      event: "drawStep",
      condition: () => true,
      resolve: ({ state, event }) => {
        if (event.player === undefined) return;
        askYesNo(state, event.player, "Academy Loremaster : piocher une carte de plus ? Si oui, tes sorts coûtent {2} de plus ce tour-ci.", "loremaster", {});
      },
    },
  ],
});
defineChoice("loremaster", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 1);
  const p = state.players[player];
  const n = p.spellTax?.turn === state.turn ? p.spellTax.n : 0;
  p.spellTax = { turn: state.turn, n: n + 2 };
  log(state, `${p.name} pioche une carte de plus : ses sorts coûtent {2} de plus ce tour-ci.`);
});

defineCard("Agitator Ant", {
  complete: true,
  triggered: [
    {
      label: "Fin du tour : chaque joueur peut mettre deux marqueurs +1/+1 sur une de ses créatures, qui est provoquée",
      event: "endStep",
      condition: yourEndStep,
      resolve: ({ db, state, controller }) => {
        const order = [state.activePlayer, ...opponents(state, state.activePlayer)].filter((p, i, a) => a.indexOf(p) === i && !state.players[p].lost);
        for (const p of order) choose(state, p, "Agitator Ant : mettre deux marqueurs +1/+1 sur une de tes créatures (elle sera provoquée) ? (aucune = non)", creaturesOf(db, state, p).map((i) => i.iid), 0, 1, "agitatorAnt", { by: controller });
      },
    },
  ],
});
defineChoice("agitatorAnt", (_db, state, _player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  addCounters(state, c.iid, "+1/+1", 2);
  c.goadedBy = data.by as number;
  log(state, `${c.name} reçoit deux marqueurs +1/+1 et est provoqué.`);
});

defineCard("Bilbo, Retired Burglar", {
  complete: true,
  triggered: [
    { label: "Arrive : l'Anneau te tente", event: "etb", condition: self, resolve: ({ db, state, controller }) => ringTempts(db, state, controller) },
    { label: "Quitte le champ de bataille : l'Anneau te tente", event: "leaves", fromGraveyard: true, condition: self, resolve: ({ db, state, controller }) => ringTempts(db, state, controller) },
    { label: "Blessures de combat à un joueur : un Trésor", event: "combatDamagePlayer", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) },
  ],
});

// Blitzwing : carte à convertir (face avant créature, face arrière véhicule avec métal vivant).
function convert(db: CardDb, state: GameState, inst: CardInstance | null | undefined) {
  if (!inst || inst.zone !== "battlefield") return;
  inst.transformed = !inst.transformed;
  delete inst.animated;
  log(state, `${inst.name.split(" // ")[0]} est converti : ${cardData(db, inst).name}.`);
  livingMetal(db, state, inst);
}
defineCard("Blitzwing, Cruel Tormentor // Blitzwing, Adaptive Assailant", {
  complete: true,
  spell: {
    targets: [],
    summary: "Créature (ou véhicule converti pour {3}{B})",
    alt: [{ key: "converted", label: "Plus qu'il n'y paraît {3}{B} (arrive converti)", cost: "{3}{B}", targets: [] }],
    enterInstead: ({ db, state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      const converted = inst?.castMode === "converted";
      finishPermanentSpell(db, state, item, true);
      if (converted && inst && inst.zone === "battlefield") {
        inst.transformed = true;
        log(state, `${inst.name.split(" // ")[0]} arrive converti : ${cardData(db, inst).name}.`);
        livingMetal(db, state, inst);
      }
      return true;
    },
    resolve: () => undefined,
  },
  triggered: [
    {
      label: "Fin du tour : un adversaire perd autant de PV qu'il en a perdu ce tour-ci (sinon, convertir)",
      event: "endStep",
      condition: yourEndStep,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets, source }) => {
        const t = targets[0];
        const lost = t?.kind === "player" ? loseLife(state, t.player, lifeLostThisTurn(state, t.player)) : 0;
        if (t?.kind === "player") log(state, `${playerName(state, t.player)} perd ${lost} PV (Blitzwing).`);
        if (lost === 0) convert(db, state, alive(state, source?.iid));
      },
    },
  ],
});
defineCard("Blitzwing, Adaptive Assailant", {
  complete: true, // métal vivant : dans le moteur (livingMetal)
  triggered: [
    {
      label: "Début du combat : vol ou indestructible au hasard",
      event: "beginCombat",
      condition: yourEndStep,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const kw = random(state) < 0.5 ? "Flying" : "Indestructible";
        grantUntilEndOfTurn(state, me.iid, kw);
        log(state, `Blitzwing gagne ${kw === "Flying" ? "le vol" : "l'indestructible"} jusqu'à la fin du tour.`);
      },
    },
    { label: "Blessures de combat à un joueur : convertir", event: "combatDamagePlayer", condition: self, resolve: ({ db, state, source }) => convert(db, state, alive(state, source?.iid)) },
  ],
});

defineCard("Bloodletter of Aclazotz", { complete: true }); // perte de vie doublée : dans le moteur (ops.loseLife)

defineCard("Breeches, Eager Pillager", {
  complete: true,
  triggered: [
    {
      label: "Un Pirate attaque : choisir un mode pas encore choisi ce tour-ci",
      event: "attacks",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && hasCreatureType(db, state, c, "Pirate");
      },
      resolve: ({ state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        const all = ["Créer un Trésor", "Une créature ne peut pas bloquer ce tour-ci", "Exiler la carte du dessus de ta bibliothèque (jouable ce tour-ci)"];
        const left = all.map((_, i) => i).filter((i) => !me?.activations[`breeches${i}`]);
        if (!left.length) {
          log(state, "Breeches : tous les modes ont déjà été choisis ce tour-ci.");
          return;
        }
        ask1(state, { kind: "chooseMode", player: controller, prompt: "Breeches : choisis un mode", modes: left.map((i) => all[i]), key: "breeches", data: { left, iid: source?.iid } });
      },
    },
  ],
});
defineChoice("breeches", (db, state, player, answer, data) => {
  const mode = (data.left as number[])[answer.mode ?? 0];
  const me = state.cards[data.iid as string];
  if (me) me.activations[`breeches${mode}`] = 1;
  if (mode === 0) createTreasures(state, player, 1);
  if (mode === 1) choose(state, player, "Breeches : quelle créature ne peut pas bloquer ce tour-ci ?", targetOptions(db, state, { kind: "creature", label: "" }, player, data.iid as string), 1, 1, "cantBlock");
  if (mode === 2) {
    const top = state.players[player].library[0];
    if (!top) return;
    moveCard(state, top, "exile");
    state.cards[top].playable = { player, until: state.turn };
    log(state, `${playerName(state, player)} exile ${state.cards[top].name} : jouable ce tour-ci.`);
  }
});
defineChoice("cantBlock", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  grantUntilEndOfTurn(state, c.iid, "CantBlock");
  log(state, `${c.name} ne peut pas bloquer ce tour-ci.`);
});

defineCard("Cemetery Gatekeeper", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exiler une carte d'un cimetière",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => choose(state, controller, "Cemetery Gatekeeper : exile une carte d'un cimetière.", state.players.flatMap((p) => p.graveyard), 1, 1, "gatekeeperExile", { iid: source?.iid }),
    },
    {
      label: "Un joueur joue un terrain ou lance un sort du même type que la carte exilée : 2 blessures",
      event: "landPlayed",
      condition: (db, state, me, e) => gatekeeperMatch(db, state, me, e.iid),
      resolve: ({ db, state, source, event }) => {
        if (event.player !== undefined) dealDamage(state, db, source ?? null, { kind: "player", player: event.player }, 2);
      },
    },
    {
      label: "Un joueur lance un sort du même type que la carte exilée : 2 blessures",
      event: "cast",
      condition: (db, state, me, e) => gatekeeperMatch(db, state, me, e.iid),
      resolve: ({ db, state, source, event }) => {
        if (event.player !== undefined) dealDamage(state, db, source ?? null, { kind: "player", player: event.player }, 2);
      },
    },
  ],
});
function gatekeeperMatch(db: CardDb, state: GameState, me: CardInstance, iid: string | undefined): boolean {
  const exiled = me.linked?.[0] ? state.cards[me.linked[0]] : undefined;
  const c = iid ? state.cards[iid] : undefined;
  if (!exiled || exiled.zone !== "exile" || !c) return false;
  const types = cardTypes(cardData(db, exiled));
  return cardTypes(cardData(db, c)).some((t) => types.includes(t));
}
defineChoice("gatekeeperExile", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "exile");
  const me = alive(state, data.iid as string);
  if (me) me.linked = [iid];
  log(state, `${playerName(state, player)} exile ${state.cards[iid].name} (Cemetery Gatekeeper).`);
});

defineCard("Gix, Yawgmoth Praetor", {
  complete: true,
  triggered: [
    {
      label: "Une créature blesse un adversaire en combat : son contrôleur peut payer 1 PV pour piocher",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => e.player !== undefined && e.player !== me.controller && !state.players[e.player].lost,
      resolve: ({ state, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (!c) return;
        askYesNo(state, c.controller, `Gix : payer 1 PV pour piocher une carte (${c.name} a blessé ${playerName(state, event.player!)}) ?`, "gixDraw", {});
      },
    },
  ],
  // « Défaussez X cartes » : une capacité par valeur de X.
  activated: Array.from({ length: 10 }, (_, k): ActivatedAbility => {
    const x = k + 1;
    return {
      label: `{4}{B}{B}{B}, défausser ${x} carte${x > 1 ? "s" : ""} : exiler les ${x} cartes du dessus d'un adversaire (jouables gratuitement)`,
      cost: { mana: "{4}{B}{B}{B}", discard: x },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const top = state.players[t.player].library.slice(0, x);
        for (const iid of top) {
          moveCard(state, iid, "exile");
          state.cards[iid].playable = { player: controller, free: true };
        }
        log(state, `${playerName(state, controller)} exile ${top.map((i) => state.cards[i].name).join(", ")} : il peut les jouer sans payer leur coût de mana.`);
      },
    };
  }),
});
defineChoice("gixDraw", (_db, state, player, answer) => {
  if (!answer.yes || state.players[player].life < 1) return;
  payLife(state, player, 1);
  drawCards(state, player, 1);
  log(state, `${playerName(state, player)} paie 1 PV et pioche une carte (Gix).`);
});

defineCard("Humble Defector", {
  complete: true,
  activated: [
    {
      label: "{T} : piocher deux cartes, un adversaire prend le contrôle de cette créature (pendant ton tour)",
      cost: { tap: true },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      restriction: (_db, state, inst) => (state.activePlayer === inst.controller ? null : "Seulement pendant ton tour."),
      resolve: ({ state, controller, targets, source }) => {
        drawCards(state, controller, 2);
        const me = alive(state, source?.iid);
        const t = targets[0];
        if (me && t?.kind === "player" && !state.players[t.player].lost) gainControl(state, me, t.player, false);
      },
    },
  ],
});

defineCard("Jon Irenicus, Shattered One", {
  complete: true,
  triggered: [
    {
      label: "Fin du tour : un adversaire prend le contrôle de jusqu'à une de tes créatures (deux marqueurs +1/+1, engagée, provoquée)",
      event: "endStep",
      condition: yourEndStep,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, controller, targets, source }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        choose(state, controller, `Jon Irenicus : quelle créature donner à ${playerName(state, t.player)} ? (jusqu'à une)`, targetOptions(db, state, { kind: "creatureYouControl", label: "" }, controller, source?.iid), 0, 1, "jonGive", { to: t.player, by: controller });
      },
    },
    {
      label: "Une créature que tu possèdes mais ne contrôles pas attaque : piocher une carte",
      event: "attacks",
      condition: (_db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.owner === me.controller && c.controller !== me.controller;
      },
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});
defineChoice("jonGive", (_db, state, _p, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  const to = data.to as number;
  if (!c || state.players[to]?.lost) return;
  gainControl(state, c, to, false);
  addCounters(state, c.iid, "+1/+1", 2);
  c.tapped = true;
  c.goadedBy = data.by as number;
  c.goadForever = true;
  c.noSacrifice = true;
  log(state, `${c.name} est provoqué pour le reste de la partie et ne peut pas être sacrifié.`);
});

defineCard("Maha, Its Feathers Night", { complete: true }); // ward—défausser et endurance de base 1 : dans le moteur

const DETHRONE: TriggeredAbility = {
  label: "Détrônement : attaque le joueur qui a le plus de PV → un marqueur +1/+1",
  event: "attacks",
  condition: (_db, state, me, e) => {
    if (e.iid !== me.iid || e.target || e.defender === undefined) return false;
    const most = Math.max(...state.players.filter((p) => !p.lost).map((p) => p.life));
    return state.players[e.defender].life >= most;
  },
  resolve: ({ state, source }) => {
    const me = alive(state, source?.iid);
    if (me) addCounters(state, me.iid, "+1/+1", 1);
  },
};
defineCard("Marchesa, the Black Rose", {
  complete: true,
  statics: [
    {
      label: "Tes autres créatures ont le détrônement",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)),
      triggered: [DETHRONE],
    },
  ],
  triggered: [
    DETHRONE,
    {
      label: "Une de tes créatures avec un marqueur +1/+1 meurt : elle revient à la prochaine étape de fin",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && (e.snapshot.counters["+1/+1"] ?? 0) > 0 && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller, event }) => {
        if (!event.iid || event.snapshot?.isToken) return;
        delay(state, "marchesaReturn", controller, { iid: event.iid });
        log(state, `${event.snapshot?.name} reviendra à la prochaine étape de fin (Marchesa).`);
      },
    },
  ],
});
defineChoice("marchesaReturn", (db, state, player, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "battlefield");
  state.cards[iid].controller = player;
  applyEtbRules(db, state, iid, 0);
  log(state, `${state.cards[iid].name} revient sur le champ de bataille sous le contrôle de ${playerName(state, player)} (Marchesa).`);
});

// Affrontement : chacun révèle la carte du dessus, puis la remet dessus ou dessous ; on gagne avec une valeur de mana plus grande.
function clash(db: CardDb, state: GameState, player: number, opponent: number) {
  const mine = state.players[player].library[0];
  const theirs = state.players[opponent].library[0];
  const mv = (iid: string | undefined) => (iid ? cardData(db, state.cards[iid]).cmc : -1);
  log(state, `Affrontement : ${playerName(state, player)} révèle ${mine ? state.cards[mine].name : "rien"}, ${playerName(state, opponent)} révèle ${theirs ? state.cards[theirs].name : "rien"}.`);
  for (const [who, iid] of [[player, mine], [opponent, theirs]] as const) {
    if (iid) askYesNo(state, who, `Affrontement : mettre ${state.cards[iid].name} au-dessous de ta bibliothèque ? (Non : il reste dessus)`, "clashBottom", { iid });
  }
  if (mv(mine) > mv(theirs)) {
    log(state, `${playerName(state, player)} gagne l'affrontement.`);
    state.events.push({ kind: "clashWon", player });
  } else if (mv(theirs) > mv(mine)) {
    log(state, `${playerName(state, opponent)} gagne l'affrontement.`);
    state.events.push({ kind: "clashWon", player: opponent });
  } else log(state, "Personne ne gagne l'affrontement.");
}
defineChoice("clashBottom", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "library") return;
  moveCard(state, iid, "library", "bottom");
  log(state, `${playerName(state, player)} met la carte révélée au-dessous de sa bibliothèque.`);
});
defineCard("Marvo, Deep Operative", {
  complete: true,
  triggered: [
    {
      label: "Attaque : affrontement avec le joueur défenseur",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        if (event.defender !== undefined) clash(db, state, controller, event.defender);
      },
    },
    {
      label: "Tu gagnes un affrontement : piocher, puis lancer gratuitement un sort de ta main de valeur 8 ou moins",
      event: "clashWon",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return !isLand(c) && c.cmc <= 8;
        });
        choose(state, controller, "Marvo : lancer un sort de ta main de valeur de mana 8 ou moins sans payer son coût ? (aucun = non)", options, 0, 1, "castFree");
      },
    },
  ],
});
defineChoice("castFree", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]) castWithoutPaying(db, state, player, iid);
});

defineCard("Missy", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature non-artefact meurt : elle revient face cachée sous ton contrôle (Cyberman 2/2)",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.iid !== me.iid && !e.snapshot.isToken && isCreature(cardData(db, e.snapshot)) && !isArtifact(cardData(db, e.snapshot)),
      resolve: ({ state, controller, event }) => {
        const iid = event.iid;
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const c = state.cards[iid];
        c.controller = controller;
        c.copied = CYBERMAN;
        c.tapped = true;
        log(state, `${c.name} revient face cachée, engagé, sous le contrôle de ${playerName(state, controller)} : c'est un Cyberman 2/2 artefact.`);
      },
    },
    {
      label: "Fin du tour : choix scélérat pour chaque adversaire",
      event: "endStep",
      condition: yourEndStep,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) {
          villainousChoice(state, o, `Missy : chaque créature artefact de ${playerName(state, controller)} t'inflige 1 blessure, ou il pioche une carte et le chaos s'ensuit ?`, "Chaque créature artefact t'inflige 1 blessure", `${playerName(state, controller)} pioche une carte (et le chaos s'ensuit)`, "missyChoice", { by: controller });
        }
      },
    },
  ],
});
defineChoice("missyChoice", (db, state, player, answer, data) => {
  const by = data.by as number;
  if ((answer.mode ?? 0) === 0) {
    for (const c of creaturesOf(db, state, by).filter((i) => isArtifact(cardData(db, i)))) dealDamage(state, db, c, { kind: "player", player }, 1);
    return;
  }
  drawCards(state, by, 1);
  // Le chaos s'ensuit : aucune capacité « chaos » n'est en jeu (pas de plan), il ne se passe rien d'autre.
  log(state, `${playerName(state, by)} pioche une carte ; le chaos s'ensuit (aucun effet de chaos en jeu).`);
});

defineCard("Nightscape Familiar", {
  complete: true,
  costReductions: [
    {
      label: "Tes sorts bleus et rouges coûtent {1} de moins",
      amount: (db, _s, _me, spell) => (cardData(db, spell).colors.some((c) => c === "U" || c === "R") ? 1 : 0),
    },
  ],
  activated: [
    {
      label: "{1}{B} : régénérer cette créature",
      cost: { mana: "{1}{B}" },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) me.regen = (me.regen ?? 0) + 1;
      },
    },
  ],
});

defineCard("Perplexing Chimera", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : tu peux échanger le contrôle de cette créature et de ce sort",
      event: "cast",
      condition: opponentCasts,
      resolve: ({ state, controller, source, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item || !source) return;
        askYesNo(state, controller, `Perplexing Chimera : échanger le contrôle de Perplexing Chimera et de ${item.name} ?`, "chimeraSwap", { item: item.id, iid: source.iid });
      },
    },
  ],
});
defineChoice("chimeraSwap", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const item = stackItem(state, data.item as string);
  const me = alive(state, data.iid as string);
  if (!item || !me || me.controller !== player) return;
  const caster = item.controller;
  item.controller = player;
  if (item.iid && state.cards[item.iid]) state.cards[item.iid].controller = player;
  gainControl(state, me, caster, false);
  log(state, `${playerName(state, player)} prend le contrôle de ${item.name}.`);
  offerNewTargets(db, state, player, [item.id]);
});

defineCard("Psychosis Crawler", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de cartes dans ta main",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (_db, state, me) => state.players[me.controller].hand.length,
      toughness: (_db, state, me) => state.players[me.controller].hand.length,
    },
  ],
  triggered: [
    {
      label: "Tu pioches une carte : chaque adversaire perd 1 PV",
      event: "draw",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});

defineCard("Razorkin Needlehead", {
  complete: true,
  statics: [{ label: "Initiative pendant ton tour", appliesTo: (_db, state, me, o) => o.iid === me.iid && state.activePlayer === me.controller, keywords: ["First strike"] }],
  triggered: [
    {
      label: "Un adversaire pioche une carte : 1 blessure à ce joueur",
      event: "draw",
      condition: (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller,
      resolve: ({ db, state, source, event }) => {
        if (event.player !== undefined) dealDamage(state, db, source ?? null, { kind: "player", player: event.player }, 1);
      },
    },
  ],
});

defineCard("Sauron, the Dark Lord", {
  complete: true, // ward—sacrifier : dans le moteur
  triggered: [
    { label: "Un adversaire lance un sort : amasser des Orcs 1", event: "cast", condition: opponentCasts, resolve: ({ db, state, controller }) => amassOrcs(db, state, controller, 1) },
    {
      label: "Une de tes Armées blesse un joueur en combat : l'Anneau te tente",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && c.controller === me.controller && hasCreatureType(db, state, c, "Army");
      },
      resolve: ({ db, state, controller }) => ringTempts(db, state, controller),
    },
    {
      label: "L'Anneau te tente : tu peux te défausser de ta main, puis piocher quatre cartes",
      event: "ringTempts",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Sauron : te défausser de toute ta main pour piocher quatre cartes ?", "sauronWheel", {}),
    },
  ],
});
defineChoice("sauronWheel", (_db, state, player, answer) => {
  if (!answer.yes) return;
  const hand = [...state.players[player].hand];
  for (const iid of hand) moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} se défausse de ${hand.length} carte(s) et pioche quatre cartes.`);
  drawCards(state, player, 4);
});

defineCard("Scrawling Crawler", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : chaque joueur pioche une carte",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ state }) => {
        for (const p of state.players) if (!p.lost) drawCards(state, p.id, 1);
      },
    },
    {
      label: "Un adversaire pioche une carte : il perd 1 PV",
      event: "draw",
      condition: (_db, _s, me, e) => e.player !== undefined && e.player !== me.controller,
      resolve: ({ state, event }) => {
        if (event.player !== undefined) loseLife(state, event.player, 1);
      },
    },
  ],
});

defineCard("Seizan, Perverter of Truth", {
  complete: true,
  triggered: [
    {
      label: "Entretien de chaque joueur : il perd 2 PV et pioche deux cartes",
      event: "upkeep",
      condition: () => true,
      resolve: ({ state, event }) => {
        if (event.player === undefined) return;
        loseLife(state, event.player, 2);
        drawCards(state, event.player, 2);
      },
    },
  ],
});

defineCard("Tectonic Giant", {
  complete: true,
  triggered: [
    { label: "Attaque : choisir un mode", event: "attacks", condition: self, resolve: ({ state, controller, source }) => tectonicModes(state, controller, source?.iid) },
    {
      label: "Ciblé par un sort d'un adversaire : choisir un mode",
      event: "targeted",
      condition: (_db, state, me, e) => e.iid === me.iid && e.controller !== undefined && e.controller !== me.controller && !!state.stack.find((s) => s.id === e.item && !s.ability),
      resolve: ({ state, controller, source }) => tectonicModes(state, controller, source?.iid),
    },
  ],
});
function tectonicModes(state: GameState, controller: number, iid: string | undefined) {
  ask1(state, {
    kind: "chooseMode",
    player: controller,
    prompt: "Tectonic Giant : choisis un mode",
    modes: ["3 blessures à chaque adversaire", "Exiler les deux cartes du dessus de ta bibliothèque, en choisir une jouable jusqu'à la fin de ton prochain tour"],
    key: "tectonic",
    data: { iid },
  });
}
defineChoice("tectonic", (db, state, player, answer, data) => {
  const src = state.cards[data.iid as string];
  if ((answer.mode ?? 0) === 0) {
    for (const o of opponents(state, player)) dealDamage(state, db, src ?? null, { kind: "player", player: o }, 3);
    return;
  }
  const top = state.players[player].library.slice(0, 2);
  for (const iid of top) moveCard(state, iid, "exile");
  log(state, `${playerName(state, player)} exile ${top.map((i) => state.cards[i].name).join(" et ")}.`);
  choose(state, player, "Tectonic Giant : quelle carte pourras-tu jouer jusqu'à la fin de ton prochain tour ?", top, 1, 1, "tectonicPick");
});
defineChoice("tectonicPick", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  state.cards[iid].playable = { player, until: state.activePlayer === player ? nextTurnOf(state, player) : nextTurnOf(state, player) };
  log(state, `${state.cards[iid].name} est jouable jusqu'à la fin du prochain tour de ${playerName(state, player)}.`);
});

defineCard("Terisian Mindbreaker", {
  complete: true,
  triggered: [
    {
      label: "Attaque : le joueur défenseur meule la moitié de sa bibliothèque (arrondi au supérieur)",
      event: "attacks",
      condition: self,
      resolve: ({ state, event }) => {
        if (event.defender === undefined) return;
        mill(state, event.defender, Math.ceil(state.players[event.defender].library.length / 2));
      },
    },
  ],
  activated: [unearth("{1}{U}{U}{U}")],
});

defineCard("Treasure Dredger", {
  complete: true,
  activated: [{ label: "{1}, {T}, payer 1 PV : créer un Trésor", cost: { mana: "{1}", tap: true, life: 1 }, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
});

defineCard("Xantcha, Sleeper Agent", {
  complete: true, // attaque obligatoire, pas contre son propriétaire : dans le moteur
  spell: {
    targets: [],
    summary: "Arrive sous le contrôle d'un adversaire de ton choix",
    enterInstead: ({ db, state, controller, item }) => {
      const opps = opponents(state, controller);
      if (!opps.length) {
        finishPermanentSpell(db, state, item, true);
        return true;
      }
      ask1(state, { kind: "chooseMode", player: controller, prompt: "Xantcha arrive sous le contrôle de quel adversaire ?", modes: opps.map((o) => playerName(state, o)), key: "xantchaEnter", data: { item, opps } });
      return true;
    },
    resolve: () => undefined,
  },
  activated: [
    {
      label: "{3} : le contrôleur de Xantcha perd 2 PV et tu pioches une carte (n'importe quel joueur)",
      cost: { mana: "{3}" },
      anyPlayer: true,
      resolve: ({ state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        if (me?.zone === "battlefield") loseLife(state, me.controller, 2);
        drawCards(state, controller, 1);
      },
    },
  ],
});
defineChoice("xantchaEnter", (db, state, _player, answer, data) => {
  const item = data.item as StackItem;
  const who = (data.opps as number[])[answer.mode ?? 0];
  finishPermanentSpell(db, state, { ...item, controller: who }, true);
  log(state, `Xantcha arrive sous le contrôle de ${playerName(state, who)}.`);
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

defineCard("This Is How It Ends", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Le propriétaire mélange la créature dans sa bibliothèque, puis choix scélérat",
    resolve: ({ state, targets }) => {
      const c = alive(state, targetCard(targets[0]));
      if (!c) return;
      const owner = c.owner;
      moveCard(state, c.iid, "library");
      shuffle(state, state.players[owner].library);
      log(state, `${playerName(state, owner)} mélange ${c.name} dans sa bibliothèque.`);
      villainousChoice(state, owner, "This Is How It Ends : perdre 5 PV, ou mélanger une autre de tes créatures dans ta bibliothèque ?", "Perdre 5 PV", "Mélanger une autre de tes créatures dans ta bibliothèque", "howItEnds", {});
    },
  },
});
defineChoice("howItEnds", (db, state, player, answer) => {
  if ((answer.mode ?? 0) === 0) {
    loseLife(state, player, 5);
    log(state, `${playerName(state, player)} perd 5 PV.`);
    return;
  }
  const mine = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.owner === player && isCreature(cardData(db, c))).map((c) => c.iid);
  if (!mine.length) {
    log(state, `${playerName(state, player)} n'a pas d'autre créature à mélanger.`);
    return;
  }
  choose(state, player, "This Is How It Ends : quelle créature mélanger dans ta bibliothèque ?", mine, 1, 1, "shuffleIn");
});
defineChoice("shuffleIn", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  moveCard(state, c.iid, "library");
  shuffle(state, state.players[c.owner].library);
  log(state, `${playerName(state, player)} mélange ${c.name} dans sa bibliothèque.`);
});

defineCard("Cast into the Fire", {
  complete: true,
  spell: {
    targets: [{ kind: "creature", label: "Cible : une créature (1 blessure)" }],
    summary: "1 blessure à une créature",
    alt: [
      {
        key: "two",
        label: "1 blessure à chacune de deux créatures",
        cost: "{1}{R}",
        targets: [
          { kind: "creature", label: "Cible : une première créature (1 blessure)" },
          { kind: "creature", label: "Cible : une seconde créature (1 blessure)" },
        ],
        resolve: ({ db, state, item, targets }) => {
          const seen = new Set<string>();
          for (const t of targets) {
            const iid = targetCard(t);
            if (!iid || seen.has(iid) || !isValidTarget(state, db, { kind: "creature", label: "" }, t, item.controller, item.iid)) continue;
            seen.add(iid);
            dealDamage(state, db, item.iid ? state.cards[item.iid] : null, t, 1);
          }
        },
      },
      {
        key: "artifact",
        label: "Exiler un artefact",
        cost: "{1}{R}",
        targets: [{ kind: "artifact", label: "Cible : un artefact" }],
        resolve: ({ state, targets }) => {
          const a = alive(state, targetCard(targets[0]));
          if (!a) return;
          moveCard(state, a.iid, "exile");
          log(state, `${a.name} est exilé.`);
        },
      },
    ],
    resolve: ({ db, state, item, targets }) => {
      if (targets[0]) dealDamage(state, db, item.iid ? state.cards[item.iid] : null, targets[0], 1);
    },
  },
});

defineCard("Slaughter Pact", {
  complete: true,
  spell: {
    targets: [{ kind: "nonblackCreature", label: "Cible : une créature non-noire" }],
    summary: "Détruire une créature non-noire ; payer {2}{B} à ton prochain entretien ou perdre la partie",
    resolve: ({ db, state, controller, targets }) => {
      const t = targetCard(targets[0]);
      if (t) destroy(state, db, t);
      (state.players[controller].pactCosts ??= []).push({ name: "Slaughter Pact", cost: "{2}{B}" });
    },
  },
});

/** Éléments de la pile (hors celui qui se résout) qui conviennent. */
export function stackChoices(state: GameState, filter: (s: StackItem) => boolean): StackItem[] {
  return state.stack.filter(filter);
}

/** Spécifications des cibles d'un élément de la pile (sort, copie ou capacité). */
export function itemSpecs(db: CardDb, state: GameState, item: StackItem) {
  if (item.ability || item.iid) return stackItemSpecs(db, state, item);
  const card = lookupCard(db, item.name);
  return card ? (scriptFor(db, card).spell?.targets ?? []) : [];
}

export const isInstantOrSorceryItem = (db: CardDb, state: GameState, s: StackItem) => {
  if (s.ability) return false;
  const card = s.iid && state.cards[s.iid] ? cardData(db, state.cards[s.iid]) : lookupCard(db, s.name);
  return !!card && (isInstant(card) || isSorcery(card));
};

// Return the Favor (variété) : copier un sort éphémère/rituel ou une capacité, et/ou changer la cible d'un sort ou d'une capacité.
defineCard("Return the Favor", {
  complete: true,
  spell: {
    targets: [],
    summary: "Variété : copier un sort éphémère/rituel ou une capacité (+{1}), changer la cible d'un sort ou d'une capacité (+{1})",
    alt: [
      { key: "copy", label: "Variété + {1} : copier un éphémère, un rituel ou une capacité", cost: "{1}{R}{R}", targets: [], instant: true, resolve: (ctx) => returnTheFavor(ctx.db, ctx.state, ctx.controller, ["copy"]) },
      { key: "redirect", label: "Variété + {1} : changer la cible d'un sort ou d'une capacité", cost: "{1}{R}{R}", targets: [], instant: true, resolve: (ctx) => returnTheFavor(ctx.db, ctx.state, ctx.controller, ["redirect"]) },
      { key: "both", label: "Variété + {2} : les deux modes", cost: "{2}{R}{R}", targets: [], instant: true, resolve: (ctx) => returnTheFavor(ctx.db, ctx.state, ctx.controller, ["copy", "redirect"]) },
    ],
    resolve: ({ state }) => log(state, "Return the Favor : il faut choisir au moins un mode (variété)."),
  },
});
function returnTheFavor(db: CardDb, state: GameState, player: number, modes: string[]) {
  const [mode, ...rest] = modes;
  if (!mode) return;
  const options =
    mode === "copy"
      ? stackChoices(state, (s) => !!s.ability || isInstantOrSorceryItem(db, state, s))
      : stackChoices(state, (s) => s.targets.length === 1 && itemSpecs(db, state, s).length === 1);
  if (!options.length) {
    log(state, `Return the Favor : aucun ${mode === "copy" ? "sort ou capacité à copier" : "sort ou capacité à une seule cible"}.`);
    return returnTheFavor(db, state, player, rest);
  }
  ask1(state, {
    kind: "chooseMode",
    player,
    prompt: mode === "copy" ? "Return the Favor : quel sort ou quelle capacité copier ?" : "Return the Favor : de quel sort ou capacité changer la cible ?",
    modes: options.map((s) => s.label),
    key: "returnFavor",
    data: { ids: options.map((s) => s.id), mode, rest },
  });
}
defineChoice("returnFavor", (db, state, player, answer, data) => {
  const item = stackItem(state, (data.ids as string[])[answer.mode ?? 0]);
  if (item && data.mode === "copy") {
    const copy = copySpell(state, item, player);
    offerNewTargets(db, state, player, [copy.id]);
  }
  if (item && data.mode === "redirect") changeTarget(db, state, player, item);
  returnTheFavor(db, state, player, data.rest as string[]);
});

/** Changer la cible d'un sort ou d'une capacité à une seule cible (une autre cible valide, s'il y en a une). */
export function changeTarget(db: CardDb, state: GameState, player: number, item: StackItem) {
  const spec = itemSpecs(db, state, item)[0];
  const current = item.targets[0];
  if (!spec) return;
  const options = possibleTargets(state, db, spec, item.controller, item.source ?? item.iid).filter((t) => JSON.stringify(t) !== JSON.stringify(current));
  if (!options.length) {
    log(state, `${item.name} n'a pas d'autre cible possible.`);
    return;
  }
  ask1(state, { kind: "chooseMode", player, prompt: `Nouvelle cible pour ${item.label} ?`, modes: options.map((t) => targetChoiceLabel(state, t)), key: "changeTarget", data: { item: item.id, options } });
}
defineChoice("changeTarget", (_db, state, _p, answer, data) => {
  const item = stackItem(state, data.item as string);
  const t = (data.options as Target[])[answer.mode ?? 0];
  if (!item || !t) return;
  item.targets[0] = t;
  item.label = `${item.label.replace(/ → .*$/, "")} → ${describeTarget(state, t)}`;
  state.events.push(t.kind === "card" ? { kind: "targeted", iid: t.iid, controller: item.controller, item: item.id } : { kind: "targeted", player: t.player, controller: item.controller, item: item.id });
  log(state, `Nouvelle cible pour ${item.name} : ${describeTarget(state, t)}.`);
});

defineCard("Wyll's Reversal", {
  complete: true,
  spell: {
    targets: [],
    summary: "Un sort ou une capacité avec des cibles : d20 + la plus grande force parmi tes créatures (15+ : le copier aussi)",
    resolve: ({ db, state, controller }) => {
      const options = stackChoices(state, (s) => s.targets.length > 0);
      if (!options.length) {
        log(state, "Wyll's Reversal : aucun sort ni capacité avec des cibles.");
        return;
      }
      ask1(state, { kind: "chooseMode", player: controller, prompt: "Wyll's Reversal : quel sort ou quelle capacité ?", modes: options.map((s) => s.label), key: "wyll", data: { ids: options.map((s) => s.id) } });
      void db;
    },
  },
});
defineChoice("wyll", (db, state, player, answer, data) => {
  const item = stackItem(state, (data.ids as string[])[answer.mode ?? 0]);
  if (!item) return;
  const roll = 1 + Math.floor(random(state) * 20);
  const best = Math.max(0, ...creaturesOf(db, state, player).map((c) => power(db, state, c)));
  const total = roll + best;
  log(state, `${playerName(state, player)} lance un d20 : ${roll} + ${best} = ${total}.`);
  offerNewTargets(db, state, player, [item.id]);
  if (total >= 15) {
    const copy = copySpell(state, item, player);
    offerNewTargets(db, state, player, [copy.id]);
  }
});

defineCard("Memory Plunder", {
  complete: true,
  spell: {
    targets: [
      {
        kind: "graveyardCard",
        label: "Cible : une carte d'éphémère ou de rituel du cimetière d'un adversaire",
        where: (s, db, iid, src) => {
          const c = s.cards[iid];
          const card = cardData(db, c);
          const caster = src ? s.cards[src]?.controller : undefined;
          return (isInstant(card) || isSorcery(card)) && caster !== undefined && c.owner !== caster;
        },
      },
    ],
    summary: "Lancer un éphémère ou un rituel du cimetière d'un adversaire sans payer son coût",
    resolve: ({ state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      if (!iid || state.cards[iid]?.zone !== "graveyard") return;
      askYesNo(state, controller, `Memory Plunder : lancer ${state.cards[iid].name} sans payer son coût de mana ?`, "plunderCast", { iid });
    },
  },
});
defineChoice("plunderCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "graveyard") castWithoutPaying(db, state, player, iid);
});

defineCard("Tempt with Mayhem", {
  complete: true,
  spell: {
    targets: [{ kind: "spell", label: "Cible : un sort d'éphémère ou de rituel", where: (s, db, iid) => {
      const c = cardData(db, s.cards[iid]);
      return isInstant(c) || isSorcery(c);
    } }],
    summary: "Offre tentante : chaque adversaire peut copier le sort ; tu le copies une fois, plus une fois par adversaire qui l'a fait",
    resolve: ({ state, controller, targets }) => {
      const iid = targetCard(targets[0]);
      const item = state.stack.find((s) => s.iid === iid && !s.ability);
      if (!item) return;
      temptNext(state, controller, item.id, opponents(state, controller), 0, 0);
    },
  },
});
function temptNext(state: GameState, me: number, item: string, opps: number[], idx: number, count: number) {
  if (idx < opps.length) {
    askYesNo(state, opps[idx], "Tempt with Mayhem : copier ce sort (et choisir de nouvelles cibles) ?", "temptMayhem", { me, item, opps, idx, count });
    return;
  }
  ask1(state, { kind: "yesNo", player: me, prompt: `Tempt with Mayhem : tu copies le sort ${count + 1} fois.`, key: "temptMayhemFinal", data: { item, n: count + 1 } });
}
defineChoice("temptMayhem", (db, state, player, answer, data) => {
  const original = stackItem(state, data.item as string);
  let count = data.count as number;
  if (answer.yes && original) {
    const copy = copySpell(state, original, player);
    offerNewTargets(db, state, player, [copy.id]);
    count++;
  }
  temptNext(state, data.me as number, data.item as string, data.opps as number[], (data.idx as number) + 1, count);
});
defineChoice("temptMayhemFinal", (db, state, player, _answer, data) => {
  const original = stackItem(state, data.item as string);
  if (!original) return;
  const ids: string[] = [];
  for (let k = 0; k < (data.n as number); k++) ids.push(copySpell(state, original, player).id);
  offerNewTargets(db, state, player, ids);
});

defineCard("See Double", {
  complete: true,
  spell: {
    targets: [{ kind: "spell", label: "Cible : un sort à copier" }],
    summary: "Copier un sort, ou créer un jeton copie d'une créature (les deux si un adversaire a 8 cartes ou plus au cimetière)",
    alt: [
      { key: "token", label: "Créer un jeton copie d'une créature", cost: "{2}{U}{U}", targets: [{ kind: "creature", label: "Cible : une créature à copier" }], instant: true, resolve: ({ db, state, controller, targets }) => seeDoubleToken(db, state, controller, targets[0]) },
      {
        key: "both",
        label: "Les deux modes (un adversaire a 8 cartes ou plus au cimetière)",
        cost: "{2}{U}{U}",
        targets: [
          { kind: "spell", label: "Cible : un sort à copier" },
          { kind: "creature", label: "Cible : une créature à copier" },
        ],
        instant: true,
        available: (_db, state, player) => opponents(state, player).some((o) => state.players[o].graveyard.length >= 8),
        resolve: ({ db, state, controller, targets }) => {
          seeDoubleCopy(db, state, controller, targets[0]);
          seeDoubleToken(db, state, controller, targets[1]);
        },
      },
    ],
    resolve: ({ db, state, controller, targets }) => seeDoubleCopy(db, state, controller, targets[0]),
  },
});
function seeDoubleCopy(db: CardDb, state: GameState, player: number, t: Target | undefined) {
  const iid = targetCard(t);
  const item = state.stack.find((s) => s.iid === iid && !s.ability);
  if (!item) return;
  const copy = copySpell(state, item, player);
  offerNewTargets(db, state, player, [copy.id]);
}
function seeDoubleToken(db: CardDb, state: GameState, player: number, t: Target | undefined) {
  const c = alive(state, targetCard(t));
  if (!c) return;
  const card = structuredClone(cardData(db, { ...c, animated: undefined }));
  const [tok] = createToken(state, player, card, 1);
  if (tok) applyEtbRules(db, state, tok, 0);
  log(state, `${playerName(state, player)} crée un jeton copie de ${c.name}.`);
}

defineCard("Acidic Soil", {
  complete: true,
  spell: {
    targets: [],
    summary: "Blessures à chaque joueur égales au nombre de terrains qu'il contrôle",
    resolve: ({ db, state, item }) => {
      const src = item.iid ? state.cards[item.iid] : null;
      for (const p of state.players) {
        if (p.lost) continue;
        const n = battlefieldOf(state, p.id).filter((i) => isLand(cardData(db, i))).length;
        dealDamage(state, db, src, { kind: "player", player: p.id }, n);
      }
    },
  },
});

defineCard("Cruel Entertainment", {
  complete: true,
  spell: {
    targets: [
      { kind: "player", label: "Cible : un premier joueur" },
      { kind: "player", label: "Cible : un autre joueur" },
    ],
    summary: "Chacun des deux joueurs contrôle l'autre pendant son prochain tour",
    resolve: ({ state, targets }) => {
      const [a, b] = targets;
      if (a?.kind !== "player" || b?.kind !== "player" || a.player === b.player) return;
      const list = (state.turnControls ??= []);
      list.push({ by: a.player, target: b.player }, { by: b.player, target: a.player });
      log(state, `${playerName(state, a.player)} contrôlera ${playerName(state, b.player)} pendant son prochain tour, et inversement.`);
    },
  },
});

defineCard("Cut Your Losses", {
  complete: true,
  spell: {
    targets: [{ kind: "player", label: "Cible : un joueur" }],
    summary: "Le joueur meule la moitié de sa bibliothèque (arrondi à l'inférieur)",
    alt: [
      {
        key: "casualty",
        label: "Victime 2 : sacrifier une créature de force 2 ou plus pour copier le sort",
        cost: "{4}{U}{U}",
        targets: [{ kind: "player", label: "Cible : un joueur" }],
        additional: { label: "une créature de force 2 ou plus à sacrifier", zone: "battlefield", filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= 2 },
      },
    ],
    resolve: ({ state, targets }) => {
      const t = targets[0];
      if (t?.kind === "player") mill(state, t.player, Math.floor(state.players[t.player].library.length / 2));
    },
  },
  triggered: [
    {
      label: "Victime : copier ce sort",
      event: "cast",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "casualty",
      resolve: ({ db, state, controller, source }) => {
        const item = state.stack.find((s) => s.iid === source?.iid && !s.ability);
        if (!item) return;
        const copy = copySpell(state, item, controller);
        offerNewTargets(db, state, controller, [copy.id]);
      },
    },
  ],
});

defineCard("Fateful Handoff", {
  complete: true,
  spell: {
    targets: [{ kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" }],
    summary: "Piocher autant de cartes que sa valeur de mana ; un adversaire en prend le contrôle",
    resolve: ({ db, state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      drawCards(state, controller, cardData(db, t).cmc);
      const opps = opponents(state, controller);
      if (!opps.length) return;
      ask1(state, { kind: "chooseMode", player: controller, prompt: `Fateful Handoff : quel adversaire prend le contrôle de ${t.name} ?`, modes: opps.map((o) => playerName(state, o)), key: "handoff", data: { iid: t.iid, opps } });
    },
  },
});
defineChoice("handoff", (_db, state, _p, answer, data) => {
  const t = alive(state, data.iid as string);
  const to = (data.opps as number[])[answer.mode ?? 0];
  if (t && to !== undefined) gainControl(state, t, to, false);
});

defineCard("Feed the Swarm", {
  complete: true,
  spell: {
    targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : une créature ou un enchantement qu'un adversaire contrôle", where: (s, db, iid) => isCreature(cardData(db, s.cards[iid])) || isEnchantment(cardData(db, s.cards[iid])) }],
    summary: "Détruire une créature ou un enchantement adverse ; tu perds autant de PV que sa valeur de mana",
    resolve: ({ db, state, controller, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (!t) return;
      const mv = cardData(db, t).cmc;
      destroy(state, db, t.iid);
      loseLife(state, controller, mv);
      log(state, `${playerName(state, controller)} perd ${mv} PV.`);
    },
  },
});

defineCard("Great Intelligence's Plan", {
  complete: true,
  spell: {
    targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
    summary: "Piocher trois cartes, puis choix scélérat pour l'adversaire",
    resolve: ({ state, controller, targets }) => {
      drawCards(state, controller, 3);
      const t = targets[0];
      if (t?.kind !== "player" || state.players[t.player].lost) return;
      villainousChoice(state, t.player, `Great Intelligence's Plan : te défausser de trois cartes, ou ${playerName(state, controller)} peut lancer gratuitement un sort de sa main ?`, "Te défausser de trois cartes", `${playerName(state, controller)} peut lancer un sort de sa main sans payer son coût`, "giPlan", { by: controller });
    },
  },
});
defineChoice("giPlan", (db, state, player, answer, data) => {
  const by = data.by as number;
  if ((answer.mode ?? 0) === 0) {
    const n = Math.min(3, state.players[player].hand.length);
    if (n) choose(state, player, "Great Intelligence's Plan : défausse trois cartes.", [...state.players[player].hand], n, n, "discardCards");
    return;
  }
  const options = state.players[by].hand.filter((i) => !isLand(cardData(db, state.cards[i])));
  choose(state, by, "Great Intelligence's Plan : lancer un sort de ta main sans payer son coût ? (aucun = non)", options, 0, 1, "castFree");
});

defineCard("Killing Wave", {
  complete: true,
  spell: {
    targets: [],
    summary: "Chaque joueur sacrifie chacune de ses créatures, sauf s'il paie X PV pour elle",
    resolve: ({ db, state, item }) => {
      const order = [state.activePlayer, ...opponents(state, state.activePlayer)].filter((p, i, a) => a.indexOf(p) === i && !state.players[p].lost);
      killingWaveAsk(db, state, order, 0, item.x, {});
    },
  },
});
function killingWaveAsk(db: CardDb, state: GameState, order: number[], idx: number, x: number, keep: Record<string, string[]>) {
  for (; idx < order.length; idx++) {
    const p = order[idx];
    const mine = creaturesOf(db, state, p).filter((c) => canBeSacrificed(c)).map((c) => c.iid);
    if (!mine.length) continue;
    const max = x > 0 ? Math.min(mine.length, Math.floor(Math.max(0, state.players[p].life) / x)) : mine.length;
    if (max === 0) continue;
    ask1(state, { kind: "choosePermanents", player: p, prompt: `Killing Wave : pour quelles créatures payer ${x} PV (les autres sont sacrifiées) ?`, options: mine, min: 0, max, key: "killingWave", data: { order, idx, x, keep } });
    return;
  }
  // Tous les choix sont faits : on paie, puis les créatures non gardées sont sacrifiées en même temps.
  for (const [p, iids] of Object.entries(keep)) {
    if (iids.length && x > 0) {
      payLife(state, Number(p), iids.length * x);
      log(state, `${playerName(state, Number(p))} paie ${iids.length * x} PV pour garder ${iids.length} créature(s).`);
    }
  }
  const kept = new Set(Object.values(keep).flat());
  for (const c of state.battlefield.map((i) => state.cards[i]).filter((c) => c && isCreature(cardData(db, c)) && !kept.has(c.iid) && canBeSacrificed(c))) sacrifice(state, c.iid);
}
defineChoice("killingWave", (db, state, player, answer, data) => {
  const keep = { ...(data.keep as Record<string, string[]>), [player]: answer.iids ?? [] };
  killingWaveAsk(db, state, data.order as number[], (data.idx as number) + 1, data.x as number, keep);
});

defineCard("Ringsight", {
  complete: true,
  spell: {
    targets: [],
    summary: "L'Anneau te tente, puis chercher une carte qui partage une couleur avec une de tes créatures légendaires",
    resolve: ({ db, state, controller }) => ringTempts(db, state, controller, { key: "ringsightSearch", data: {} }),
  },
});
defineChoice("ringsightSearch", (db, state, player) => {
  const colors = new Set<string>();
  for (const c of creaturesOf(db, state, player)) if (isLegendary(cardData(db, c)) || isRingBearer(state, c)) cardData(db, c).colors.forEach((x) => colors.add(x));
  searchLibrary(db, state, player, (card) => card.colors.some((x) => colors.has(x)), { to: "hand", reveal: true, prompt: "Ringsight : choisis une carte qui partage une couleur avec une de tes créatures légendaires." });
});

defineCard("Scheming Symmetry", {
  complete: true,
  spell: {
    targets: [
      { kind: "player", label: "Cible : un premier joueur" },
      { kind: "player", label: "Cible : un second joueur" },
    ],
    summary: "Chacun des deux joueurs cherche une carte, mélange, puis la met sur le dessus",
    resolve: ({ db, state, targets }) => {
      const seen = new Set<number>();
      for (const t of targets) {
        if (t?.kind !== "player" || seen.has(t.player) || state.players[t.player].lost) continue;
        seen.add(t.player);
        searchLibrary(db, state, t.player, () => true, { to: "library-top", prompt: "Scheming Symmetry : choisis une carte à mettre sur le dessus de ta bibliothèque (après le mélange)." });
      }
    },
  },
});

defineCard("Shrouded Lore", {
  complete: true,
  spell: {
    targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
    summary: "Un adversaire choisit une carte de ton cimetière (tu peux payer {B} pour recommencer) ; la dernière va dans ta main",
    resolve: ({ state, controller, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player") return;
      shroudedPick(state, controller, t.player, []);
    },
  },
});
function shroudedPick(state: GameState, me: number, opp: number, chosen: string[]) {
  const options = state.players[me].graveyard.filter((i) => !chosen.includes(i));
  if (!options.length) return shroudedFinish(state, me, chosen);
  choose(state, opp, `Shrouded Lore : choisis une carte du cimetière de ${playerName(state, me)}.`, options, 1, 1, "shroudedPick", { me, opp, chosen });
}
function shroudedFinish(state: GameState, me: number, chosen: string[]) {
  const last = chosen[chosen.length - 1];
  if (!last || state.cards[last]?.zone !== "graveyard") return;
  moveCard(state, last, "hand");
  log(state, `${playerName(state, me)} met ${state.cards[last].name} dans sa main (Shrouded Lore).`);
}
defineChoice("shroudedPick", (_db, state, _p, answer, data) => {
  const chosen = [...(data.chosen as string[]), ...(answer.iids ?? [])];
  const me = data.me as number;
  log(state, `${state.cards[chosen[chosen.length - 1]]?.name ?? "?"} est choisie.`);
  askYesNo(state, me, `Shrouded Lore : payer {B} pour qu'un autre choix soit fait ? (Non : ${state.cards[chosen[chosen.length - 1]]?.name} va dans ta main)`, "shroudedPay", { me, opp: data.opp, chosen });
});
defineChoice("shroudedPay", (db, state, player, answer, data) => {
  const chosen = data.chosen as string[];
  if (answer.yes && autoPay(db, state, player, "{B}")) {
    log(state, `${playerName(state, player)} paie {B}.`);
    shroudedPick(state, player, data.opp as number, chosen);
    return;
  }
  if (answer.yes) log(state, "Pas assez de mana pour payer {B}.");
  shroudedFinish(state, player, chosen);
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Bolas's Citadel", {
  complete: true, // regarder le dessus, lancer en payant des PV : dans le moteur (citadelTop)
  statics: [
    {
      label: "Jouer des terrains depuis le dessus de ta bibliothèque",
      appliesTo: (db, state, me, o) => o.zone === "library" && o.owner === me.controller && state.players[me.controller].library[0] === o.iid && isLand(cardData(db, o)),
      landFromTop: true,
    },
  ],
  activated: [
    {
      label: "{T}, sacrifier dix permanents non-terrains : chaque adversaire perd 10 PV",
      cost: { tap: true, sacrifice: { n: 10, label: "dix permanents non-terrains", filter: (db, _s, inst) => !isLand(cardData(db, inst)) } },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 10);
        log(state, "Chaque adversaire perd 10 PV (Bolas's Citadel).");
      },
    },
  ],
});

defineCard("Midnight Crusader Shuttle", {
  complete: true,
  activated: [crew(2, { power: 3, toughness: 4, type: "", keywords: [], artifact: true })],
  triggered: [
    {
      label: "Entité de minuit — attaque : choix scélérat pour le joueur défenseur",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller, event }) => {
        const d = event.defender;
        if (d === undefined || state.players[d].lost) return;
        villainousChoice(state, d, `Midnight Crusader Shuttle : sacrifier une créature de ton choix, ou ${playerName(state, controller)} prend le contrôle d'une de tes créatures (de son choix) jusqu'à la fin du tour, engagée et attaquante ?`, "Sacrifier une créature de ton choix", `${playerName(state, controller)} prend une de tes créatures jusqu'à la fin du tour`, "shuttleChoice", { by: controller });
      },
    },
  ],
});
defineChoice("shuttleChoice", (db, state, player, answer, data) => {
  const by = data.by as number;
  const mine = creaturesOf(db, state, player).map((c) => c.iid);
  if ((answer.mode ?? 0) === 0) {
    const ok = mine.filter((i) => canBeSacrificed(state.cards[i]));
    choose(state, player, "Midnight Crusader Shuttle : sacrifie une créature.", ok, 1, 1, "sacrificeChosen");
    return;
  }
  choose(state, by, `Midnight Crusader Shuttle : de quelle créature de ${playerName(state, player)} prendre le contrôle ?`, mine, 1, 1, "shuttleSteal", { from: player });
});
defineChoice("sacrificeChosen", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});
defineChoice("shuttleSteal", (_db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  gainControl(state, c, player, true);
  c.tapped = true;
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.attacker !== c.iid);
    state.combat.blocks = state.combat.blocks.filter((b) => b.blocker !== c.iid);
    state.combat.attacks.push({ attacker: c.iid, defender: data.from as number });
    log(state, `${c.name} est engagé et attaque ${playerName(state, data.from as number)}.`);
  }
});

defineCard("Dimir Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {U}{B}", "{1}", ["U", "B"])] });

// ───────────────────────── Enchantements ─────────────────────────

/** Aura « Enchant player » : se lance en ciblant un joueur, puis l'enchante. */
function playerAura(kind: "player" | "opponent", summary: string) {
  return {
    targets: [{ kind, label: "Cible : un joueur à enchanter" }],
    summary,
    resolve: ({ state, item, targets }: { state: GameState; item: StackItem; targets: Target[] }) => {
      const t = targets[0];
      const aura = item.iid ? state.cards[item.iid] : undefined;
      if (!aura || aura.zone !== "battlefield" || t?.kind !== "player") return;
      aura.enchantedPlayer = t.player;
      log(state, `${aura.name} enchante ${playerName(state, t.player)}.`);
    },
  };
}

defineCard("Curse of Opulence", {
  complete: true,
  spell: playerAura("player", "Aura (enchanter un joueur)"),
  triggered: [
    {
      label: "Le joueur enchanté est attaqué : un jeton Or (et un pour chaque adversaire qui l'attaque)",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => me.enchantedPlayer !== undefined && !!state.combat?.attacks.some((a) => a.defender === me.enchantedPlayer && e.iids?.includes(a.attacker)),
      resolve: ({ state, controller, source }) => {
        const victim = source?.enchantedPlayer;
        if (victim === undefined || !state.combat) return;
        createToken(state, controller, GOLD, 1);
        const attackers = new Set(state.combat.attacks.filter((a) => a.defender === victim).map((a) => state.cards[a.attacker]?.controller));
        for (const o of opponents(state, controller)) if (attackers.has(o)) createToken(state, o, GOLD, 1);
        log(state, `Curse of Opulence : ${playerName(state, controller)}${[...attackers].filter((o) => o !== controller && o !== undefined).map((o) => ` et ${playerName(state, o!)}`).join("")} créent un jeton Or.`);
      },
    },
  ],
});

defineCard("Grievous Wound", {
  complete: true, // ne peut pas gagner de PV : dans le moteur (ops.gainLife)
  spell: playerAura("player", "Aura (enchanter un joueur)"),
  triggered: [
    {
      label: "Le joueur enchanté subit des blessures : il perd la moitié de ses PV (arrondi au supérieur)",
      event: "damage",
      condition: (_db, _s, me, e) => me.enchantedPlayer !== undefined && e.player === me.enchantedPlayer,
      resolve: ({ state, source }) => {
        const p = source?.enchantedPlayer;
        if (p === undefined || state.players[p].lost) return;
        const n = Math.ceil(Math.max(0, state.players[p].life) / 2);
        loseLife(state, p, n);
        log(state, `${playerName(state, p)} perd ${n} PV (Grievous Wound).`);
      },
    },
  ],
});

defineCard("Public Enemy", {
  complete: true, // attaques imposées : dans le moteur (publicEnemies)
  triggered: [
    {
      label: "La créature enchantée meurt : piocher une carte",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Forced Fruition", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : il pioche sept cartes",
      event: "cast",
      condition: opponentCasts,
      resolve: ({ state, event }) => {
        if (event.player !== undefined) drawCards(state, event.player, 7);
      },
    },
  ],
});

defineCard("Hive Mind", {
  complete: true,
  triggered: [
    {
      label: "Un joueur lance un éphémère ou un rituel : chaque autre joueur le copie",
      event: "cast",
      condition: (db, state, _me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && (isInstant(cardData(db, c)) || isSorcery(cardData(db, c)));
      },
      resolve: ({ db, state, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item || event.player === undefined) return;
        for (const p of state.players) {
          if (p.lost || p.id === event.player) continue;
          const copy = copySpell(state, item, p.id);
          offerNewTargets(db, state, p.id, [copy.id]);
        }
      },
    },
  ],
});

defineCard("Painful Quandary", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : il perd 5 PV, sauf s'il se défausse d'une carte",
      event: "cast",
      condition: opponentCasts,
      resolve: ({ state, event }) => {
        const p = event.player;
        if (p === undefined) return;
        if (!state.players[p].hand.length) {
          loseLife(state, p, 5);
          log(state, `${playerName(state, p)} n'a pas de carte à défausser : il perd 5 PV.`);
          return;
        }
        choose(state, p, "Painful Quandary : défausse une carte, ou perds 5 PV (aucune carte choisie).", [...state.players[p].hand], 0, 1, "quandary");
      },
    },
  ],
});
defineChoice("quandary", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") {
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
    return;
  }
  loseLife(state, player, 5);
  log(state, `${playerName(state, player)} perd 5 PV (Painful Quandary).`);
});

defineCard("Planar Chaos", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : pile ou face, sacrifié si tu perds",
      event: "upkeep",
      condition: yourUpkeep,
      resolve: ({ state, controller, source }) => {
        if (!flipCoin(state, controller)) {
          const me = alive(state, source?.iid);
          if (me) sacrifice(state, me.iid);
        }
      },
    },
    {
      label: "Un joueur lance un sort : pile ou face, le sort est contrecarré s'il perd",
      event: "cast",
      condition: (_db, _s, _me, e) => e.player !== undefined,
      resolve: ({ db, state, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (event.player === undefined || flipCoin(state, event.player) || !item) return;
        counterItem(db, state, item);
      },
    },
  ],
});

defineCard("Powerbalance", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance un sort : révéler le dessus, le lancer gratuitement s'il a la même valeur de mana",
      event: "cast",
      condition: opponentCasts,
      resolve: ({ state, controller, event }) => {
        if (!state.players[controller].library.length || !event.iid) return;
        askYesNo(state, controller, "Powerbalance : révéler la carte du dessus de ta bibliothèque ?", "powerbalance", { spell: event.iid });
      },
    },
  ],
});
defineChoice("powerbalance", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const top = state.players[player].library[0];
  const spell = state.cards[data.spell as string];
  if (!top || !spell) return;
  const mv = cardData(db, state.cards[top]).cmc;
  const other = cardData(db, spell).cmc;
  log(state, `${playerName(state, player)} révèle ${state.cards[top].name} (valeur ${mv} ; sort adverse : ${other}).`);
  if (mv !== other || isLand(cardData(db, state.cards[top]))) return;
  askYesNo(state, player, `Powerbalance : lancer ${state.cards[top].name} sans payer son coût de mana ?`, "powerbalanceCast", { iid: top });
});
defineChoice("powerbalanceCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "library") castWithoutPaying(db, state, player, iid);
});

defineCard("Teferi's Ageless Insight", { complete: true }); // remplacement des pioches : dans le moteur (ops.drawCards)

defineCard("In the Darkness Bind Them", {
  complete: true,
  etb: { saga: 4 },
  triggered: [
    ...[1, 2, 3].map(
      (n): TriggeredAbility => ({
        label: `${"I".repeat(n)} — un Spectre 3/3 avec la menace, puis l'Anneau te tente`,
        event: "lore",
        condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.lore ?? 0) === n,
        resolve: ({ db, state, controller }) => {
          createToken(state, controller, WRAITH, 1);
          log(state, `${playerName(state, controller)} crée un Spectre 3/3 noir avec la menace.`);
          ringTempts(db, state, controller);
        },
      }),
    ),
    {
      label: "IV — pour chaque adversaire, prendre le contrôle de jusqu'à une de ses créatures jusqu'à la fin du tour (dégagée, célérité), puis l'Anneau te tente",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && (me.counters.lore ?? 0) === 4,
      resolve: ({ db, state, controller, source }) => darknessSteal(db, state, controller, opponents(state, controller), 0, source?.iid),
    },
  ],
});
function darknessSteal(db: CardDb, state: GameState, me: number, opps: number[], idx: number, src: string | undefined) {
  for (; idx < opps.length; idx++) {
    const options = targetOptions(db, state, { kind: "creature", label: "" }, me, src).filter((i) => state.cards[i].controller === opps[idx]);
    if (!options.length) continue;
    choose(state, me, `In the Darkness Bind Them : prendre le contrôle de quelle créature de ${playerName(state, opps[idx])} ? (jusqu'à une)`, options, 0, 1, "darknessSteal", { opps, idx, src });
    return;
  }
  ringTempts(db, state, me);
}
defineChoice("darknessSteal", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) {
    gainControl(state, c, player, true);
    c.tapped = false;
    grantUntilEndOfTurn(state, c.iid, "Haste");
  }
  darknessSteal(db, state, player, data.opps as number[], (data.idx as number) + 1, data.src as string | undefined);
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Barad-dûr", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, ctrl) => creaturesOf(db, state, ctrl).some((c) => isLegendary(cardData(db, c)) || isRingBearer(state, c)) },
  activated: [
    {
      label: "{X}{X}{B}, {T} : amasser des Orcs X (seulement si une créature est morte ce tour-ci)",
      cost: { mana: "{X}{X}{B}", tap: true },
      restriction: (_db, state) => (state.creatureDiedTurn === state.turn ? null : "Seulement si une créature est morte ce tour-ci."),
      resolve: ({ db, state, controller, x }) => amassOrcs(db, state, controller, x),
    },
  ],
});

defineCard("Ferrous Lake", { complete: true, activated: [filterMana("{1}, {T} : ajouter {U}{R}", "{1}", ["U", "R"])] });
defineCard("Foreboding Ruins", { complete: true, etb: { reveal: ["Swamp", "Mountain"] } });
defineCard("Maestros Theater", {
  complete: true,
  triggered: [
    {
      label: "Arrive : le sacrifier, puis chercher une Île, un Marais ou une Montagne de base (engagé) et gagner 1 PV",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me || !canBeSacrificed(me)) return;
        sacrifice(state, me.iid);
        searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic") && ["Island", "Swamp", "Mountain"].some((t) => c.typeLine.includes(t)), {
          to: "battlefield",
          tapped: true,
          prompt: "Maestros Theater : choisis une Île, un Marais ou une Montagne de base.",
        });
        gainLife(state, controller, 1);
      },
    },
  ],
});
karoo("Rakdos Carnarium");
