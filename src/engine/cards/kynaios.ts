// Cartes du deck kynaios (bracket 3, Archidekt) : Kynaios and Tiro of Meletis, « group hug ».
// Règles ajoutées au moteur : Alhammarret's Archive et Jace (ops.ts), Library of Leng (ops.ts, moveCard),
// Crawlspace et marqueurs de serment (game/combat.ts), Everybody Lives! (ops.ts, targets.ts),
// « le prochain sort ne peut pas être contrecarré » (game/stack.ts et actions.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isInstant, isLand, isSorcery } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying } from "../game.ts";
import { dealDamage, destroy, drawCards, gainLife, log, mill, moveCard, opponents, playerName, sacrifice, tokenDef, winGame } from "../ops.ts";
import type { GameState, StackItem, Target } from "../types.ts";
import { alive, choose, copyTokens, createTreasures, make, self, spell, targetCard, targetSpellItem } from "./lib/index.ts";

const SNAKE = tokenDef("Snake", "Token Creature — Snake", 1, 1, ["G"]);
const OGRE = tokenDef("Ogre", "Token Creature — Ogre", 3, 3, ["R"]);

const living = (state: GameState, from: number) =>
  state.players.map((_, k) => (from + k) % state.players.length).filter((p) => !state.players[p].lost);
const targetPlayer = (t: Target | undefined) => (t?.kind === "player" ? t.player : undefined);
const fog = (state: GameState) => {
  state.combatFog = state.turn;
  log(state, "Toutes les blessures de combat sont prévenues ce tour-ci.");
};

// ───────────────────────── Commandes de pioche et « group hug » ─────────────────────────

const drawsTwo: TriggeredAbility = {
  label: "Étape de pioche de chaque joueur : il pioche deux cartes de plus",
  event: "drawStep",
  condition: () => true,
  resolve: ({ state, event }) => {
    if (event.player === undefined || state.players[event.player]?.lost) return;
    drawCards(state, event.player, 2);
    log(state, `Font of Mythos : ${playerName(state, event.player)} pioche deux cartes de plus.`);
  },
};
defineCard("Font of Mythos", { complete: true, triggered: [drawsTwo] });
defineCard("Alhammarret's Archive", { complete: true }); // gain et pioche doublés : ops.ts
defineCard("Library of Leng", { complete: true }); // pas de maximum (turns.ts) ; défausse sur la bibliothèque : ops.ts
defineCard("Crawlspace", { complete: true }); // game/combat.ts

defineChoice("kyLeng", (_db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.players[player].graveyard.includes(iid)) {
    moveCard(state, iid, "library", "top");
    log(state, `Library of Leng : ${playerName(state, player)} met ${state.cards[iid].name} sur le dessus de sa bibliothèque.`);
  }
  if (data.drawAfter) drawCards(state, player, data.drawAfter as number);
});

spell("Tolarian Winds", {
  targets: [],
  summary: "Défausse ta main, puis pioche autant de cartes.",
  resolve: ({ state, controller }) => {
    const hand = [...state.players[controller].hand];
    for (const iid of hand) moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, controller)} se défausse de ${hand.length} carte(s).`);
    // Library of Leng : les cartes remises sur la bibliothèque le sont avant la pioche.
    const asks = [state.pending, ...state.queue].filter((p) => p?.kind === "yesNo" && p.key === "kyLeng" && p.player === controller);
    const last = asks[asks.length - 1];
    if (last?.kind === "yesNo") last.data = { ...last.data, drawAfter: hand.length };
    else drawCards(state, controller, hand.length);
  },
});

spell("Prosperity", {
  targets: [],
  summary: "Chaque joueur pioche X cartes.",
  resolve: ({ state, controller, item }) => {
    for (const p of living(state, controller)) drawCards(state, p, item.x);
  },
});

spell("Cerebral Vortex", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Le joueur ciblé pioche deux cartes, puis subit autant de blessures que de cartes piochées ce tour-ci.",
  resolve: ({ db, state, targets, item }) => {
    const who = targetPlayer(targets[0]);
    if (who === undefined) return;
    drawCards(state, who, 2);
    dealDamage(state, db, item.iid ? state.cards[item.iid] : null, { kind: "player", player: who }, state.players[who].drawnThisTurn ?? 0);
  },
});

const PLAYER = { kind: "player" as const, label: "Cible : un joueur" };
defineCard("Gleaming Splendor", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche sa deuxième carte du tour : tu crées un Trésor",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && e.amount === 2 && opponents(state, me.controller).includes(e.player),
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{2}{W} : deux joueurs ciblés piochent chacun une carte",
      cost: { mana: "{2}{W}" },
      targets: [PLAYER, { kind: "player", label: "Cible : un autre joueur" }],
      resolve: ({ state, targets }) => {
        // « Two target players » : deux joueurs différents.
        for (const p of new Set(targets.map(targetPlayer))) if (p !== undefined) drawCards(state, p, 1);
      },
    },
  ],
});

defineCard("Zenith Chronicler", {
  complete: true,
  triggered: [
    {
      label: "Premier sort multicolore d'un joueur ce tour : chaque autre joueur pioche",
      event: "cast",
      condition: (db, state, _me, e) => {
        if (e.player === undefined || !e.iid || !state.cards[e.iid]) return false;
        const n = state.players[e.player].multicolorCast;
        return n?.turn === state.turn && n.n === 1 && cardData(db, state.cards[e.iid]).colors.length >= 2;
      },
      resolve: ({ state, event }) => {
        for (const p of living(state, event.player ?? 0)) if (p !== event.player) drawCards(state, p, 1);
      },
    },
  ],
});

defineCard("Xyris, the Writhing Storm", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche (hors première carte de son étape de pioche) : créer un Serpent 1/1",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && !e.firstInDrawStep && opponents(state, me.controller).includes(e.player),
      resolve: ({ state, controller }) => void make(state, controller, SNAKE, 1),
    },
    {
      label: "Xyris blesse un joueur : toi et ce joueur piochez autant de cartes",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => {
        const n = event.amount ?? 0;
        drawCards(state, controller, n);
        if (event.player !== undefined && !state.players[event.player].lost) drawCards(state, event.player, n);
      },
    },
  ],
});

const hasRing = (db: CardDb, state: GameState, p: number) =>
  battlefieldOf(state, p).some((i) => cardData(db, i).name === "Wedding Ring" && isArtifact(cardData(db, i)));
const ringFoe = (db: CardDb, state: GameState, me: number, who: number | undefined) =>
  who !== undefined && who === state.activePlayer && opponents(state, me).includes(who) && hasRing(db, state, who);
defineCard("Wedding Ring", {
  complete: true,
  triggered: [
    {
      label: "Arrive (si lancé) : un adversaire ciblé crée un jeton copie de cet anneau",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.castFrom,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, targets, source }) => {
        const who = targetPlayer(targets[0]);
        const me = source ? state.cards[source.iid] : undefined;
        if (who !== undefined && me) copyTokens(db, state, who, me, 1);
      },
    },
    {
      label: "Un adversaire qui porte l'anneau pioche pendant son tour : tu pioches",
      event: "draw",
      condition: (db, state, me, e) => ringFoe(db, state, me.controller, e.player),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
    {
      label: "Un adversaire qui porte l'anneau gagne des PV pendant son tour : tu en gagnes autant",
      event: "lifeGained",
      condition: (db, state, me, e) => ringFoe(db, state, me.controller, e.player),
      resolve: ({ state, controller, event }) => gainLife(state, controller, event.amount ?? 0),
    },
  ],
});

// ───────────────────────── Kazuul, Kodama, Colossus ─────────────────────────

defineCard("Kazuul, Tyrant of the Cliffs", {
  complete: true,
  triggered: [
    {
      label: "Une créature adverse t'attaque : un Ogre 3/3, sauf si son contrôleur paie {3}",
      event: "attacks",
      condition: (_db, state, me, e) => e.defender === me.controller && !!e.iid && !!state.cards[e.iid] && state.cards[e.iid].controller !== me.controller,
      resolve: ({ state, controller, event }) => {
        const who = event.player ?? state.cards[event.iid!]?.controller;
        if (who === undefined) return;
        if (state.players[who].lost) return void make(state, controller, OGRE, 1);
        askYesNo(state, who, `Kazuul : payer {3} ? Sinon, ${playerName(state, controller)} crée un Ogre 3/3.`, "kyKazuul", { owner: controller });
      },
    },
  ],
});
defineChoice("kyKazuul", (db, state, player, answer, data) => {
  if (answer.yes && autoPay(db, state, player, "{3}")) return void log(state, `${playerName(state, player)} paie {3} (Kazuul).`);
  make(state, data.owner as number, OGRE, 1);
});

const putFromHand = (db: CardDb, state: GameState, player: number, iid: string, tapped = false) => {
  moveCard(state, iid, "battlefield");
  const inst = state.cards[iid];
  if (inst.zone !== "battlefield") return;
  inst.controller = player;
  applyEtbRules(db, state, iid, 0, tapped);
};

defineCard("Kodama of the East Tree", {
  complete: true,
  triggered: [
    {
      label: "Un autre permanent arrive : tu peux mettre de ta main un permanent de valeur inférieure ou égale",
      event: "etb",
      condition: (_db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.controller === me.controller && !c.viaKodama;
      },
      resolve: ({ db, state, controller, event }) => {
        const entered = event.iid ? state.cards[event.iid] : undefined;
        if (!entered) return;
        const max = cardData(db, entered).cmc;
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return !isInstant(c) && !isSorcery(c) && c.cmc <= max;
        });
        choose(state, controller, `Kodama of the East Tree : mettre un permanent de valeur ${max} ou moins ?`, options, 0, 1, "kyKodama");
      },
    },
  ],
});
defineChoice("kyKodama", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !state.players[player].hand.includes(iid)) return;
  putFromHand(db, state, player, iid);
  if (state.cards[iid].zone === "battlefield") state.cards[iid].viaKodama = true;
});

const askColossus = (db: CardDb, state: GameState, player: number) =>
  choose(state, player, "Cultivator Colossus : mettre un terrain engagé (puis piocher et recommencer) ?", state.players[player].hand.filter((i) => isLand(cardData(db, state.cards[i]))), 0, 1, "kyColossus");
const landCount = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((i) => isLand(cardData(db, i))).length;
defineCard("Cultivator Colossus", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de terrains",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => landCount(db, state, me.controller),
      toughness: (db, state, me) => landCount(db, state, me.controller),
    },
  ],
  triggered: [{ label: "Arrivée : mettre des terrains de ta main", event: "etb", condition: self, resolve: ({ db, state, controller }) => askColossus(db, state, controller) }],
});
defineChoice("kyColossus", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !state.players[player].hand.includes(iid)) return;
  putFromHand(db, state, player, iid, true);
  drawCards(state, player, 1);
  askColossus(db, state, player);
});

// ───────────────────────── Sorts de protection et de table ─────────────────────────

const truce = (state: GameState, player: number, gift: boolean) => {
  state.players[player].hexproofTurn = state.turn;
  for (const i of [...state.battlefield]) if (state.cards[i].controller === player) grantUntilEndOfTurn(state, i, "Hexproof", ...(gift ? ["Indestructible"] : []));
};
spell("Dawn's Truce", {
  targets: [],
  summary: "Toi et tes permanents avez la défense talismanique (avec cadeau : un adversaire pioche, et indestructibles).",
  resolve: ({ state, controller }) => truce(state, controller, false),
  alt: [
    {
      key: "gift",
      label: "Avec cadeau (un adversaire pioche ; indestructibles)",
      cost: "{1}{W}",
      instant: true,
      targets: [],
      resolve: ({ state, controller }) => {
        const opps = opponents(state, controller);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Cadeau : quel adversaire pioche une carte ?", modes: opps.map((o) => state.players[o].name), key: "kyGift", data: { opps } });
      },
    },
  ],
});
defineChoice("kyGift", (_db, state, player, answer, data) => {
  const who = (data.opps as number[])[answer.mode ?? 0];
  if (who !== undefined) drawCards(state, who, 1);
  truce(state, player, true);
});

spell("Everybody Lives!", {
  targets: [],
  summary: "Créatures : défense talismanique et indestructible ; joueurs : défense talismanique, ni perte de PV, ni défaite, ni victoire ce tour-ci.",
  resolve: ({ db, state }) => {
    state.livesTurn = state.turn;
    for (const i of [...state.battlefield]) if (isCreature(cardData(db, state.cards[i]))) grantUntilEndOfTurn(state, i, "Hexproof", "Indestructible");
    log(state, "Everybody Lives! : personne ne peut perdre de points de vie, ni perdre ou gagner la partie ce tour-ci.");
  },
});

spell("Constant Mists", {
  targets: [],
  summary: "Prévient toutes les blessures de combat. Rachat : sacrifie un terrain pour le reprendre en main.",
  resolve: ({ state }) => fog(state),
  alt: [
    {
      key: "buyback",
      label: "Rachat — sacrifier un terrain (le sort revient en main)",
      cost: "{1}{G}",
      instant: true,
      targets: [],
      additional: { label: "un terrain à sacrifier", zone: "battlefield", filter: (db, _state, inst) => isLand(cardData(db, inst)) },
      resolve: ({ state, item }) => {
        fog(state);
        if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "hand");
      },
    },
  ],
});

spell("Tangle", {
  targets: [],
  summary: "Prévient les blessures de combat ; les attaquants ne se dégagent pas à leur prochaine étape de dégagement.",
  resolve: ({ state }) => {
    fog(state);
    for (const a of state.combat?.attacks ?? []) {
      const c = alive(state, a.attacker);
      if (c) c.frozen = true;
    }
  },
});

const COMBAT_STEPS = ["beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"];
spell("Merciful Mandate", {
  targets: [],
  summary: "Dégage tes créatures ; en combat, tu peux terminer la phase de combat.",
  resolve: ({ db, state, controller, item }) => {
    for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.tapped = false;
    if (COMBAT_STEPS.includes(state.step)) askYesNo(state, controller, "Merciful Mandate : terminer la phase de combat ?", "kyEndCombat", { spell: item.iid });
  },
});
defineChoice("kyEndCombat", (_db, state, _player, answer, data) => {
  if (!answer.yes) return;
  // « Terminer la phase de combat » : les sorts et capacités de la pile (ce sort compris) sont exilés, le combat s'arrête.
  for (const s of [...state.stack]) if (s.iid && !s.ability && state.cards[s.iid]?.zone === "stack") moveCard(state, s.iid, "exile");
  state.stack = [];
  const me = data.spell as string | undefined;
  if (me && state.cards[me] && state.cards[me].zone !== "exile") moveCard(state, me, "exile");
  state.combat = null;
  state.step = "endCombat";
  state.passes = 0;
  log(state, "La phase de combat se termine.");
});

spell("Decimate", {
  targets: [
    { kind: "artifact", label: "Cible : un artefact" },
    { kind: "creature", label: "Cible : une créature" },
    { kind: "enchantment", label: "Cible : un enchantement" },
    { kind: "land", label: "Cible : un terrain" },
  ],
  summary: "Détruit un artefact, une créature, un enchantement et un terrain ciblés.",
  resolve: ({ db, state, targets }) => {
    for (const t of targets) {
      const iid = targetCard(t);
      if (iid) destroy(state, db, iid);
    }
  },
});

spell("Supreme Verdict", {
  targets: [],
  summary: "Ne peut pas être contrecarré. Détruit toutes les créatures.",
  resolve: ({ db, state }) => {
    for (const i of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])))) destroy(state, db, i);
  },
});

defineCard("Mana Breach", {
  complete: true,
  triggered: [
    {
      label: "Un joueur lance un sort : il renvoie un de ses terrains dans sa main",
      event: "cast",
      condition: () => true,
      resolve: ({ db, state, event }) => {
        const who = event.player;
        if (who === undefined) return;
        const lands = battlefieldOf(state, who).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
        choose(state, who, "Mana Breach : renvoie un de tes terrains dans ta main.", lands, 1, 1, "kyBreach");
      },
    },
  ],
});
defineChoice("kyBreach", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  log(state, `${playerName(state, player)} renvoie ${state.cards[iid].name} dans sa main (Mana Breach).`);
  moveCard(state, iid, "hand");
});

// Promise of Loyalty : chaque joueur choisit, dans l'ordre du tour, puis tous les sacrifices ont lieu ensemble.
function askLoyalty(db: CardDb, state: GameState, caster: number, order: number[], kept: string[]) {
  const [player, ...rest] = order;
  if (player === undefined) {
    for (const i of kept) {
      const c = alive(state, i);
      if (!c) continue;
      c.counters.vow = (c.counters.vow ?? 0) + 1;
      c.vowTo = [...(c.vowTo ?? []), caster];
    }
    for (const i of state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && !kept.includes(i))) sacrifice(state, i);
    return;
  }
  const mine = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
  if (!mine.length) return askLoyalty(db, state, caster, rest, kept);
  choose(state, player, "Promise of Loyalty : la créature que tu gardes (les autres sont sacrifiées).", mine, 1, 1, "kyLoyalty", { caster, rest, kept });
}
spell("Promise of Loyalty", {
  targets: [],
  summary: "Chaque joueur garde une créature avec un marqueur serment (elle ne peut pas t'attaquer) et sacrifie les autres.",
  resolve: ({ db, state, controller }) => askLoyalty(db, state, controller, living(state, state.activePlayer), []),
});
defineChoice("kyLoyalty", (db, state, _player, answer, data) => {
  askLoyalty(db, state, data.caster as number, data.rest as number[], [...(data.kept as string[]), ...(answer.iids ?? []).slice(0, 1)]);
});

// ───────────────────────── Contre-contresorts et Brazen Bluff ─────────────────────────

spell("Overmaster", {
  targets: [],
  summary: "Le prochain éphémère ou rituel lancé ce tour ne peut pas être contrecarré. Pioche une carte.",
  resolve: ({ state, controller }) => {
    state.players[controller].nextUncounterable = { turn: state.turn, any: false };
    drawCards(state, controller, 1);
  },
});

defineCard("Mistrise Village", {
  complete: true,
  activated: [
    {
      label: "{U}, {T} : le prochain sort que tu lances ce tour ne peut pas être contrecarré",
      cost: { mana: "{U}", tap: true },
      resolve: ({ state, controller }) => void (state.players[controller].nextUncounterable = { turn: state.turn, any: true }),
    },
  ],
});

spell("Brazen Bluff", {
  targets: [{ kind: "spell", label: "Cible : un sort non-créature d'un adversaire", where: (state, db, iid, source) => !isCreature(cardData(db, state.cards[iid])) && (!source || state.cards[iid].controller !== state.cards[source]?.controller) }],
  summary: "Le contrôleur du sort ciblé peut l'exiler ; sinon tu lances gratuitement un sort non-créature de ta main.",
  resolve: ({ state, controller, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (!item?.iid || item.controller === controller) return;
    askYesNo(state, item.controller, `Brazen Bluff : exiler ${item.name} ? Sinon, ${playerName(state, controller)} lance un sort non-créature gratuitement.`, "kyBluff", { item: item.id, caster: controller });
  },
});
defineChoice("kyBluff", (db, state, _player, answer, data) => {
  const caster = data.caster as number;
  const item = state.stack.find((s: StackItem) => s.id === data.item);
  if (answer.yes && item?.iid && state.cards[item.iid]?.zone === "stack") {
    state.stack = state.stack.filter((s) => s !== item);
    moveCard(state, item.iid, "exile");
    log(state, `${item.name} est exilé (Brazen Bluff).`);
    return;
  }
  const options = state.players[caster].hand.filter((i) => {
    const c = cardData(db, state.cards[i]);
    return !isLand(c) && !isCreature(c);
  });
  choose(state, caster, "Brazen Bluff : lancer un sort non-créature sans payer son coût ?", options, 0, 1, "kyBluffCast");
});
defineChoice("kyBluffCast", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.players[player].hand.includes(iid)) castWithoutPaying(db, state, player, iid);
});

// ───────────────────────── Jace et Field of Ruin ─────────────────────────

defineCard("Jace, Wielder of Mysteries", {
  complete: true, // piocher dans une bibliothèque vide fait gagner : ops.ts (drawCards)
  activated: [
    {
      label: "+1 : un joueur ciblé meule deux cartes ; tu pioches une carte",
      cost: { loyalty: 1 },
      targets: [PLAYER],
      resolve: ({ state, controller, targets }) => {
        const who = targetPlayer(targets[0]);
        if (who !== undefined) mill(state, who, 2);
        drawCards(state, controller, 1);
      },
    },
    {
      label: "−8 : pioche sept cartes ; si ta bibliothèque est vide, tu gagnes",
      cost: { loyalty: -8 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 7);
        if (!state.players[controller].library.length && !state.players[controller].lost) winGame(state, controller, "Jace, Wielder of Mysteries");
      },
    },
  ],
});

defineCard("Field of Ruin", {
  complete: true,
  activated: [
    {
      label: "{2}, {T}, sacrifier : détruire un terrain non base adverse ; chacun cherche un terrain de base",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "nonbasicLandOpponent", label: "Cible : un terrain non base d'un adversaire" }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid) destroy(state, db, iid);
        for (const p of living(state, controller))
          searchLibrary(db, state, p, (c) => c.typeLine.includes("Basic") && isLand(c), { to: "battlefield", prompt: "Field of Ruin : cherche un terrain de base" });
      },
    },
  ],
});

defineCard("Amulet of Vigor", {
  complete: true,
  triggered: [
    {
      label: "Un permanent que tu contrôles arrive engagé : le dégager",
      event: "etb",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && state.cards[e.iid].tapped,
      resolve: ({ state, event }) => {
        const c = alive(state, event.iid);
        if (c) c.tapped = false;
      },
    },
  ],
});
