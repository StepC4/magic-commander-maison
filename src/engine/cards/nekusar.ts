// Cartes du deck Nekusar (bracket 3, Archidekt) : roues, pioches punies et défausses punies.
// Modifications communes pour ce deck : ops.ts (événement draw : firstInDrawStep ; CardInstance.encoded effacé au changement
// de zone), events.ts (chiffrement), game/turns.ts (marqueurs de radiation en première phase principale),
// cards/lib/actions.ts (proliférer compte la radiation), ai/candidates.ts (Final Fortune).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isEnchantment, isLand, isArtifact } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, opponents, playerName, shuffle, createToken, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState } from "../types.ts";
import { amassOrcs, castCardCopy, choose, modalSpell, onHost, orderCards, self, spell, targetCard } from "./lib/index.ts";

const alivePlayers = (state: GameState) => state.players.filter((p) => !p.lost);

/** Toute la main au cimetière ; renvoie le nombre de cartes défaussées. */
function discardHand(state: GameState, player: number): number {
  const hand = [...state.players[player].hand];
  for (const iid of hand) moveCard(state, iid, "graveyard");
  if (hand.length) log(state, `${playerName(state, player)} défausse sa main (${hand.length} carte(s)).`);
  return hand.length;
}

/** La main mélangée dans la bibliothèque, puis autant de cartes piochées. */
function shuffleHandDraw(state: GameState, player: number) {
  const p = state.players[player];
  const hand = [...p.hand];
  for (const iid of hand) moveCard(state, iid, "library");
  shuffle(state, p.library);
  log(state, `${p.name} mélange sa main (${hand.length} carte(s)) dans sa bibliothèque.`);
  drawCards(state, player, hand.length);
}

/** « Cette carte a été défaussée » : de la main au cimetière, ou en exil par la folie. */
const isDiscard = (state: GameState, e: { kind: string; iid?: string; from?: string }) =>
  e.from === "hand" && !!e.iid && (e.kind === "toGraveyard" || (e.kind === "exiled" && !!state.cards[e.iid]?.madness));
const opponentDiscard = (label: string, matches: (db: CardDb, c: CardInstance, state: GameState) => boolean, resolve: TriggeredAbility["resolve"]): TriggeredAbility[] =>
  (["toGraveyard", "exiled"] as const).map((event) => ({
    label,
    event,
    condition: (db, state, me, e) => isDiscard(state, e) && e.player !== undefined && isOpponent(state, me.controller, e.player) && matches(db, state.cards[e.iid!], state),
    resolve,
  }));

const opponentDraws: TriggeredAbility["condition"] = (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player);

// ───────────────────────── Roues ─────────────────────────

spell("Burning Inquiry", {
  targets: [],
  summary: "Chaque joueur pioche trois cartes puis défausse trois cartes au hasard.",
  resolve: ({ state }) => {
    for (const p of alivePlayers(state)) drawCards(state, p.id, 3);
    for (const p of alivePlayers(state)) {
      for (let k = 0; k < 3 && p.hand.length; k++) {
        const pick = [...p.hand];
        shuffle(state, pick);
        log(state, `${p.name} défausse ${state.cards[pick[0]].name} au hasard.`);
        moveCard(state, pick[0], "graveyard");
      }
    }
  },
});

spell("Dark Deal", {
  targets: [],
  summary: "Chaque joueur défausse sa main puis pioche autant de cartes moins une.",
  resolve: ({ state }) => {
    const counts = alivePlayers(state).map((p) => [p.id, discardHand(state, p.id)] as const);
    for (const [id, n] of counts) drawCards(state, id, Math.max(0, n - 1));
  },
});

spell("Winds of Change", {
  targets: [],
  summary: "Chaque joueur mélange sa main dans sa bibliothèque et pioche autant.",
  resolve: ({ state }) => {
    for (const p of alivePlayers(state)) shuffleHandDraw(state, p.id);
  },
});

spell("Molten Psyche", {
  targets: [],
  summary: "Chaque joueur mélange sa main et pioche autant ; avec trois artefacts, blessures à chaque adversaire selon ses cartes piochées ce tour.",
  resolve: ({ db, state, controller, source }) => {
    for (const p of alivePlayers(state)) shuffleHandDraw(state, p.id);
    if (battlefieldOf(state, controller).filter((c) => isArtifact(cardData(db, c))).length >= 3)
      for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, state.players[o].drawnThisTurn ?? 0);
  },
});

spell("Wheel and Deal", {
  targets: [],
  summary: "Des adversaires au choix défaussent leur main et piochent sept cartes ; puis tu pioches une carte.",
  resolve: ({ state, controller }) => askWheel(state, controller, opponents(state, controller), []),
});
function askWheel(state: GameState, me: number, left: number[], chosen: number[]) {
  const [next, ...rest] = left;
  if (next === undefined) {
    for (const o of chosen) discardHand(state, o);
    for (const o of chosen) drawCards(state, o, 7);
    drawCards(state, me, 1);
    return;
  }
  ask(state, { kind: "yesNo", player: me, prompt: `Wheel and Deal : ${playerName(state, next)} défausse sa main et pioche sept cartes ?`, key: "nekWheel", data: { next, rest, chosen } });
}
defineChoice("nekWheel", (_db, state, player, answer, data) => {
  askWheel(state, player, data.rest as number[], [...(data.chosen as number[]), ...(answer.yes ? [data.next as number] : [])]);
});

const whirlpool: TriggeredAbility = {
  label: "Arrive : mélange ta main dans ta bibliothèque, puis pioche autant",
  event: "etb",
  condition: self,
  resolve: ({ state, controller }) => shuffleHandDraw(state, controller),
};
defineCard("Whirlpool Warrior", {
  complete: true,
  triggered: [whirlpool],
  activated: [
    {
      label: "{R}, sacrifier : chaque joueur mélange sa main et pioche autant",
      cost: { mana: "{R}", sacrificeSelf: true },
      zone: "battlefield",
      targets: [],
      resolve: ({ state }) => {
        for (const p of alivePlayers(state)) shuffleHandDraw(state, p.id);
      },
    },
  ],
});

// Chiffrement : après la résolution, la carte peut être exilée « encodée » sur une de nos créatures.
spell("Whispering Madness", {
  targets: [],
  summary: "Chaque joueur défausse sa main puis pioche autant que la plus grosse défausse. Chiffrement.",
  resolve: ({ db, state, controller, item }) => {
    const counts = alivePlayers(state).map((p) => discardHand(state, p.id));
    const n = Math.max(0, ...counts);
    for (const p of alivePlayers(state)) drawCards(state, p.id, n);
    const card = item.iid ? state.cards[item.iid] : undefined;
    if (!card || card.isToken) return;
    const mine = battlefieldOf(state, controller).filter((c) => isCreature(cardData(db, c))).map((c) => c.iid);
    choose(state, controller, "Chiffrement : encoder Whispering Madness sur quelle créature ? (aucune = cimetière)", mine, 0, 1, "nekCipher", { card: card.iid });
  },
});
defineChoice("nekCipher", (_db, state, player, answer, data) => {
  const creature = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  const card = state.cards[data.card as string];
  if (!creature || creature.zone !== "battlefield" || !card || (card.zone !== "graveyard" && card.zone !== "stack")) return;
  moveCard(state, card.iid, "exile");
  (creature.encoded ??= []).push(card.iid);
  log(state, `${playerName(state, player)} encode ${card.name} sur ${creature.name}.`);
});
defineKeywordAbility("cipherCast", {
  label: "Chiffrement : lancer une copie de la carte encodée",
  event: "combatDamagePlayer",
  condition: () => false,
  resolve: ({ state, controller, source }) => {
    for (const iid of source?.encoded ?? []) {
      if (state.cards[iid]?.zone !== "exile") continue;
      ask(state, { kind: "yesNo", player: controller, prompt: `Chiffrement : lancer une copie de ${state.cards[iid].name} sans payer son coût ?`, key: "nekCipherCast", data: { name: state.cards[iid].name } });
    }
  },
});
defineChoice("nekCipherCast", (db, state, player, answer, data) => {
  if (answer.yes) castCardCopy(db, state, player, data.name as string);
});

// ───────────────────────── Sorts ─────────────────────────

const PLAYER_OR_PW: TargetSpec = { kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" };
const NONBASIC_LAND: TargetSpec = {
  kind: "land",
  label: "Cible : un terrain non de base",
  where: (state, db, iid) => !/\bBasic\b/.test(cardData(db, state.cards[iid]).typeLine),
};
spell("Incendiary Command", modalSpell({
  cost: "{3}{R}{R}",
  pick: 2,
  summary: "Choisis deux : 4 blessures à un joueur ou planeswalker ; 2 blessures à chaque créature ; détruire un terrain non de base ; chacun défausse sa main et repioche autant.",
  modes: [
    { name: "4 blessures à un joueur ou planeswalker", targets: [PLAYER_OR_PW], run: ({ db, state, source }, t) => void (t[0] && dealDamage(state, db, source ?? null, t[0], 4)) },
    {
      name: "2 blessures à chaque créature",
      targets: [],
      run: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) if (isCreature(cardData(db, state.cards[iid]))) dealDamage(state, db, source ?? null, { kind: "card", iid }, 2);
      },
    },
    { name: "Détruire un terrain non de base", targets: [NONBASIC_LAND], run: ({ db, state }, t) => { const iid = targetCard(t[0]); if (iid && state.cards[iid]?.zone === "battlefield") destroy(state, db, iid); } },
    {
      name: "Chaque joueur défausse sa main puis repioche autant",
      targets: [],
      run: ({ state }) => {
        const counts = alivePlayers(state).map((p) => [p.id, discardHand(state, p.id)] as const);
        for (const [id, n] of counts) drawCards(state, id, n);
      },
    },
  ],
}));

spell("Withering Torment", {
  targets: [{ kind: "permanent", label: "Cible : une créature ou un enchantement", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) || isEnchantment(cardData(db, state.cards[iid])) }],
  summary: "Détruit une créature ou un enchantement ; tu perds 2 PV.",
  resolve: ({ db, state, controller, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid || state.cards[iid]?.zone !== "battlefield") return;
    destroy(state, db, iid);
    loseLife(state, controller, 2);
  },
});

spell("Final Fortune", {
  targets: [],
  summary: "Un tour supplémentaire ; à son étape de fin, tu perds la partie.",
  resolve: ({ state, controller }) => {
    (state.extraTurns ??= []).unshift(controller);
    (state.delayed ??= []).push({ key: "nekFortune", controller, data: { turn: state.turn } });
    log(state, `${playerName(state, controller)} jouera un tour supplémentaire… et perdra la partie à sa fin.`);
  },
});
defineChoice("nekFortune", (_db, state, controller, _a, data) => {
  // Pas encore l'étape de fin du tour supplémentaire : on attend la suivante.
  if (state.turn <= (data.turn as number) || state.activePlayer !== controller) {
    (state.delayed ??= []).push({ key: "nekFortune", controller, data });
    return;
  }
  state.players[controller].lostReason = "Final Fortune : le tour supplémentaire est fini";
});

// ───────────────────────── Auras ─────────────────────────

const drawOnHostDamage: TriggeredAbility = {
  label: "La créature enchantée blesse un adversaire : tu peux piocher",
  event: "damage",
  condition: (_db, state, me, e) => !!me.attachedTo && e.iid === me.attachedTo && e.player !== undefined && isOpponent(state, me.controller, e.player),
  resolve: ({ state, controller }) => ask(state, { kind: "yesNo", player: controller, prompt: "Piocher une carte ?", key: "nekMayDraw", data: {} }),
};
defineChoice("nekMayDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});
defineCard("Curiosity", { complete: true, triggered: [drawOnHostDamage] });
defineCard("Ophidian Eye", { complete: true, triggered: [drawOnHostDamage] });
defineCard("Phyresis", { complete: true, statics: [{ label: "La créature enchantée a l'infection", appliesTo: onHost, keywords: ["Infect"] }] });

// ───────────────────────── Créatures ─────────────────────────

defineCard("Sheoldred, the Apocalypse", {
  complete: true,
  triggered: [
    { label: "Tu pioches : tu gagnes 2 PV", event: "draw", condition: (_db, _s, me, e) => e.player === me.controller, resolve: ({ state, controller }) => gainLife(state, controller, 2) },
    { label: "Un adversaire pioche : il perd 2 PV", event: "draw", condition: opponentDraws, resolve: ({ state, event }) => loseLife(state, event.player!, 2) },
  ],
});

defineCard("Niv-Mizzet, Visionary", {
  complete: true, // « pas de taille maximale de main » est lu au nettoyage
  triggered: [
    {
      label: "Blessures non-combat à un adversaire : pioche autant de cartes",
      event: "damage",
      condition: (_db, state, me, e) => !e.combat && e.controller === me.controller && e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ state, controller, event }) => void drawCards(state, controller, event.amount ?? 0),
    },
  ],
});

const bowResolve: TriggeredAbility["resolve"] = ({ db, state, controller, source, targets }) => {
  if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
  amassOrcs(db, state, controller, 1);
};
const ANY: TargetSpec = { kind: "any", label: "Cible : 1 blessure à n'importe quelle cible" };
defineCard("Orcish Bowmasters", {
  complete: true,
  triggered: [
    { label: "Arrive : 1 blessure, puis amasser des Orcs 1", event: "etb", condition: self, targets: [ANY], resolve: bowResolve },
    {
      label: "Un adversaire pioche (hors première carte de son étape de pioche) : 1 blessure, puis amasser",
      event: "draw",
      condition: (db, state, me, e) => opponentDraws(db, state, me, e) && !e.firstInDrawStep,
      targets: [ANY],
      resolve: bowResolve,
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Underworld Dreams", {
  complete: true,
  triggered: [{ label: "Un adversaire pioche : 1 blessure", event: "draw", condition: opponentDraws, resolve: ({ db, state, source, event }) => dealDamage(state, db, source ?? null, { kind: "player", player: event.player! }, 1) }],
});

defineCard("Spiteful Visions", {
  complete: true,
  triggered: [
    {
      label: "Étape de pioche : le joueur actif pioche une carte de plus",
      event: "drawStep",
      condition: () => true,
      resolve: ({ state, event }) => void (state.players[event.player!] && drawCards(state, event.player!, 1)),
    },
    { label: "Un joueur pioche : 1 blessure", event: "draw", condition: () => true, resolve: ({ db, state, source, event }) => dealDamage(state, db, source ?? null, { kind: "player", player: event.player! }, 1) },
  ],
});

defineCard("Teferi's Puzzle Box", {
  complete: true,
  triggered: [
    {
      label: "Étape de pioche : la main va sous la bibliothèque, puis on en pioche autant",
      event: "drawStep",
      condition: () => true,
      resolve: ({ state, event }) => {
        const who = event.player!;
        const hand = [...state.players[who].hand];
        if (!hand.length) return;
        for (const iid of hand) moveCard(state, iid, "library");
        orderCards(state, who, hand, "bottom", { draw: hand.length });
      },
    },
  ],
});

defineCard("Liliana's Caress", {
  complete: true,
  triggered: opponentDiscard("Un adversaire défausse : il perd 2 PV", () => true, ({ state, event }) => loseLife(state, event.player!, 2)),
});

defineCard("Geth's Grimoire", {
  complete: true,
  triggered: opponentDiscard("Un adversaire défausse : tu peux piocher", () => true, ({ state, controller }) =>
    ask(state, { kind: "yesNo", player: controller, prompt: "Geth's Grimoire : piocher une carte ?", key: "nekMayDraw", data: {} })),
});

const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
defineCard("Waste Not", {
  complete: true,
  triggered: [
    ...opponentDiscard("Carte de créature défaussée : un Zombie 2/2", (db, c) => isCreature(cardData(db, c)), ({ state, controller }) => void createToken(state, controller, ZOMBIE, 1)),
    ...opponentDiscard("Terrain défaussé : ajoute {B}{B}", (db, c) => isLand(cardData(db, c)), ({ state, controller }) => {
      state.players[controller].manaPool.B += 2;
    }),
    ...opponentDiscard("Ni créature ni terrain : pioche une carte", (db, c) => !isCreature(cardData(db, c)) && !isLand(cardData(db, c)), ({ state, controller }) => void drawCards(state, controller, 1)),
  ],
});

defineCard("Struggle for Project Purity", {
  complete: true,
  triggered: [
    {
      label: "En arrivant : Fraternité ou Enclave",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Struggle for Project Purity : Fraternité (chaque adversaire pioche, puis tu pioches autant à ton entretien) ou Enclave (radiation pour qui t'attaque) ?", modes: ["Brotherhood", "Enclave"], key: "nekSide", data: { iid: source?.iid } }),
    },
    {
      label: "Fraternité : chaque adversaire pioche, tu pioches autant",
      event: "upkeep",
      condition: (_db, _s, me, e) => me.chosenType === "Brotherhood" && e.player === me.controller,
      resolve: ({ state, controller }) => {
        let n = 0;
        for (const o of opponents(state, controller)) {
          const before = state.players[o].drawnThisTurn ?? 0;
          drawCards(state, o, 1);
          n += (state.players[o].drawnThisTurn ?? 0) - before;
        }
        drawCards(state, controller, n);
      },
    },
    {
      label: "Enclave : l'attaquant reçoit deux marqueurs de radiation par créature",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => me.chosenType === "Enclave" && e.player !== me.controller && (state.combat?.attacks ?? []).some((a) => a.defender === me.controller && !a.planeswalker),
      resolve: ({ state, controller, event }) => {
        const n = (state.combat?.attacks ?? []).filter((a) => a.defender === controller && !a.planeswalker && state.cards[a.attacker]?.controller === event.player).length;
        const p = state.players[event.player!];
        p.rad = (p.rad ?? 0) + 2 * n;
        log(state, `${p.name} reçoit ${2 * n} marqueur(s) de radiation.`);
      },
    },
  ],
});
defineChoice("nekSide", (_db, state, _p, answer, data) => {
  const inst = data.iid ? state.cards[data.iid as string] : undefined;
  if (inst) inst.chosenType = answer.mode === 1 ? "Enclave" : "Brotherhood";
});
