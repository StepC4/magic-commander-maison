// Opérations de base sur l'état : déplacer des cartes, piocher, infliger des blessures…
// Elles modifient l'état passé en paramètre (le moteur travaille sur une copie).
import type { CardDb } from "../shared/cards.ts";
import type { Card } from "../shared/cards.ts";
import { protectedFromSource, emissaryProtects } from "./characteristics.ts";
import { abilitiesLost, cardData, hasCreatureType, hasKeyword, isArtifact, isBattle, isCreature, isLand, isPlaneswalker, isSliverCard, printedDefense, power as powerOf, protectedFrom } from "./characteristics.ts";
import { TOKEN_IMAGES, TOKEN_IMAGES_BY_NAME } from "../shared/tokenImages.ts";
import type { CardInstance, GameState, DamageTarget, Player, Target, ZoneName } from "./types.ts";
import { isActive, isOpponent, teamOf } from "./teams.ts";

export function log(state: GameState, text: string, manual = false) {
  state.log.push({ turn: state.turn, text, ...(manual ? { manual } : {}) });
}

/** Générateur pseudo-aléatoire déterministe (mulberry32) : même graine, même partie. */
export function random(state: GameState): number {
  let t = (state.rng += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function shuffle(state: GameState, list: string[]) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random(state) * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
}

export function playerName(state: GameState, id: number): string {
  return state.players[id].name;
}

function zoneList(state: GameState, inst: CardInstance): string[] | null {
  const p = state.players[inst.owner];
  switch (inst.zone) {
    case "battlefield":
      return state.battlefield;
    case "library":
      return p.library;
    case "hand":
      return p.hand;
    case "graveyard":
      return p.graveyard;
    case "exile":
      return p.exile;
    case "command":
      return p.command;
    case "stack":
      return null;
  }
}

/**
 * Déplace une carte. Un commandant qui irait au cimetière ou en exil
 * retourne dans la zone de commandement (choix par défaut du propriétaire).
 */
/** Joueur qui contrôle le sort ou la capacité en train de se résoudre (Hero of Bretagard). */
let resolver: number | undefined;
export function setResolver(player: number | undefined) {
  resolver = player;
}

/** Rancune (IA) : `culprit` vient de faire du tort à `victim`. Seulement dans les parties avec des IA. */
export function addGrudge(state: GameState, victim: number, culprit: number | undefined, amount: number) {
  if (!state.ai?.length || culprit === undefined || culprit === victim || amount <= 0) return;
  const grudges = (state.grudges ??= {});
  const row = (grudges[victim] ??= {});
  row[culprit] = (row[culprit] ?? 0) + amount;
}

export function moveCard(state: GameState, iid: string, to: ZoneName, position: "top" | "bottom" = "top") {
  const inst = state.cards[iid];
  const fromZone = inst.zone;
  // Pulmonic Sliver : un Sliver qui irait au cimetière est mis sur le dessus de la bibliothèque de son propriétaire.
  // C'est facultatif (« you may ») : la carte est posée sur la bibliothèque, puis son contrôleur peut l'envoyer au cimetière.
  let pulmonic = false;
  if (fromZone === "battlefield" && to === "graveyard" && !inst.isToken && opsDb && pulmonicSaves(state, inst)) {
    to = "library";
    position = "top";
    pulmonic = true;
    log(state, `${inst.name} est mis sur le dessus de la bibliothèque au lieu du cimetière (Pulmonic Sliver).`);
  }
  // Weathered Runestone : les cartes de permanent non-terrain d'un cimetière ou d'une bibliothèque ne peuvent pas arriver.
  if (to === "battlefield" && (fromZone === "graveyard" || fromZone === "library") && !inst.isToken && opsDb && state.battlefield.some((i) => state.cards[i]?.name === "Weathered Runestone" && !state.cards[i].suppressed)) {
    const t = cardData(opsDb, inst).typeLine.split(" // ")[0];
    if (!t.includes("Land") && /Creature|Artifact|Enchantment|Planeswalker|Battle/.test(t)) {
      log(state, `${inst.name} ne peut pas arriver sur le champ de bataille (Weathered Runestone).`);
      return;
    }
  }
  // Perturbation : la face arrière qui devrait aller au cimetière est exilée à la place.
  if (to === "graveyard" && (inst.transformed || inst.castMode === "transformed") && /^(Dorothea, |Faithbound Judge|Katilda, |Mirrorhall Mimic)/.test(inst.name)) to = "exile";
  // Mayhem : on retient le tour où la carte a été défaussée.
  if (fromZone === "hand" && to === "graveyard") {
    inst.discardedTurn = state.turn;
    const owner = state.players[inst.owner];
    if (owner) {
      owner.discardsThisTurn = { turn: state.turn, n: (owner.discardsThisTurn?.turn === state.turn ? owner.discardsThisTurn.n : 0) + 1 };
      inst.discardOrdinal = owner.discardsThisTurn.n;
    }
  }
  const snapshot: CardInstance = structuredClone(inst);
  const from = zoneList(state, inst);
  if (from) {
    const i = from.indexOf(iid);
    if (i >= 0) from.splice(i, 1);
  }
  if (inst.zone === "stack") state.stack = state.stack.filter((s) => s.iid !== iid);

  // Exilée au lieu de mourir (Anger of the Gods), ou exhumée : elle part en exil.
  if (fromZone === "battlefield" && ((to === "graveyard" && inst.exileIfDies) || (inst.unearthed && to !== "exile"))) to = "exile";
  // Marqueur de finalité : une créature qui devrait mourir est exilée à la place.
  if (fromZone === "battlefield" && to === "graveyard" && (inst.counters.finality ?? 0) > 0) {
    to = "exile";
    log(state, `${inst.name} a un marqueur de finalité : elle est exilée au lieu de mourir.`);
  }
  // Cosmic Intervention : exilé à la place, revient au début de la prochaine étape de fin.
  if (fromZone === "battlefield" && to === "graveyard" && state.players[inst.controller]?.cosmicTurn === state.turn && !inst.isToken) {
    to = "exile";
    (state.delayed ??= []).push({ key: "returnFromExile", controller: inst.controller, data: { iids: [iid] } });
  }
  // Liesa, Forgotten Archangel : une créature adverse qui devrait mourir est exilée à la place.
  if (fromZone === "battlefield" && to === "graveyard" && opsDb && isCreature(cardData(opsDb, inst)) && state.battlefield.some((i) => state.cards[i]?.name === "Liesa, Forgotten Archangel" && !state.cards[i].suppressed && state.cards[i].iid !== iid && isOpponent(state, state.cards[i].controller, inst.controller))) {
    to = "exile";
    log(state, `${inst.name} est exilée au lieu de mourir (Liesa, Forgotten Archangel).`);
  }
  // Commandant au cimetière ou en exil : son propriétaire peut le remettre dans la zone de commandement (on lui demande).
  // Folie (Markov Baron) : une carte défaussée part en exil, d'où elle peut être lancée.
  const madness = fromZone === "hand" && to === "graveyard" && (inst.name === "Markov Baron" || inst.name === "Emrakul, the World Anew" || inst.name === "Shadowgrange Archfiend");
  if (madness) to = "exile";
  // Valgavoth : une carte qu'un adversaire de Valgavoth ne contrôle pas pour lui et qui irait dans le cimetière d'un adversaire est exilée.
  let eater: CardInstance | undefined;
  if (to === "graveyard" && !inst.isToken) {
    const by = fromZone === "battlefield" || fromZone === "stack" ? inst.controller : inst.owner;
    eater = state.battlefield.map((i) => state.cards[i]).find((v) => v?.name === "Valgavoth, Terror Eater" && !v.suppressed && v.iid !== iid && v.controller !== by && isOpponent(state, v.controller, inst.owner));
    if (eater) {
      to = "exile";
      log(state, `${inst.name} est exilée au lieu d'aller au cimetière (Valgavoth).`);
    }
  }
  // Dauthi Voidwalker : une carte qui irait au cimetière d'un adversaire de Dauthi est exilée avec un marqueur « void » à la place.
  let voided = false;
  if (to === "graveyard" && !inst.isToken && !eater) {
    voided = state.battlefield.some((i) => state.cards[i]?.name === "Dauthi Voidwalker" && !state.cards[i].suppressed && state.cards[i].iid !== iid && isOpponent(state, state.cards[i].controller, inst.owner));
    if (voided) {
      to = "exile";
      log(state, `${inst.name} est exilée avec un marqueur void au lieu d'aller au cimetière (Dauthi Voidwalker).`);
    }
  }
  const commanderChoice = inst.isCommander && (to === "graveyard" || to === "exile") && !inst.flickering;

  // Une carte qui change de zone redevient un nouvel objet.
  inst.tapped = false;
  inst.damage = 0;
  inst.deathtouched = false;
  inst.counters = {};
  inst.boost = [0, 0];
  delete inst.baseXY;
  delete inst.baseToughness;
  delete inst.heldTapped;
  delete inst.treasured;
  if (fromZone === "battlefield") {
    // Kitesail Larcenist parti : les permanents devenus des Trésors redeviennent eux-mêmes.
    for (const c of state.battlefield.map((i) => state.cards[i])) {
      if (c?.treasured?.by !== iid) continue;
      if (c.treasured.previous) c.copied = c.treasured.previous;
      else delete c.copied;
      delete c.treasured;
    }
  }
  inst.grants = [];
  delete inst.exhausted;
  delete inst.tideIsland;
  inst.activations = {};
  inst.sick = true;
  inst.controller = inst.owner;
  delete inst.attachedTo;
  delete inst.echoPaid;
  delete inst.deathReturn;
  delete inst.paragonCast;
  delete inst.paragon;
  delete inst.chosenCardType;
  delete inst.chosenType;
  delete inst.prepared;
  delete inst.impending;
  delete inst.bestowed;
  delete inst.artifactOnly;
  delete inst.valakutBy;
  delete inst.madness;
  if (fromZone !== "stack") delete inst.thiefGift;
  delete inst.encoded;
  delete inst.chosenNumber;
  delete inst.chosenPlayers;
  delete inst.basePT;
  if (to !== "exile") delete inst.rebound;
  if (to !== "exile") delete inst.paradigm;
  delete inst.exiledBy;
  delete inst.phasedBy;
  delete inst.solved;
  delete inst.carpetTurn;
  delete inst.sacrificeAtEnd;
  delete inst.mustAttack;
  delete inst.playable;
  delete inst.exerted;
  delete inst.exileIfDies;
  delete inst.animated;
  delete inst.stolenBy;
  delete inst.suppressed;
  delete inst.unearthed;
  delete inst.monstrous;
  delete inst.goadedBy;
  delete inst.cantAttack;
  delete inst.vowTo;
  delete inst.viaKodama;
  delete inst.lasting;
  delete inst.castX;
  delete inst.linked;
  delete inst.harnessed;
  delete inst.borrowedFrom;
  delete inst.earthbent;
  delete inst.chosenColor;
  delete inst.copied;
  delete inst.ninjaTurn;
  delete inst.faceDown;
  delete inst.copyPending;
  delete inst.backFace;
  delete inst.adventureCasting;
  delete inst.suppressedBy;
  delete inst.chosenName;
  delete inst.psychic;
  delete inst.attachSeen;
  delete inst.psychicName;
  delete inst.psychicType;
  delete inst.frozen;
  delete inst.heldBy;
  delete inst.classLevel;
  delete inst.jailedBy;
  delete inst.foretoldTurn;
  delete inst.suspendedBy;
  delete inst.pairedWith;
  delete inst.mutatedUnder;
  delete inst.mutatedTop;
  delete inst.mutatedNames;
  delete inst.typeSwaps;
    delete inst.typeOverride;
  delete inst.vehicle;
  delete inst.mergedInto;
  delete inst.enchantmentOnly;
  delete inst.doors;
  delete inst.wasCast;
  delete inst.enchantedPlayer;
  delete inst.goadForever;
  delete inst.noSacrifice;
  delete inst.eotControl;
  delete inst.transformed;
  delete inst.protector;
  delete inst.defeated;
  // Siège lancé transformé : la face arrière tient de l'exil jusqu'à la sortie du champ de bataille.
  if (inst.castMode === "transformed" && to !== "stack" && to !== "battlefield") delete inst.castMode;
  delete inst.castFrom;
  delete inst.extraTypes;
  delete inst.extraColors;
  delete inst.nimZombie;
  delete inst.auraGoad;
  delete inst.dutyBy;
  delete inst.auraBan;
  delete inst.auraAnimated;
  delete inst.auraSuppressed;
  delete inst.controlSource;
  delete inst.sacrificeAtCleanup;
  delete inst.offTiming;
  delete inst.zantetsuken;
  if (fromZone === "battlefield") delete inst.manaSpent;
  if (to === "battlefield") inst.enteredTurn = state.turn;
  delete inst.diedTurn;
  if (fromZone === "battlefield" && to === "graveyard") inst.diedTurn = state.turn;
  inst.regen = 0;
  if (fromZone === "battlefield" && to !== "battlefield") delete inst.castMode;
  if (fromZone === "battlefield") {
    // Le porteur de l'Anneau qui quitte le champ de bataille n'est plus le porteur.
    for (const q of state.players) if (q.ringBearer === iid) delete q.ringBearer;
    // Révolte (Fatal Push) : un permanent de ce joueur a quitté le champ de bataille ce tour-ci.
    if (state.players[snapshot.controller]) state.players[snapshot.controller].leftTurn = state.turn;
    // Les équipements et auras attachés se détachent (on garde leur liste pour Skullclamp…).
    const attached = state.battlefield.filter((o) => state.cards[o]?.attachedTo === iid);
    for (const other of attached) delete state.cards[other].attachedTo;
    state.events.push({ kind: "leaves", iid, snapshot, player: snapshot.controller, iids: attached, from: to, controller: resolver });
    // Un adversaire a détruit, exilé ou renvoyé ce permanent : l'IA s'en souvient.
    addGrudge(state, snapshot.controller, resolver, snapshot.isToken ? 1 : 4);
    if (to === "graveyard" || (snapshot.isCommander && to === "command")) state.events.push({ kind: "dies", iid, snapshot, player: snapshot.controller, iids: attached });
    // Mutation : les cartes fusionnées dessous suivent la créature.
    for (const u of snapshot.mutatedUnder ?? []) {
      if (state.cards[u]?.zone !== "exile") continue;
      moveCard(state, u, to === "command" || to === "battlefield" ? "graveyard" : to);
    }
  }

  // Une carte quitte un cimetière (Gau, Relic Retriever, Hardened Academic, Spirit of Resilience).
  if (fromZone === "graveyard" && to !== "graveyard" && state.players[inst.owner]) {
    const o = state.players[inst.owner];
    o.graveyardLeft = { turn: state.turn, n: (o.graveyardLeft?.turn === state.turn ? o.graveyardLeft.n : 0) + 1 };
    state.events.push({ kind: "graveyardLeft", iid, player: inst.owner, from: to, snapshot });
  }

  if (inst.isToken && to !== "battlefield") {
    delete state.cards[iid];
    return;
  }

  inst.zone = to;
  const p = state.players[inst.owner];
  const dest = to === "battlefield" ? state.battlefield : to === "stack" ? null : p[to];
  if (!dest) return;
  if (to === "library" && position === "bottom") dest.push(iid);
  else if (to === "library") dest.unshift(iid);
  else dest.push(iid);
  if (to === "battlefield") {
    // Un planeswalker arrive avec sa loyauté de départ, quelle que soit la façon dont il arrive.
    if (opsDb && isPlaneswalker(cardData(opsDb, inst))) {
      const start = parseInt(cardData(opsDb, inst).loyalty ?? "0", 10) || 0;
      inst.counters.loyalty = entryLoyalty(state, inst.controller, start);
    }
    // Une bataille arrive avec autant de marqueurs défense que sa défense imprimée (310.4b) ; son protecteur est choisi juste après (stateBased.ts).
    if (opsDb && isBattle(cardData(opsDb, inst))) inst.counters.defense = printedDefense(cardData(opsDb, inst));
    if (opsDb && isArtifact(cardData(opsDb, inst))) state.players[inst.controller].artifactTurn = state.turn;
    mimicBonus(state, inst);
    if (opsDb && isLand(cardData(opsDb, inst))) {
      const pl = state.players[inst.controller];
      pl.landsEntered = { turn: state.turn, n: (pl.landsEntered?.turn === state.turn ? pl.landsEntered.n : 0) + 1 };
    }
    if (opsDb && isCreature(cardData(opsDb, inst))) noteCreatureEntered(state, inst.controller);
    if (opsDb && isCreature(cardData(opsDb, inst)) && hasCreatureType(opsDb, state, inst, "Goblin")) noteGoblinEntered(state, inst.controller);
    state.events.push({ kind: "etb", iid, player: inst.controller, from: fromZone });
    // Dévorement : « en arrivant », on peut sacrifier des créatures (choix traité par cards/pantlaza.ts).
    const devour = opsDb && /^Devour (\d+|X)/m.exec(cardData(opsDb, inst).oracleText);
    if (devour) {
      const options = state.battlefield.filter((i) => i !== iid && state.cards[i].controller === inst.controller && isCreature(cardData(opsDb!, state.cards[i])));
      if (options.length) {
        const p = { kind: "choosePermanents" as const, player: inst.controller, prompt: `${inst.name} : dévorement ${devour[1]}, quelles créatures sacrifier ?`, options, min: 0, max: options.length, key: "devour", data: { iid, n: devour[1] === "X" ? 0 : Number(devour[1]) } };
        if (state.pending) state.queue.push(p);
        else state.pending = p;
      }
    }
  }
  if (madness) inst.madness = true;
  // Library of Leng : une carte défaussée à cause d'un effet peut aller sur le dessus de la bibliothèque.
  if (fromZone === "hand" && to === "graveyard" && !state.payingCost && state.battlefield.some((i) => state.cards[i]?.name === "Library of Leng" && state.cards[i].controller === inst.owner && !state.cards[i].suppressed)) {
    const ask = { kind: "yesNo" as const, player: inst.owner, prompt: `Library of Leng : mettre ${inst.name} sur le dessus de ta bibliothèque ?`, key: "kyLeng", data: { iid } };
    if (state.pending) state.queue.push(ask);
    else state.pending = ask;
  }
  if (eater && to === "exile") inst.playable = { player: eater.controller, byLife: eater.iid, anyMana: true };
  if (voided && to === "exile") inst.counters.void = 1;
  if (to === "exile") state.events.push({ kind: "exiled", iid, player: inst.owner, from: fromZone });
  if (to === "graveyard") {
    state.events.push({ kind: "toGraveyard", iid, player: inst.owner, from: fromZone });
    // Fraying Sanity : cartes mises dans le cimetière de leur propriétaire ce tour-ci.
    const owner = state.players[inst.owner];
    if (owner) owner.gyThisTurn = { turn: state.turn, n: (owner.gyThisTurn?.turn === state.turn ? owner.gyThisTurn.n : 0) + 1 };
  }
  if (pulmonic && to === "library")
    queueYesNo(state, snapshot.controller, `Pulmonic Sliver : laisser ${inst.name} sur le dessus de la bibliothèque de ${state.players[inst.owner].name} ? (Non : il va au cimetière)`, "pulmonicKeep", {
      iid,
      snapshot,
    });
  if (commanderChoice && (to === "graveyard" || to === "exile"))
    queueYesNo(state, inst.owner, `${inst.name} est ${to === "exile" ? "en exil" : "au cimetière"} : le remettre dans la zone de commandement ?`, "commanderZone", { iid, zone: to });
}

/** Compte une créature arrivée sous le contrôle de ce joueur ce tour-ci. */
function noteCreatureEntered(state: GameState, player: number) {
  const pl = state.players[player];
  if (pl) pl.creaturesEntered = { turn: state.turn, n: (pl.creaturesEntered?.turn === state.turn ? pl.creaturesEntered.n : 0) + 1 };
}

/** Compte un Gobelin arrivé sous le contrôle de ce joueur ce tour-ci (Hobgoblin Bandit Lord). */
function noteGoblinEntered(state: GameState, player: number) {
  const pl = state.players[player];
  if (pl) pl.goblinsEntered = { turn: state.turn, n: (pl.goblinsEntered?.turn === state.turn ? pl.goblinsEntered.n : 0) + 1 };
}

/** Pose une question oui/non au joueur (à la suite des choix déjà en attente). */
function queueYesNo(state: GameState, player: number, prompt: string, key: string, data: Record<string, unknown>) {
  const p = { kind: "yesNo" as const, player, prompt, key, data };
  if (state.pending) state.queue.push(p);
  else state.pending = p;
}

/** Pulmonic Sliver : « si ce permanent devait être mis dans un cimetière, mettez-le sur le dessus de la bibliothèque ». */
function pulmonicSaves(state: GameState, inst: CardInstance): boolean {
  if (!opsDb || !isSliverCard(cardData(opsDb, inst))) return false;
  return state.battlefield.some((i) => state.cards[i]?.name === "Pulmonic Sliver" && !state.cards[i].suppressed);
}

/** Vrai pendant qu'on crée les jetons d'origine : les jetons « en plus » (Chatterfang, Peregrin Took) ne sont comptés qu'une fois. */
let inExtraTokens = false;

/** Crée un jeton sur le champ de bataille. Ne renvoie que les jetons demandés (pas ceux ajoutés par Chatterfang ou Peregrin Took). */
export function createToken(state: GameState, controller: number, def: Card, n = 1, raw = false, replaced = false): string[] {
  if (raw || inExtraTokens || n <= 0) return createBaseToken(state, controller, def, n, raw, replaced);
  const tooks = liveNamed(state, controller, "Peregrin Took");
  const fangs = liveNamed(state, controller, "Chatterfang, Squirrel General");
  if (!tooks && !fangs) return createBaseToken(state, controller, def, n, raw, replaced);
  inExtraTokens = true;
  try {
    const before = state.events.length;
    const ids = createBaseToken(state, controller, def, n, raw, replaced);
    if (!ids.length) return ids;
    const food = tooks ? createBaseToken(state, controller, MANUFACTOR_FOOD, tooks, false, false) : [];
    // « Autant d'Écureuils que de jetons créés » : déjà doublés par les doubleurs, on ne les redouble pas.
    const squirrels = fangs ? createBaseToken(state, controller, EXTRA_SQUIRREL, (ids.length + food.length) * fangs, true, true) : [];
    // Un seul événement « un ou plusieurs jetons arrivent ».
    const all = [...ids, ...food, ...squirrels];
    let merged = false;
    state.events = state.events.filter((e, i) => {
      if (i < before || e.kind !== "tokensCreated" || e.player !== controller) return true;
      if (merged) return false;
      merged = true;
      e.iids = all;
      return true;
    });
    return ids;
  } finally {
    inExtraTokens = false;
  }
}

function createBaseToken(state: GameState, controller: number, def: Card, n: number, raw: boolean, replaced: boolean): string[] {
  registerToken(def);
  // Divine Visitation : les jetons de créature sont remplacés par des Anges 4/4 blancs avec le vol et la vigilance.
  if (!replaced && n > 0 && /\bCreature\b/.test(def.typeLine) && liveNamed(state, controller, "Divine Visitation") > 0) return createBaseToken(state, controller, ANGEL_4_4, n, raw, true);
  // Remplacements de création de jetons d'artefact (Draconic Visitor : Dragons ; Stridehangar Automaton : plus un Thopter) et de Trésors (Xorn).
  if (!replaced && !inTokenReplacement && n > 0) {
    const isArtifactToken = def.typeLine.includes("Artifact");
    const isTreasure = isArtifactToken && /\bTreasure\b/.test(def.typeLine);
    if (isArtifactToken && liveNamed(state, controller, "Draconic Visitor") > 0) return createToken(state, controller, DRAGON_TOKEN, n, raw, replaced);
    if (isTreasure) n += liveNamed(state, controller, "Xorn");
    const thopters = isArtifactToken ? liveNamed(state, controller, "Stridehangar Automaton") : 0;
    if (thopters > 0) {
      inTokenReplacement = true;
      try {
        const ids = createToken(state, controller, def, n, raw, replaced);
        return [...ids, ...createToken(state, controller, THOPTER_TOKEN, thopters, raw, replaced)];
      } finally {
        inTokenReplacement = false;
      }
    }
  }
  // Academy Manufactor : un Indice, une Nourriture ou un Trésor est remplacé par un de chaque (×3 par Manufactor de plus).
  const manufactors = !replaced && isClueFoodTreasure(def) ? academyManufactors(state, controller) : 0;
  if (manufactors > 0 && n > 0) {
    const each = n * 3 ** (manufactors - 1);
    return [MANUFACTOR_CLUE, MANUFACTOR_FOOD, HULL_TREASURE].flatMap((d) => createToken(state, controller, d, each, raw, true));
  }
  // Doubling Season : deux fois plus de jetons (un facteur 2 par exemplaire que le joueur contrôle).
  if (!raw) n *= 2 ** doublingSeasons(state, controller) * 2 ** tokenDoublers(state, controller);
  // Ojer Taq, Deepest Foundation : trois fois plus de jetons de créature (un facteur 3 par exemplaire non transformé).
  if (!raw && /\bCreature\b/.test(def.typeLine)) n *= 3 ** liveNamed(state, controller, "Ojer Taq, Deepest Foundation // Temple of Civilization");
  if (n > 0) {
    state.players[controller].tokenTurn = state.turn;
    if (def.typeLine.includes("Artifact")) state.players[controller].artifactTurn = state.turn;
  }
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const iid = `t${state.nextId++}`;
    state.cards[iid] = {
      iid,
      name: def.name,
      owner: controller,
      controller,
      zone: "battlefield",
      tapped: false,
      sick: true,
      damage: 0,
      deathtouched: false,
      counters: {},
      boost: [0, 0],
      isCommander: false,
      isToken: true,
      enteredTurn: state.turn,
      token: def,
      grants: [],
      activations: {},
    };
    state.battlefield.push(iid);
    // Urabrask the Hidden : les jetons de créature d'un adversaire arrivent engagés.
    if (/\bCreature\b/.test(def.typeLine) && state.battlefield.some((b) => state.cards[b]?.name === "Urabrask the Hidden" && !state.cards[b].suppressed && isOpponent(state, state.cards[b].controller, controller))) state.cards[iid].tapped = true;
    mimicBonus(state, state.cards[iid]);
    if (/\bCreature\b/.test(def.typeLine)) noteCreatureEntered(state, controller);
    if (/\bCreature\b/.test(def.typeLine) && opsDb && hasCreatureType(opsDb, state, state.cards[iid], "Goblin")) noteGoblinEntered(state, controller);
    state.events.push({ kind: "etb", iid, player: controller });
    state.events.push({ kind: "tokenCreated", iid, player: controller });
    ids.push(iid);
  }
  if (ids.length) state.events.push({ kind: "tokensCreated", player: controller, iids: ids });
  return ids;
}

/** Un Indice, une Nourriture ou un Trésor (Academy Manufactor). */
function isClueFoodTreasure(def: Card): boolean {
  return def.layout === "token" && /Token Artifact — (Clue|Food|Treasure)\b/.test(def.typeLine);
}

/** Nombre d'Academy Manufactor (actifs) que ce joueur contrôle. */
export function academyManufactors(state: GameState, player: number): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    return !!s && s.controller === player && !s.suppressed && (opsDb ? cardData(opsDb, s).name : s.name) === "Academy Manufactor";
  }).length;
}

// ───── Jetons connus (pour l'outil manuel « créer un jeton ») ─────

const TOKEN_REGISTRY = new Map<string, Card>();

/** Clé d'un jeton : nom, force/endurance et couleurs (deux Bêtes de tailles différentes sont deux jetons). */
export function tokenKey(def: Card): string {
  return `${def.name}|${def.power ?? ""}/${def.toughness ?? ""}|${def.colors.join("")}|${def.keywords.join(",")}`;
}

function registerToken(def: Card) {
  if (def.layout !== "token") return;
  const k = tokenKey(def);
  if (!TOKEN_REGISTRY.has(k)) TOKEN_REGISTRY.set(k, def);
}

const COLOR_FR: Record<string, string> = { W: "blanc", U: "bleu", B: "noir", R: "rouge", G: "vert" };

/** Libellé lisible d'un jeton : « Sliver 1/1 incolore », « Treasure ». */
export function tokenLabel(def: Card): string {
  const pt = def.power !== undefined ? ` ${def.power}/${def.toughness}` : "";
  const colors = def.power !== undefined ? ` ${def.colors.length ? def.colors.map((c) => COLOR_FR[c]).join("-") : "incolore"}` : "";
  const kw = def.keywords.length ? ` (${def.keywords.join(", ")})` : "";
  return `${def.name}${pt}${colors}${kw}`;
}

/** Tous les jetons que le jeu sait créer, plus ceux présents dans la partie. */
export function knownTokens(state?: GameState): { key: string; label: string; def: Card }[] {
  const all = new Map(TOKEN_REGISTRY);
  if (state) for (const c of Object.values(state.cards)) if (c.token?.layout === "token" && !all.has(tokenKey(c.token))) all.set(tokenKey(c.token), c.token);
  return [...all.entries()].map(([key, def]) => ({ key, label: tokenLabel(def), def })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Jetons qu'une carte peut créer d'après son texte (types du jeton et force/endurance cités). */
export function tokensForCard(card: Card, state?: GameState): { key: string; label: string; def: Card }[] {
  const text = [card.oracleText, ...(card.faces ?? []).map((f) => f.oracleText ?? "")].join("\n");
  if (!/token/i.test(text)) return [];
  return knownTokens(state).filter(({ def }) => {
    const words = [def.name, ...(def.typeLine.split(" — ")[1]?.split(" ") ?? [])].filter((w) => w.length > 2);
    if (!words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text))) return false;
    if (def.power === undefined) return true;
    return text.includes(`${def.power}/${def.toughness}`) || /\bX\/X\b/.test(text) || !/\d+\/\d+/.test(text);
  });
}

export function tokenDef(name: string, typeLine: string, power: number | null, toughness: number | null, colors: Card["colors"] = [], keywords: string[] = [], oracleText = ""): Card {
  const def = makeTokenDef(name, typeLine, power, toughness, colors, keywords, oracleText);
  registerToken(def);
  return def;
}

function makeTokenDef(name: string, typeLine: string, power: number | null, toughness: number | null, colors: Card["colors"], keywords: string[], oracleText: string): Card {
  const def = baseTokenDef(name, typeLine, power, toughness, colors, keywords, oracleText);
  // Image du jeton (Scryfall) : celle de son nom, de sa force/endurance et de ses couleurs, sinon une image du même nom.
  const image = TOKEN_IMAGES[tokenKey(def)] ?? TOKEN_IMAGES_BY_NAME[name];
  if (image) {
    def.image = image;
    def.imageSmall = image.replace("/normal/", "/small/");
  }
  return def;
}

function baseTokenDef(name: string, typeLine: string, power: number | null, toughness: number | null, colors: Card["colors"], keywords: string[], oracleText: string): Card {
  return {
    id: `token-${name}`,
    name,
    manaCost: "",
    cmc: 0,
    typeLine,
    oracleText,
    colors,
    colorIdentity: colors,
    power: power === null ? undefined : String(power),
    toughness: toughness === null ? undefined : String(toughness),
    keywords,
    layout: "token",
    legal: { commander: true, duel: true },
  };
}

let opsDb: CardDb | null = null;
/** Base de cartes utilisée pour les effets de remplacement sur les marqueurs. */
export function setOpsDb(db: CardDb) {
  opsDb = db;
}

/** Metallic Mimic : les autres créatures du type choisi arrivent avec un marqueur +1/+1 de plus. */
function mimicBonus(state: GameState, inst: CardInstance) {
  if (!opsDb) return;
  // Mystic Reflection : la créature (ou le planeswalker) qui arrive est une copie de la créature choisie.
  if (state.reflection?.turn === state.turn && (isCreature(cardData(opsDb, inst)) || isPlaneswalker(cardData(opsDb, inst)))) {
    inst.copied = structuredClone(state.reflection.card);
    state.reflection.used = true;
  }
  const card = cardData(opsDb, inst);
  if (!isCreature(card)) return;
  // Oona's Blackguard : les autres Gredins arrivent avec un marqueur +1/+1 de plus.
  for (const sid of state.battlefield) {
    const m = state.cards[sid];
    if (m && m.iid !== inst.iid && !m.suppressed && m.controller === inst.controller && m.name === "Oona's Blackguard" && hasCreatureType(opsDb, state, inst, "Rogue")) addCounters(state, inst.iid, "+1/+1", 1);
  }
  for (const sid of state.battlefield) {
    const m = state.cards[sid];
    if (!m || m.iid === inst.iid || m.name !== "Metallic Mimic" || m.suppressed || m.controller !== inst.controller || !m.chosenType) continue;
    if (hasCreatureType(opsDb, state, inst, m.chosenType)) addCounters(state, inst.iid, "+1/+1", 1);
  }
  // Deanna Troi : les autres créatures que son contrôleur contrôle arrivent avec un marqueur +1/+1 de plus.
  for (const sid of state.battlefield) {
    const m = state.cards[sid];
    if (m && m.iid !== inst.iid && !m.suppressed && m.controller === inst.controller && m.name === "Deanna Troi, Psychic Counsel") addCounters(state, inst.iid, "+1/+1", 1);
  }
  // Master Biomancer : chaque autre créature arrive avec autant de marqueurs +1/+1 de plus que sa force, et comme Mutant.
  for (const sid of state.battlefield) {
    const m = state.cards[sid];
    if (!m || m.iid === inst.iid || m.suppressed || m.controller !== inst.controller || cardData(opsDb, m).name !== "Master Biomancer") continue;
    const n = powerOf(opsDb, state, m);
    (inst.extraTypes ??= []).push("Mutant");
    if (n > 0) addCounters(state, inst.iid, "+1/+1", n);
  }
}

let inTokenReplacement = false;
const ANGEL_4_4 = tokenDef("Angel", "Token Creature — Angel", 4, 4, ["W"], ["Flying", "Vigilance"]);
const DRAGON_TOKEN = tokenDef("Dragon", "Token Creature — Dragon", 5, 5, ["R"], ["Flying"]);
const THOPTER_TOKEN = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);

/** Nombre de permanents (actifs) de ce nom que ce joueur contrôle. */
export function liveNamed(state: GameState, player: number, name: string): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    return !!s && s.controller === player && !s.suppressed && (opsDb ? cardData(opsDb, s).name : s.name) === name;
  }).length;
}

/** Mondrak, Glory Dominus, Elspeth, Storm Slayer et Anointed Procession : deux fois plus de jetons (un facteur 2 par exemplaire). */
export function tokenDoublers(state: GameState, player: number): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    if (!s || s.controller !== player || s.suppressed) return false;
    const name = opsDb ? cardData(opsDb, s).name : s.name;
    return name === "Mondrak, Glory Dominus" || name === "Elspeth, Storm Slayer" || name === "Anointed Procession" || name === "Parallel Lives" || name === "Exalted Sunborn";
  }).length + primalVigors(state);
}

/** Primal Vigor : double les jetons et les marqueurs +1/+1 de tous les joueurs. */
function primalVigors(state: GameState): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    return !!s && !s.suppressed && (opsDb ? cardData(opsDb, s).name : s.name) === "Primal Vigor";
  }).length;
}

/** Lae'zel, Vlaakith's Champion : un marqueur de plus de chaque sorte sur ses créatures, planeswalkers et sur son contrôleur. */
export function laezels(state: GameState, player: number): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    return !!s && s.controller === player && !s.suppressed && (opsDb ? cardData(opsDb, s).name : s.name) === "Lae'zel, Vlaakith's Champion";
  }).length;
}

/** Gain d'énergie (Vorinclex et Lae'zel y touchent). */
export function gainEnergy(state: GameState, player: number, n: number) {
  const p = state.players[player];
  if (n > 0) n += laezels(state, player);
  p.energy = (p.energy ?? 0) + vorinclexScale(state, player, n);
}

/** Nombre de Doubling Season (actifs) que ce joueur contrôle. */
export function doublingSeasons(state: GameState, player: number): number {
  return state.battlefield.filter((sid) => {
    const s = state.cards[sid];
    return !!s && s.controller === player && !s.suppressed && (opsDb ? cardData(opsDb, s).name : s.name) === "Doubling Season";
  }).length;
}

/** Hardened Scales, Ozolith : un marqueur +1/+1 de plus. */
function extraCounters(state: GameState, inst: CardInstance): number {
  if (!opsDb || inst.zone !== "battlefield") return 0;
  const card = cardData(opsDb, inst);
  const creature = isCreature(card);
  let n = 0;
  for (const sid of state.battlefield) {
    const src = state.cards[sid];
    if (!src || src.controller !== inst.controller || src.suppressed) continue;
    if (src.name === "Hardened Scales" && creature) n++;
    if (src.name === "Conclave Mentor" && creature) n++;
    if (src.name === "Ozolith, the Shattered Spire" && (creature || card.typeLine.includes("Artifact"))) n++;
    if (src.name === "Michelangelo, Weirdness to 11" && creature) n++;
    // Kami of Whispered Hopes : un marqueur de plus sur n'importe quel permanent.
    if (src.name === "Kami of Whispered Hopes") n++;
    // Benevolent Hydra : un marqueur +1/+1 de plus sur une autre créature que l'on contrôle.
    if (src.name === "Benevolent Hydra" && creature && src.iid !== inst.iid) n++;
  }
  return n;
}

/**
 * Vorinclex, Monstrous Raider : son contrôleur pose deux fois plus de marqueurs (permanents et joueurs),
 * ses adversaires deux fois moins (arrondi à l'inférieur). `who` = le joueur qui pose les marqueurs.
 */
/** Marqueurs de loyauté posés (arrivée, capacité +) : Lae'zel, Doubling Season (×2 chacun), Vorinclex. Les coûts − ne passent pas ici. */
export function loyaltyGain(state: GameState, player: number, n: number): number {
  if (n <= 0) return n;
  n += laezels(state, player);
  n *= 2 ** doublingSeasons(state, player);
  return vorinclexScale(state, player, n);
}

/** Loyauté d'arrivée d'un planeswalker : la loyauté imprimée, plus un marqueur par Oath of Gideon que son contrôleur contrôle. */
export function entryLoyalty(state: GameState, player: number, printed: number): number {
  const oaths = state.battlefield.filter((i) => state.cards[i]?.name === "Oath of Gideon" && state.cards[i].controller === player && !state.cards[i].suppressed).length;
  return loyaltyGain(state, player, printed + oaths);
}

export function vorinclexScale(state: GameState, who: number, n: number): number {
  if (n <= 0 || !opsDb) return n;
  for (const sid of state.battlefield) {
    const v = state.cards[sid];
    if (!v || v.suppressed || cardData(opsDb, v).name !== "Vorinclex, Monstrous Raider") continue;
    if (v.controller === who) n *= 2;
    else n = Math.floor(n / 2);
  }
  return n;
}

/** Marqueurs poison donnés à un joueur (`who` = celui qui les pose ; Vorinclex). */
export function addPoison(state: GameState, player: number, who: number | undefined, n: number) {
  if (n > 0 && who === player) n += laezels(state, player); // Lae'zel : « sur vous-même »
  const add = who === undefined ? n : vorinclexScale(state, who, n);
  // Troll à deux têtes : les marqueurs poison sont partagés par l'équipe (810.10).
  for (const id of teamOf(state, player)) state.players[id].poison += add;
}

/**
 * Change le total de points de vie d'un joueur. En Troll à deux têtes, le total est partagé :
 * chaque coéquipier garde le même total, celui de l'équipe (810.9).
 */
export function changeLife(state: GameState, player: number, delta: number) {
  for (const id of teamOf(state, player)) if (state.players[id]) state.players[id].life += delta;
}

/**
 * Branching Evolution (marqueurs +1/+1 sur une créature que vous contrôlez) et
 * Dr. Joseph M'Benga (marqueurs de chaque sorte sur une créature que vous contrôlez) : deux fois plus de marqueurs.
 */
function counterDoublers(state: GameState, inst: CardInstance, kind: string): number {
  if (!opsDb || !isCreature(cardData(opsDb, inst))) return 0;
  let n = 0;
  for (const sid of state.battlefield) {
    const src = state.cards[sid];
    if (!src || src.controller !== inst.controller || src.suppressed) continue;
    const name = cardData(opsDb, src).name;
    if ((name === "Branching Evolution" || name === "The Earth Crystal") && kind === "+1/+1") n++;
    // « If you would put » : le joueur qui pose les marqueurs (celui qui résout l'effet, sinon le contrôleur).
    if (name === "Loading Zone") n++; // « deux fois plus de marqueurs de chaque sorte » sur une créature que l'on contrôle
    if (name === "Dr. Joseph M'Benga" && (resolver ?? inst.controller) === src.controller) n++;
  }
  return n;
}

export function addCounters(state: GameState, iid: string, kind: string, n: number, raw = false) {
  const inst = state.cards[iid];
  if (!inst || n === 0) return;
  if (kind === "+1/+1" && n > 0 && !raw) n += extraCounters(state, inst);
  // Lae'zel : un marqueur de plus (de chaque sorte) sur une créature ou un planeswalker que l'on contrôle.
  if (n > 0 && !raw && inst.zone === "battlefield" && opsDb) {
    const c = cardData(opsDb, inst);
    if (isCreature(c) || isPlaneswalker(c)) n += laezels(state, inst.controller);
  }
  // Pir, Imaginative Rascal : un marqueur de plus (de chaque sorte) sur un permanent de l'équipe de son contrôleur.
  if (n > 0 && !raw && inst.zone === "battlefield") n += teamOf(state, inst.controller).reduce((k, id) => k + liveNamed(state, id, "Pir, Imaginative Rascal"), 0);
  if (n > 0 && !raw && inst.zone === "battlefield") {
    // Innkeeper's Talent (niveau 3) : deux fois plus de marqueurs de chaque sorte.
    const talents = state.battlefield.filter((i) => {
      const c = state.cards[i];
      return c?.name === "Innkeeper's Talent" && c.controller === inst.controller && (c.classLevel ?? 1) >= 3 && !c.suppressed;
    }).length;
    n *= 2 ** talents;
    // Doubling Season : deux fois plus de marqueurs sur un permanent que l'on contrôle.
    n *= 2 ** doublingSeasons(state, inst.controller);
    n *= 2 ** counterDoublers(state, inst, kind);
    if (kind === "+1/+1" && opsDb && isCreature(cardData(opsDb, inst))) n *= 2 ** primalVigors(state);
    n = vorinclexScale(state, resolver ?? inst.controller, n);
  }
  inst.counters[kind] = Math.max(0, (inst.counters[kind] ?? 0) + n);
  if (n > 0 && inst.zone === "battlefield") state.events.push({ kind: "counters", iid, player: inst.controller, amount: n, from: kind, controller: resolver ?? inst.controller });
  // Les marqueurs +1/+1 et -1/-1 s'annulent.
  const plus = inst.counters["+1/+1"] ?? 0;
  const minus = inst.counters["-1/-1"] ?? 0;
  if (plus && minus) {
    const m = Math.min(plus, minus);
    inst.counters["+1/+1"] = plus - m;
    inst.counters["-1/-1"] = minus - m;
  }
}

const EXTRA_SQUIRREL = tokenDef("Squirrel", "Token Creature — Squirrel", 1, 1, ["G"]);
const MANUFACTOR_CLUE = tokenDef("Clue", "Token Artifact — Clue", null, null, [], [], "{2}, Sacrifice this artifact: Draw a card.");
const MANUFACTOR_FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const HULL_TREASURE = tokenDef("Treasure", "Token Artifact — Treasure", null, null, [], [], "{T}, Sacrifice this artifact: Add one mana of any color.");

/** Dragage (nombre de cartes meulées à la place d'une pioche). */
export const DREDGE: Record<string, number> = { "Life from the Loam": 3, "Dakmor Salvage": 2, "Stinkweed Imp": 5 };

/**
 * Pioche n cartes. Renvoie true si une pioche a été remplacée par un choix (Scion of Halaster) :
 * la suite (`then`, un choix défini par defineChoice) est alors lancée une fois ce choix fait.
 */
export function drawCards(state: GameState, player: number, n = 1, then?: { key: string; data?: Record<string, unknown> }): boolean {
  const p = state.players[player];
  // Quantum Riddler : avec une carte ou moins en main, on pioche une carte de plus.
  if (n > 0 && p.hand.length <= 1) n += state.battlefield.filter((i) => state.cards[i]?.name === "Quantum Riddler" && state.cards[i].controller === player && !state.cards[i].suppressed).length;
  // Teferi's Ageless Insight : chaque pioche (sauf la première de l'étape de pioche) devient deux pioches.
  // Les pioches ajoutées ainsi ne sont pas remplacées une seconde fois par le même effet.
  const insights = state.battlefield.filter((i) => ["Teferi's Ageless Insight", "Alhammarret's Archive"].includes(state.cards[i]?.name ?? "") && state.cards[i].controller === player && !state.cards[i].suppressed).length;
  let originals = n;
  for (let i = 0; i < n; i++) {
    const original = originals > 0;
    if (original) originals--;
    // Narset, Parter of Veils : chaque adversaire de son contrôleur ne peut pas piocher plus d'une carte par tour.
    if ((p.drawnThisTurn ?? 0) >= 1 && narsetLocks(state, player)) {
      log(state, `${p.name} ne peut pas piocher plus d'une carte ce tour-ci (Narset, Parter of Veils).`);
      break;
    }
    // La première pioche de l'étape de pioche du joueur actif (Hullbreacher ne la remplace pas).
    const drawStep = state.step === "draw" && isActive(state, player) && p.drawStepTurn !== state.turn;
    if (drawStep) p.drawStepTurn = state.turn;
    if (original && !drawStep && insights > 0) {
      const extra = 2 ** insights - 1;
      n += extra;
      log(state, `Pioche doublée : ${p.name} pioche ${extra + 1} cartes au lieu d'une.`);
    }
    const breacher = drawStep ? undefined : state.battlefield.map((b) => state.cards[b]).find((c) => c?.name === "Hullbreacher" && !c.suppressed && isOpponent(state, c.controller, player));
    if (breacher) {
      createToken(state, breacher.controller, HULL_TREASURE, 1);
      log(state, `Hullbreacher : au lieu que ${p.name} pioche, ${playerName(state, breacher.controller)} crée un Trésor.`);
      continue;
    }
    // Notion Thief : un adversaire de son contrôleur ne pioche pas (sauf la première carte de son étape de pioche) : le contrôleur pioche à sa place.
    const thief = drawStep ? undefined : state.battlefield.map((b) => state.cards[b]).find((c) => c?.name === "Notion Thief" && !c.suppressed && isOpponent(state, c.controller, player));
    if (thief) {
      log(state, `Notion Thief : au lieu que ${p.name} pioche, ${playerName(state, thief.controller)} pioche une carte.`);
      drawCards(state, thief.controller, 1);
      continue;
    }
    // Uba Mask et Urabrask : la carte est exilée face visible au lieu d'être piochée, et jouable ce tour-ci.
    if (p.library.length && (p.urabraskDraw === state.turn || state.battlefield.some((b) => state.cards[b]?.name === "Uba Mask" && !state.cards[b].suppressed))) {
      delete p.urabraskDraw;
      const exiled = p.library[0];
      moveCard(state, exiled, "exile");
      state.cards[exiled].playable = { player, until: state.turn };
      log(state, `${p.name} exile ${state.cards[exiled].name} au lieu de la piocher (jouable ce tour-ci).`);
      continue;
    }
    const top = p.library[0];
    // The Necrobloom : les cartes de terrain du cimetière ont le dragage 2 (on peut en reprendre une au lieu de piocher).
    if (p.dredgeSkip) p.dredgeSkip = false;
    else if (opsDb && p.library.length >= 2) {
      // Dragage : les terrains avec The Necrobloom (dragage 2), Life from the Loam (dragage 3).
      const necro = state.battlefield.some((b) => state.cards[b]?.name === "The Necrobloom" && state.cards[b].controller === player && !state.cards[b].suppressed);
      const options = p.graveyard.filter((g) => (necro && isLand(cardData(opsDb!, state.cards[g]))) || p.library.length >= (DREDGE[state.cards[g].name] ?? Infinity));
      if (options.length) {
        const ask = { kind: "choosePermanents" as const, player, prompt: "Draguer une carte (terrain 2, Life from the Loam 3, Stinkweed Imp 5) au lieu de piocher ? (aucun = piocher)", options, min: 0, max: 1, key: "doDredge", data: { rest: n - i - 1, then: then ?? null } };
        if (state.pending) state.queue.push(ask);
        else state.pending = ask;
        return true;
      }
    }
    // Abundance : on peut remplacer la pioche par « révéler jusqu'à un terrain / non-terrain ».
    if (p.abundanceSkip) p.abundanceSkip = false;
    else if (top && state.battlefield.some((b) => state.cards[b]?.name === "Abundance" && state.cards[b].controller === player && !state.cards[b].suppressed)) {
      const ask = { kind: "chooseMode" as const, player, prompt: "Abundance : remplacer cette pioche ? Révéler des cartes jusqu'à un terrain ou un non-terrain (les autres vont dessous).", modes: ["Piocher normalement", "Terrain", "Non-terrain"], key: "abundanceDraw", data: { rest: n - i - 1, then: then ?? null } };
      if (state.pending) state.queue.push(ask);
      else state.pending = ask;
      return true;
    }
    // Scion of Halaster : la première pioche de chaque tour d'un commandant-créature devient « regarder les deux cartes du dessus ».
    const scion = top ? scionHost(state, player) : undefined;
    if (scion) {
      scion.activations.scionDraw = 1;
      const look = p.library.slice(0, 2);
      log(state, `${p.name} devait piocher : Scion of Halaster le fait regarder les deux cartes du dessus à la place.`);
      const ask = { kind: "choosePermanents" as const, player, prompt: "Scion of Halaster : quelle carte mettre au cimetière ? L'autre reste sur le dessus, puis tu pioches.", options: look, min: 1, max: 1, key: "scionDraw", data: { rest: n - i - 1, then: then ?? null } };
      if (state.pending) state.queue.push(ask);
      else state.pending = ask;
      return true;
    }
    if (!top) {
      // Out of the Tombs : au lieu de piocher dans une bibliothèque vide, on ramène une créature du cimetière (sinon on perd).
      const tombs = state.battlefield.map((b) => state.cards[b]).find((c) => c?.controller === player && !c.suppressed && c.name === "Out of the Tombs");
      if (tombs && opsDb) {
        const options = p.graveyard.filter((g) => isCreature(cardData(opsDb!, state.cards[g])));
        if (options.length) {
          const ask = { kind: "choosePermanents" as const, player, prompt: "Out of the Tombs : quelle carte de créature de ton cimetière revient sur le champ de bataille (au lieu de piocher) ?", options, min: 1, max: 1, key: "outOfTombs", data: {} };
          if (state.pending) state.queue.push(ask);
          else state.pending = ask;
          continue;
        }
        log(state, `${p.name} ne peut pas ramener de créature (Out of the Tombs) : il perd la partie.`);
        p.drewFromEmpty = true;
        return false;
      }
      // Laboratory Maniac : piocher dans une bibliothèque vide fait gagner la partie à la place.
      const maniac = state.battlefield.map((b) => state.cards[b]).find((c) => c?.controller === player && !c.suppressed && ["Laboratory Maniac", "Jace, Wielder of Mysteries"].includes(opsDb ? cardData(opsDb, c).name : c.name));
      if (maniac) {
        winGame(state, player, maniac.name);
        return false;
      }
      p.drewFromEmpty = true;
      return false;
    }
    moveCard(state, top, "hand");
    p.drawnThisTurn = (p.drawnThisTurn ?? 0) + 1;
    (p.drawnIids ??= []).push(top);
    state.events.push({ kind: "draw", player, iid: top, amount: p.drawnThisTurn, ...(drawStep ? { firstInDrawStep: true } : {}) });
  }
  return false;
}

/** Scion of Halaster : une créature commandant du joueur, en jeu, dont l'effet de pioche n'a pas encore servi ce tour-ci. */
function scionHost(state: GameState, player: number): CardInstance | undefined {
  if (!opsDb) return undefined;
  const bf = state.battlefield.map((b) => state.cards[b]).filter((c): c is CardInstance => !!c);
  if (!bf.some((c) => c.name === "Scion of Halaster" && c.controller === player && c.owner === player && !c.suppressed)) return undefined;
  return bf.find((c) => c.isCommander && c.owner === player && !c.suppressed && !c.activations.scionDraw && isCreature(cardData(opsDb!, c)));
}

/** Un joueur gagne la partie (Laboratory Maniac, Approach of the Second Sun…) : tous les autres la perdent. */
/** Herald of Eternal Dawn : le joueur (et son équipe) ne peut pas perdre la partie. */
export function cantLose(state: GameState, player: number): boolean {
  if (state.livesTurn === state.turn) return true; // Everybody Lives!
  const team = teamOf(state, player);
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    return !!c && !c.suppressed && c.name === "Herald of Eternal Dawn" && team.includes(c.controller);
  });
}

export function winGame(state: GameState, player: number, source: string) {
  if (state.livesTurn === state.turn) return void log(state, `${source} : personne ne peut gagner la partie ce tour-ci (Everybody Lives!).`);
  if (state.players[player]?.lost) return;
  // Herald of Eternal Dawn : les adversaires de son contrôleur ne peuvent pas gagner.
  if (state.players.some((q) => isOpponent(state, q.id, player) && !q.lost && cantLose(state, q.id))) return;
  log(state, `${playerName(state, player)} gagne la partie grâce à ${source} !`);
  for (const q of state.players) if (isOpponent(state, q.id, player) && !q.lost) q.lostReason = `${playerName(state, player)} gagne la partie (${source})`;
}

/** Narset, Parter of Veils : un adversaire de ce joueur la contrôle (et elle a ses capacités). */
function narsetLocks(state: GameState, player: number): boolean {
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    if (!c || c.suppressed || !isOpponent(state, c.controller, player)) return false;
    const name = opsDb ? cardData(opsDb, c).name : c.name;
    return name === "Narset, Parter of Veils";
  });
}

/** Ce permanent peut-il être sacrifié (Jon Irenicus : « ne peut pas être sacrifiée ») ? */
export function canBeSacrificed(inst: CardInstance | undefined): boolean {
  return !!inst && !inst.noSacrifice;
}

export function sacrifice(state: GameState, iid: string) {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return;
  if (!canBeSacrificed(inst)) {
    log(state, `${inst.name} ne peut pas être sacrifié.`);
    return;
  }
  log(state, `${playerName(state, inst.controller)} sacrifie ${inst.name}.`);
  moveSacrificed(state, iid);
}

/** Met un permanent sacrifié au cimetière : signale le sacrifice (Mirkwood Bats) puis le déplacement. */
export function moveSacrificed(state: GameState, iid: string) {
  const inst = state.cards[iid];
  if (inst?.zone === "battlefield") state.events.push({ kind: "sacrificed", iid, player: inst.controller, snapshot: { ...inst } });
  moveCard(state, iid, "graveyard");
}

/** Adversaires encore en jeu (en Troll à deux têtes, le coéquipier n'est pas un adversaire). */
export function opponents(state: GameState, player: number): number[] {
  return state.players.filter((p) => !p.lost && isOpponent(state, player, p.id)).map((p) => p.id);
}

/** Le total de points de vie de ce joueur ne peut pas changer (protection totale, Platinum Emperion). */
export function lifeLocked(state: GameState, player: number): boolean {
  // Troll à deux têtes : si le total d'un joueur ne peut pas changer, celui de l'équipe non plus (810.9g-h).
  const team = teamOf(state, player);
  if (team.some((id) => state.players[id]?.protectedUntilNextTurn || state.players[id]?.lifeLockTurn === state.turn)) return true;
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    return c?.name === "Platinum Emperion" && team.includes(c.controller) && !c.suppressed;
  });
}

/** Grievous Wound : le joueur enchanté ne peut pas gagner de points de vie. */
export function cantGainLife(state: GameState, player: number): boolean {
  return state.battlefield.some((i) => {
    const c = state.cards[i];
    // Knight of Dusk's Shadow : les adversaires de son contrôleur ne gagnent pas de points de vie.
    if ((c?.name === "Knight of Dusk's Shadow" || c?.name === "Archfiend of Despair") && !c.suppressed && isOpponent(state, c.controller, player)) return true;
    return !!c && !c.suppressed && c.enchantedPlayer !== undefined && teamOf(state, player).includes(c.enchantedPlayer) && (opsDb ? cardData(opsDb, c).name : c.name) === "Grievous Wound";
  });
}

export function gainLife(state: GameState, player: number, amount: number) {
  if (lifeLocked(state, player)) return;
  if (cantGainLife(state, player)) {
    log(state, `${state.players[player].name} ne peut pas gagner de points de vie.`);
    return;
  }
  if (amount > 0) {
    // Cleric Class (un PV de plus) puis Rhox Faithmender (le double) : l'ordre le plus favorable au joueur.
    const mine = (name: string) => state.battlefield.filter((i) => state.cards[i]?.name === name && state.cards[i].controller === player && !state.cards[i].suppressed).length;
    amount = (amount + mine("Cleric Class")) * 2 ** (mine("Rhox Faithmender") + mine("Alhammarret's Archive"));
  }
  changeLife(state, player, amount);
  if (amount > 0) {
    const p = state.players[player];
    p.lifeGained = { turn: state.turn, n: (p.lifeGained?.turn === state.turn ? p.lifeGained.n : 0) + amount };
    state.events.push({ kind: "lifeGained", player, amount });
  }
}

/** Points de vie gagnés par ce joueur ce tour-ci. */
export function lifeGainedThisTurn(state: GameState, player: number): number {
  const l = state.players[player]?.lifeGained;
  return l && l.turn === state.turn ? l.n : 0;
}

/** Points de vie perdus par ce joueur ce tour-ci. */
export function lifeLostThisTurn(state: GameState, player: number): number {
  const l = state.players[player]?.lifeLost;
  return l && l.turn === state.turn ? l.n : 0;
}

function recordLoss(state: GameState, player: number, amount: number) {
  const p = state.players[player];
  if (amount <= 0 || !p) return;
  p.lifeLost = { turn: state.turn, n: lifeLostThisTurn(state, player) + amount };
  state.events.push({ kind: "lifeLost", player, amount });
  // Vitesse : pendant son tour, un adversaire perd des points de vie → la vitesse du joueur actif augmente (une fois par tour).
  for (const q of state.players) {
    if (!q.speed || q.lost || !isActive(state, q.id) || !isOpponent(state, q.id, player) || q.speedTurn === state.turn || q.speed >= 4) continue;
    q.speed++;
    q.speedTurn = state.turn;
    log(state, `${q.name} : vitesse ${q.speed}.`);
  }
}

/** Cartes d'un joueur mises dans son cimetière ce tour-ci, d'où qu'elles viennent. */
export function cardsToGraveyardThisTurn(state: GameState, player: number): number {
  const g = state.players[player]?.gyThisTurn;
  return g && g.turn === state.turn ? g.n : 0;
}

/** Meule N : les N cartes du dessus de la bibliothèque vont au cimetière. Renvoie les cartes meulées. */
export function mill(state: GameState, player: number, n: number): string[] {
  const top = state.players[player].library.slice(0, Math.max(0, n));
  for (const iid of top) moveCard(state, iid, "graveyard");
  if (top.length) {
    log(state, `${playerName(state, player)} meule ${top.length} carte(s) : ${top.map((i) => state.cards[i]?.name).join(", ")}.`);
    state.events.push({ kind: "milled", player, amount: top.length, iids: top });
  }
  return top;
}

/**
 * Bloodletter of Aclazotz : pendant le tour de son contrôleur, un adversaire qui perdrait des points de vie
 * en perd deux fois plus (blessures comprises).
 */
function lossMultiplier(state: GameState, player: number): number {
  let m = 1;
  for (const i of state.battlefield) {
    const c = state.cards[i];
    if (!c || c.suppressed || !isOpponent(state, c.controller, player) || !isActive(state, c.controller)) continue;
    if ((opsDb ? cardData(opsDb, c).name : c.name) === "Bloodletter of Aclazotz") m *= 2;
  }
  return m;
}

/** Perte de points de vie (effet ou blessures). Renvoie les points de vie réellement perdus. */
export function loseLife(state: GameState, player: number, amount: number): number {
  if (amount <= 0 || lifeLocked(state, player) || state.livesTurn === state.turn) return 0;
  amount *= lossMultiplier(state, player);
  changeLife(state, player, -amount);
  recordLoss(state, player, amount);
  return amount;
}

/** Paiement de points de vie (coût) : compté comme une perte de vie, sans être modifié. */
export function payLife(state: GameState, player: number, amount: number) {
  if (amount <= 0) return;
  changeLife(state, player, -amount);
  recordLoss(state, player, amount);
}

/** Utilise un bouclier de régénération : la créature est engagée, ses blessures retirées, elle quitte le combat. */
export function regenerate(state: GameState, inst: CardInstance): boolean {
  if (!inst.regen) return false;
  inst.regen--;
  inst.damage = 0;
  inst.deathtouched = false;
  inst.tapped = true;
  if (state.combat) {
    state.combat.attacks = state.combat.attacks.filter((a) => a.attacker !== inst.iid);
    state.combat.blocks = state.combat.blocks.filter((b) => b.blocker !== inst.iid);
  }
  log(state, `${inst.name} est régénéré.`);
  return true;
}

/** Un joueur devient le monarque. Palace Jailer : les cartes exilées reviennent quand un adversaire le devient. */
export function becomeMonarch(state: GameState, player: number) {
  if (state.monarch === player) return;
  state.monarch = player;
  log(state, `${playerName(state, player)} devient le monarque.`);
  for (const p of state.players) {
    for (const iid of [...p.exile]) {
      const c = state.cards[iid];
      if (c?.jailedBy === undefined || c.jailedBy === player) continue;
      delete c.jailedBy;
      moveCard(state, iid, "battlefield");
      log(state, `${c.name} revient sur le champ de bataille (Palace Jailer).`);
    }
  }
}

/** Inflige des blessures d'une source à une cible (joueur, créature, planeswalker ou bataille). */
export function dealDamage(state: GameState, db: CardDb, source: CardInstance | null, anyTarget: Target, amount: number, combat = false, unpreventable = false) {
  if (amount <= 0 || anyTarget.kind === "ability") return; // une capacité de la pile ne subit pas de blessures
  let target: DamageTarget = anyTarget;
  target = redirectDamage(state, db, target);
  amount = modifyDamage(state, db, source, target, amount, combat);
  // Inkshield : les blessures de combat infligées à ce joueur sont prévenues ; un Encrier 2/1 volant par blessure prévenue.
  if (!unpreventable && combat && target.kind === "player" && state.players[target.player]?.inkshield === state.turn) {
    createToken(state, target.player, tokenDef("Inkling", "Token Creature — Inkling", 2, 1, ["W", "B"], ["Flying"]), amount);
    log(state, `${playerName(state, target.player)} prévient ${amount} blessure(s) de combat (Inkshield) et crée autant d'Encriers 2/1.`);
    return;
  }
  if (!unpreventable && damagePrevented(state, db, source, target, combat)) return;
  if (!unpreventable) amount = preventSome(db, state, target, amount);
  if (amount <= 0) return;
  // Vigor : les blessures aux autres créatures de son contrôleur deviennent des marqueurs +1/+1.
  if (!unpreventable && target.kind === "card") {
    const hurt = state.cards[target.iid];
    if (hurt?.zone === "battlefield" && isCreature(cardData(db, hurt)) && state.battlefield.some((i) => i !== hurt.iid && state.cards[i]?.controller === hurt.controller && cardData(db, state.cards[i]).name === "Vigor" && !abilitiesLost(db, state, state.cards[i]))) {
      addCounters(state, hurt.iid, "+1/+1", amount);
      return;
    }
  }
  // Temple of Power : blessures hors combat de sources rouges ce tour-ci.
  if (!combat && source && cardData(db, source).colors.includes("R" as never)) {
    const who = state.players[source.controller];
    if (who) who.redNoncombat = { turn: state.turn, n: (who.redNoncombat?.turn === state.turn ? who.redNoncombat.n : 0) + amount };
  }
  // Marqueur bouclier : les blessures sont prévenues et un marqueur est retiré.
  if (target.kind === "card" && (state.cards[target.iid]?.counters.shield ?? 0) > 0 && !unpreventable) {
    state.cards[target.iid].counters.shield--;
    log(state, `${state.cards[target.iid].name} : blessures prévenues (marqueur bouclier).`);
    return;
  }
  const lifelink = source ? hasKeyword(db, state, source, "Lifelink") : false;
  const deathtouch = source ? hasKeyword(db, state, source, "Deathtouch") : false;
  const infect = source ? hasKeyword(db, state, source, "Infect") : false;

  if (target.kind === "player") {
    const victim = state.players[target.player];
    if (!unpreventable && (victim.protectedUntilNextTurn || victim.ringProtection)) return; // protection contre tout : blessures prévenues
    victim.damageTaken = victim.damageTaken?.turn === state.turn ? { turn: state.turn, n: victim.damageTaken.n + amount } : { turn: state.turn, n: amount };
    if (infect) addPoison(state, target.player, source?.controller, amount);
    else loseLife(state, target.player, amount);
    if (source) addGrudge(state, target.player, source.controller, infect ? amount * 3 : amount);
    // Le monarque blessé en combat : le contrôleur de la créature devient le monarque.
    if (combat && source && state.monarch === target.player && source.controller !== target.player) becomeMonarch(state, source.controller);
    if (combat && source?.isCommander) {
      victim.commanderDamage[source.iid] = (victim.commanderDamage[source.iid] ?? 0) + amount;
    }
    if (combat && source) state.events.push({ kind: "combatDamagePlayer", iid: source.iid, player: target.player, amount });
    // Admiral Beckett Brass : on retient les Pirates qui ont blessé ce joueur.
    if (combat && source && hasCreatureType(db, state, source, "Pirate")) {
      const before = victim.pirateHits?.turn === state.turn ? victim.pirateHits.iids : [];
      victim.pirateHits = { turn: state.turn, iids: before.includes(source.iid) ? before : [...before, source.iid] };
    }
    if (combat && source) {
      const card = cardData(db, source);
      const types = card.keywords.includes("Changeling") ? ["*"] : (card.typeLine.split("—")[1]?.trim().split(" ") ?? []);
      const who = state.players[source.controller];
      if (who && types.length) who.combatTypes = { turn: state.turn, types: [...(who.combatTypes?.turn === state.turn ? who.combatTypes.types : []), ...types] };
    }
    // Joueurs blessés en combat par cette créature ce tour-ci (Steel Hellkite).
    if (combat && source && state.cards[source.iid]) state.cards[source.iid].activations[`hit${target.player}`] = 1;
    if (combat && source && hasCreatureType(db, state, source, "Rogue")) state.players[source.controller].rogueHit = state.turn;
    if (combat && source && hasKeyword(db, state, source, "Toxic")) addPoison(state, target.player, source.controller, Number(/\bToxic (\d+)/i.exec(cardData(db, source).oracleText)?.[1] ?? 1));
  } else {
    const inst = state.cards[target.iid];
    if (!inst || inst.zone !== "battlefield") return;
    const card = cardData(db, inst);
    if (isCreature(card)) {
      if (infect) addCounters(state, inst.iid, "-1/-1", amount);
      else inst.damage += amount;
      if (deathtouch) inst.deathtouched = true;
    } else if (isPlaneswalker(card)) {
      inst.counters.loyalty = (inst.counters.loyalty ?? 0) - amount;
    } else if (isBattle(card)) {
      // 310.6 : les blessures infligées à une bataille lui retirent autant de marqueurs défense.
      inst.counters.defense = Math.max(0, (inst.counters.defense ?? 0) - amount);
    }
  }
  if (lifelink && source) gainLife(state, source.controller, amount);
  if (source) {
    state.events.push({
      kind: "damage",
      iid: source.iid,
      controller: source.controller,
      amount,
      combat,
      snapshot: structuredClone(source),
      ...(target.kind === "player" ? { player: target.player } : { target: target.iid }),
    });
  }
}

/** Pariah et Saving Grace : les blessures sont infligées à la créature enchantée à la place. */
function redirectDamage(state: GameState, db: CardDb, target: DamageTarget): DamageTarget {
  const player = target.kind === "player" ? target.player : state.cards[target.iid]?.zone === "battlefield" ? state.cards[target.iid].controller : undefined;
  if (player === undefined) return target;
  const creature = (iid: string | undefined) => (iid && state.cards[iid]?.zone === "battlefield" && state.battlefield.includes(iid) && isCreature(cardData(db, state.cards[iid])) ? iid : undefined);
  const grace = state.players[player]?.grace;
  if (grace?.turn === state.turn) {
    const host = creature(grace.iid);
    if (host) return { kind: "card", iid: host };
  }
  if (target.kind === "player") {
    for (const i of state.battlefield) {
      const a = state.cards[i];
      if (a?.name !== "Pariah" || a.controller !== player || a.suppressed) continue;
      const host = creature(a.attachedTo);
      if (host) return { kind: "card", iid: host };
    }
  }
  return target;
}

/** Armure de fétiche : à la place de la destruction, on retire les blessures et on détruit l'Aura. */
export function umbraSaves(state: GameState, db: CardDb, inst: CardInstance): boolean {
  const aura = state.battlefield.map((i) => state.cards[i]).find((a) => a.attachedTo === inst.iid && !a.suppressed && cardData(db, a).keywords.includes("Umbra armor"));
  if (!aura) return false;
  inst.damage = 0;
  inst.deathtouched = false;
  log(state, `${aura.name} (armure de fétiche) est détruite à la place de ${inst.name}.`);
  moveCard(state, aura.iid, "graveyard");
  return true;
}

/**
 * Blessures modifiées par des effets de remplacement : Dictate of the Twin Gods (doublées), Fiery Emancipation (triplées),
 * Solphim, Mayhem Dominus (doublées, hors combat, aux adversaires), Artist's Talent niveau 3 (+2, hors combat, aux adversaires).
 * Le joueur concerné choisit l'ordre : les multiplications d'abord, puis les ajouts (le total le plus faible pour lui).
 */
function modifyDamage(state: GameState, db: CardDb, source: CardInstance | null, target: DamageTarget, amount: number, combat: boolean): number {
  const ctrl = source?.controller ?? resolver;
  const victim = target.kind === "player" ? target.player : state.cards[target.iid]?.controller;
  let mult = 1;
  let add = 0;
  for (const iid of state.battlefield) {
    const p = state.cards[iid];
    if (!p || p.suppressed || abilitiesLost(db, state, p)) continue;
    const name = cardData(db, p).name;
    // Torbran : les sources rouges de son contrôleur infligent 2 blessures de plus aux adversaires et à leurs permanents.
    if (name === "Torbran, Thane of Red Fell" && source && ctrl === p.controller && victim !== undefined && isOpponent(state, p.controller, victim) && cardData(db, source).colors.includes("R" as never)) add += 2;
    // Twinflame Tyrant : les sources de son contrôleur infligent le double aux adversaires et à leurs permanents.
    if (name === "Twinflame Tyrant" && ctrl === p.controller && victim !== undefined && isOpponent(state, p.controller, victim)) mult *= 2;
    // Gisela, Blade of Goldnight : les blessures à un adversaire ou à ses permanents sont doublées.
    if (name === "Gisela, Blade of Goldnight" && victim !== undefined && isOpponent(state, p.controller, victim)) mult *= 2;
    const toOpponent = !combat && ctrl === p.controller && victim !== undefined && victim !== p.controller;
    if (name === "Dictate of the Twin Gods") mult *= 2;
    else if (name === "Fiery Emancipation" && ctrl === p.controller) mult *= 3;
    else if (name === "Angrath's Marauders" && source && ctrl === p.controller) mult *= 2;
    else if (name === "City on Fire" && source && ctrl === p.controller) mult *= 3;
    else if (name === "Solphim, Mayhem Dominus" && toOpponent) mult *= 2;
    else if (name === "Artist's Talent" && (p.classLevel ?? 1) >= 3 && toOpponent) add += 2;
    // Disciples of the Inferno : les sources non-créatures de son contrôleur infligent 2 de plus à une créature, une bataille ou un adversaire.
    else if (name === "Disciples of the Inferno" && source && ctrl === p.controller && !isCreature(cardData(db, source)) && (target.kind === "player" ? isOpponent(state, p.controller, target.player) : !!state.cards[target.iid] && (isCreature(cardData(db, state.cards[target.iid])) || isBattle(cardData(db, state.cards[target.iid]))))) add += 2;
  }
  let total = amount * mult + add;
  // Ojer Axonil : ses sources rouges infligent au moins sa force (hors combat, aux adversaires).
  if (!combat && target.kind === "player" && source && cardData(db, source).colors.includes("R" as never)) {
    for (const i of state.battlefield) {
      const o = state.cards[i];
      if (!o || o.controller !== ctrl || o.controller === victim || abilitiesLost(db, state, o) || cardData(db, o).name !== "Ojer Axonil, Deepest Might // Temple of Power") continue;
      total = Math.max(total, powerOf(db, state, o));
    }
  }
  // Equal Treatment : toute blessure d'au moins 1 devient 2 (le joueur concerné applique cet effet en dernier : le total le plus faible).
  if (state.equalTreatment === state.turn && total >= 1) return 2;
  return total;
}

/** Prévention partielle : boucliers (Cautery Sliver) et absorption 1 des Slivers (Lymph Sliver). */
function preventSome(db: CardDb, state: GameState, target: DamageTarget, amount: number): number {
  const holder = target.kind === "player" ? state.players[target.player] : state.cards[target.iid];
  if (!holder) return amount;
  // Gisela, Blade of Goldnight : la moitié (arrondie au-dessus) des blessures à son contrôleur et à ses permanents est prévenue.
  const victim = target.kind === "player" ? target.player : state.cards[target.iid]?.controller;
  if (victim !== undefined && state.battlefield.some((i) => state.cards[i]?.name === "Gisela, Blade of Goldnight" && !state.cards[i].suppressed && state.cards[i].controller === victim)) {
    const n = Math.ceil(amount / 2);
    amount -= n;
    log(state, `${n} blessure(s) prévenue(s) (Gisela, Blade of Goldnight).`);
    if (amount <= 0) return 0;
  }
  if (holder.prevent) {
    const n = Math.min(holder.prevent, amount);
    holder.prevent -= n;
    amount -= n;
    log(state, `${n} blessure(s) prévenue(s).`);
  }
  if (target.kind === "card" && amount > 0) {
    const inst = state.cards[target.iid];
    if (inst && isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Sliver")) {
      const absorb = state.battlefield.filter((i) => state.cards[i]?.name === "Lymph Sliver" && !state.cards[i].suppressed).length;
      amount -= Math.min(absorb, amount);
    }
  }
  // Temple Altisaur : les blessures infligées à un autre Dinosaure de son contrôleur sont prévenues, sauf 1.
  if (target.kind === "card" && amount > 1) {
    const inst = state.cards[target.iid];
    if (inst?.zone === "battlefield" && isCreature(cardData(db, inst)) && hasCreatureType(db, state, inst, "Dinosaur") && state.battlefield.some((i) => i !== inst.iid && state.cards[i]?.name === "Temple Altisaur" && state.cards[i].controller === inst.controller && !abilitiesLost(db, state, state.cards[i]))) {
      log(state, `${amount - 1} blessure(s) prévenue(s) (Temple Altisaur) : ${inst.name} n'en subit qu'une.`);
      amount = 1;
    }
  }
  return amount;
}

/** Blessures prévenues par les murs (Fog Bank, Guard Gomazoa, Crystal Barricade). */
function damagePrevented(state: GameState, db: CardDb, source: CardInstance | null, target: DamageTarget, combat: boolean): boolean {
  const active = (inst: CardInstance | null | undefined, name: string) => !!inst && inst.name === name && !inst.suppressed && inst.zone === "battlefield";
  if (combat && state.combatFog === state.turn) return true; // Fog
  // Suppressor Skyguard : les blessures de combat infligées à ce joueur sont prévenues pendant ce combat.
  if (combat && target.kind === "player" && state.combat?.shielded?.includes(target.player)) return true;
  // Maze of Ith : les blessures de combat infligées à cette créature et par elle sont prévenues ce tour-ci.
  if (combat && (source?.grants.includes("NoCombatDamage") || (target.kind === "card" && state.cards[target.iid]?.grants.includes("NoCombatDamage")))) return true;
  // Arachnogenesis : les créatures qui ne sont pas des Araignées n'infligent pas de blessures de combat ce tour-ci.
  if (combat && state.fogNonSpider === state.turn && source && !cardData(db, source).typeLine.includes("Spider")) return true;
  // Galadhrim Ambush : les créatures qui ne sont pas des Elfes n'infligent pas de blessures de combat ce tour-ci.
  if (combat && state.fogNonElf === state.turn && source && !hasCreatureType(db, state, source, "Elf")) return true;
  // Temporal Isolation : toutes les blessures infligées par la créature enchantée sont prévenues.
  if (source && state.battlefield.some((i) => state.cards[i]?.attachedTo === source.iid && state.cards[i].name === "Temporal Isolation" && !state.cards[i].suppressed)) return true;
  // Serene Sunset : les blessures de combat que ces créatures infligeraient sont prévenues ce tour-ci.
  if (combat && source?.grants.includes("NoCombatDamageDealt")) return true;
  if (combat && active(source, "Fog Bank")) return true;
  // Avacyn : blessures des sources d'une couleur choisie prévenues.
  const holder = target.kind === "player" ? state.players[target.player]?.preventColors : state.cards[target.iid]?.grants.filter((g) => g.startsWith("PreventColor:")).map((g) => g.slice(13));
  const stopped = Array.isArray(holder) ? holder : holder?.turn === state.turn ? holder.colors : [];
  if (source && stopped.length && cardData(db, source).colors.some((c) => stopped.includes(c))) return true;
  // Serra's Emissary : protection contre un type de carte.
  if (source && emissaryProtects(db, state, target.kind === "player" ? target.player : state.cards[target.iid]!, source)) return true;
  if (target.kind === "player" && state.battlefield.some((i) => state.cards[i]?.name === "Glacial Chasm" && state.cards[i].controller === target.player && !state.cards[i].suppressed)) return true; // Glacial Chasm
  if (target.kind === "player" && state.battlefield.some((i) => state.cards[i]?.name === "Solitary Confinement" && state.cards[i].controller === target.player && !state.cards[i].suppressed)) return true;
  if (target.kind === "player") return state.players[target.player]?.preventTurn === state.turn; // The Needs of the Many
  if (target.kind !== "card") return false;
  const inst = state.cards[target.iid];
  if (!inst) return false;
  // Iroas : toutes les blessures aux créatures attaquantes de son contrôleur sont prévenues ; Dolmen Gate : les blessures de combat.
  if (inst.zone === "battlefield" && state.combat?.attacks.some((a) => a.attacker === inst.iid)) {
    for (const i of state.battlefield) {
      const g = state.cards[i];
      if (!g || g.suppressed || g.controller !== inst.controller) continue;
      if (g.name === "Iroas, God of Victory" || (combat && g.name === "Dolmen Gate")) return true;
    }
  }
  if (source && protectedFromSource(db, state, inst, source)) return true;
  if (source && inst.zone === "battlefield" && hasKeyword(db, state, inst, "Protection from creatures") && isCreature(cardData(db, source))) return true;
  // Protection contre une couleur : les blessures d'une source de cette couleur sont prévenues.
  if (source && inst.zone === "battlefield" && protectedFrom(db, inst, cardData(db, source).colors, state)) return true;
  if (combat && (active(inst, "Fog Bank") || active(inst, "Guard Gomazoa"))) return true;
  if (!combat) {
    const barricade = state.battlefield.some((i) => {
      const b = state.cards[i];
      return active(b, "Crystal Barricade") && b.controller === inst.controller && b.iid !== inst.iid;
    });
    if (barricade && isCreature(cardData(db, inst))) return true;
  }
  return false;
}

export function destroy(state: GameState, db: CardDb, iid: string, noRegen = false): boolean {
  const inst = state.cards[iid];
  if (!inst || inst.zone !== "battlefield") return false;
  if (hasKeyword(db, state, inst, "Indestructible")) return false;
  // Marqueur bouclier : il est retiré à la place de la destruction.
  if ((inst.counters.shield ?? 0) > 0) {
    inst.counters.shield--;
    log(state, `${inst.name} perd un marqueur bouclier au lieu d'être détruit.`);
    return false;
  }
  if (umbraSaves(state, db, inst)) return false;
  if (!noRegen && regenerate(state, inst)) return false;
  moveCard(state, iid, "graveyard");
  return true;
}

export function livingPlayers(state: GameState): Player[] {
  return state.players.filter((p) => !p.lost);
}

/** Joueur suivant encore en vie, dans l'ordre du tour. */
export function nextPlayer(state: GameState, from: number): number {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const id = (from + i) % n;
    if (!state.players[id].lost) return id;
  }
  return from;
}

export function describeTarget(state: GameState, t: Target): string {
  if (t.kind === "ability") return state.stack.find((s) => s.id === t.id)?.label ?? "capacité";
  return t.kind === "player" ? playerName(state, t.player) : (state.cards[t.iid]?.name ?? "?");
}
