// Deck Wonderland (mono-rouge chaos), groupe B : Etali, Dance with Calamity, Call Forth the Tempest, Ensnared by the Mara,
// Guff Rewrites History, Seize the Spotlight.
// Moteur : Player.castMv (valeur de mana totale des sorts lancés ce tour, game/stack.ts) pour Call Forth the Tempest.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isEnchantment, isLand } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { askYesNo, castWithoutPaying } from "../game.ts";
import { dealDamage, drawCards, livingPlayers, log, moveCard, opponents, playerName, shuffle } from "../ops.ts";
import { castSpell } from "../game/stack.ts";
import { isValidTarget, type TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { choose, createTreasures, self, spell, targetOptions } from "./lib/index.ts";

/** Mélange les cartes et les met au-dessous de la bibliothèque de leur propriétaire, dans un ordre aléatoire. */
function bottomRandom(state: GameState, iids: string[]) {
  const rest = iids.filter((i) => state.cards[i]?.zone === "exile");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
}

/** Exile le dessus de la bibliothèque jusqu'à une carte non-terrain ; renvoie cette carte et les autres cartes exilées. */
function exileUntilNonland(db: CardDb, state: GameState, player: number): { hit: string | null; rest: string[] } {
  const lib = state.players[player].library;
  const rest: string[] = [];
  while (lib.length) {
    const iid = lib[0];
    moveCard(state, iid, "exile");
    if (!isLand(cardData(db, state.cards[iid]))) {
      log(state, `${playerName(state, player)} exile ${state.cards[iid].name}.`);
      return { hit: iid, rest };
    }
    rest.push(iid);
  }
  return { hit: null, rest };
}

const nonlands = (db: CardDb, state: GameState, iids: string[]) => iids.filter((i) => state.cards[i]?.zone === "exile" && !isLand(cardData(db, state.cards[i])));

/** « Vous pouvez lancer autant de sorts que vous voulez parmi ces cartes sans payer leur coût. » */
function castAnyFrom(db: CardDb, state: GameState, player: number, iids: string[], label: string) {
  const options = nonlands(db, state, iids);
  if (!options.length) return;
  choose(state, player, `${label} : lancer autant de sorts que tu veux parmi ces cartes sans payer leur coût (aucun = non).`, options, 0, options.length, "waCastAny");
}
defineChoice("waCastAny", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "exile") castWithoutPaying(db, state, player, iid);
});

// ───────────────────────── Etali, Primal Storm ─────────────────────────

defineCard("Etali, Primal Storm", {
  complete: true,
  triggered: [
    {
      label: "Attaque : exile le dessus de chaque bibliothèque, lance gratuitement autant de sorts que tu veux parmi ces cartes",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const exiled: string[] = [];
        for (const p of livingPlayers(state)) {
          const top = state.players[p.id].library[0];
          if (!top) continue;
          moveCard(state, top, "exile");
          exiled.push(top);
          log(state, `Etali exile ${state.cards[top].name} (bibliothèque de ${p.name}).`);
        }
        castAnyFrom(db, state, controller, exiled, "Etali");
      },
    },
  ],
});

// ───────────────────────── Dance with Calamity ─────────────────────────

const mvOf = (db: CardDb, state: GameState, iids: string[]) => iids.reduce((n, i) => n + cardData(db, state.cards[i]).cmc, 0);

function danceStep(db: CardDb, state: GameState, player: number, exiled: string[]) {
  const total = mvOf(db, state, exiled);
  if (!state.players[player].library.length || total > 13) return danceEnd(db, state, player, exiled);
  askYesNo(state, player, `Dance with Calamity : exiler la carte du dessus de ta bibliothèque ? (déjà ${exiled.length} carte(s), valeur totale ${total})`, "waDance", { exiled, total });
}
function danceEnd(db: CardDb, state: GameState, player: number, exiled: string[]) {
  const total = mvOf(db, state, exiled);
  log(state, `Dance with Calamity : ${exiled.length} carte(s) exilée(s), valeur de mana totale ${total}.`);
  if (total > 13) return;
  castAnyFrom(db, state, player, exiled, "Dance with Calamity");
}
defineChoice("waDance", (db, state, player, answer, data) => {
  const exiled = [...(data.exiled as string[])];
  const top = state.players[player].library[0];
  if (!answer.yes || !top) return danceEnd(db, state, player, exiled);
  moveCard(state, top, "exile");
  exiled.push(top);
  log(state, `${playerName(state, player)} exile ${state.cards[top].name} (valeur ${cardData(db, state.cards[top]).cmc}).`);
  danceStep(db, state, player, exiled);
});

spell("Dance with Calamity", {
  targets: [],
  summary: "Mélange ta bibliothèque, puis exile autant de fois que tu veux la carte du dessus ; si la valeur totale est de 13 ou moins, lance gratuitement autant de sorts que tu veux parmi elles.",
  resolve: ({ db, state, controller }) => {
    shuffle(state, state.players[controller].library);
    log(state, `${playerName(state, controller)} mélange sa bibliothèque.`);
    danceStep(db, state, controller, []);
  },
});

// ───────────────────────── Call Forth the Tempest ─────────────────────────

spell("Call Forth the Tempest", {
  targets: [],
  summary: "Cascade, cascade. Inflige à chaque créature de tes adversaires des blessures égales à la valeur de mana totale des autres sorts que tu as lancés ce tour-ci.",
  resolve: ({ db, state, controller, item }) => {
    const cast = state.players[controller].castMv;
    let total = cast?.turn === state.turn ? cast.total : 0;
    const own = !item.copy && item.iid ? state.cards[item.iid] : undefined;
    if (own) total -= cardData(db, own).cmc;
    log(state, `Call Forth the Tempest : ${total} blessure(s) à chaque créature adverse.`);
    if (total <= 0) return;
    const source = item.iid ? state.cards[item.iid] : null;
    for (const p of opponents(state, controller))
      for (const c of battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)))) dealDamage(state, db, source, { kind: "card", iid: c.iid }, total);
  },
});

// ───────────────────────── Ensnared by the Mara ─────────────────────────

function maraNext(state: GameState, controller: number, src: string, rest: number[]) {
  if (!rest.length) return;
  const [opp, ...others] = rest;
  ask(state, {
    kind: "chooseMode",
    player: opp,
    prompt: `Ensnared by the Mara (choix vilain) : ${playerName(state, controller)} lancera une carte de ta bibliothèque, ou tu subis des blessures ?`,
    modes: [
      `Exiler des cartes jusqu'à une carte non-terrain : ${playerName(state, controller)} peut la lancer sans payer son coût`,
      "Exiler les quatre cartes du dessus de ma bibliothèque et subir autant de blessures que leur valeur de mana totale",
    ],
    key: "waMara",
    data: { controller, src, opp, rest: others },
  });
}
defineChoice("waMara", (db, state, _player, answer, data) => {
  const controller = data.controller as number;
  const opp = data.opp as number;
  const rest = data.rest as number[];
  const src = data.src as string;
  if ((answer.mode ?? 0) === 0) {
    const { hit, rest: others } = exileUntilNonland(db, state, opp);
    bottomRandom(state, others);
    if (hit) return void askYesNo(state, controller, `Ensnared by the Mara : lancer ${state.cards[hit].name} sans payer son coût ?`, "waMaraCast", { iid: hit, controller, src, rest });
  } else {
    const top = state.players[opp].library.slice(0, 4);
    for (const i of top) moveCard(state, i, "exile");
    const total = mvOf(db, state, top);
    log(state, `${playerName(state, opp)} exile ${top.map((i) => state.cards[i].name).join(", ") || "rien"} : ${total} blessure(s).`);
    dealDamage(state, db, state.cards[src] ?? null, { kind: "player", player: opp }, total);
  }
  maraNext(state, controller, src, rest);
});
defineChoice("waMaraCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "exile") castWithoutPaying(db, state, player, iid);
  maraNext(state, data.controller as number, data.src as string, data.rest as number[]);
});

spell("Ensnared by the Mara", {
  targets: [],
  summary: "Chaque adversaire fait un choix vilain : exiler jusqu'à une carte non-terrain (tu peux la lancer gratuitement), ou exiler quatre cartes et subir leur valeur de mana en blessures.",
  resolve: ({ state, controller, item }) => maraNext(state, controller, item.iid ?? "", opponents(state, controller)),
});

// ───────────────────────── Guff Rewrites History ─────────────────────────

// « Pour chaque joueur, choisissez un permanent non-terrain et non-enchantement ciblé que ce joueur contrôle » :
// les cibles sont choisies au lancement (avant de payer), un joueur après l'autre ; le ward et l'hexproof s'appliquent.
const GUFF_TARGET: TargetSpec = { kind: "nonlandPermanent", label: "Cible : un permanent non-terrain et non-enchantement", where: (s, d, iid) => !isEnchantment(cardData(d, s.cards[iid])) };

function guffNext(db: CardDb, state: GameState, controller: number, iid: string, players: number[], picks: string[]) {
  while (players.length) {
    const [p, ...rest] = players;
    const options = targetOptions(db, state, GUFF_TARGET, controller, iid).filter((i) => state.cards[i].controller === p);
    if (options.length) return choose(state, controller, `Guff Rewrites History : choisis pour cible un permanent non-terrain et non-enchantement de ${playerName(state, p)}.`, options, 1, 1, "waGuff", { iid, players: rest, picks, precast: true });
    players = rest;
  }
  const targets: Target[] = picks.map((i) => ({ kind: "card", iid: i }));
  state.castPlan = { iid, targets, data: {} };
  try {
    castSpell(db, state, controller, iid, 0, []);
  } finally {
    delete state.castPlan;
  }
}
defineChoice("waGuff", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!["hand", "command", "graveyard", "exile"].includes(state.cards[iid]?.zone ?? "")) return;
  const pick = answer.iids?.[0];
  guffNext(db, state, player, iid, data.players as number[], pick ? [...(data.picks as string[]), pick] : (data.picks as string[]));
});
function guffFinish(db: CardDb, state: GameState, picks: string[]) {
  const controllers: number[] = [];
  for (const iid of picks) {
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") continue;
    if (!controllers.includes(inst.controller)) controllers.push(inst.controller);
    const owner = inst.owner;
    log(state, `${inst.name} est mélangé dans la bibliothèque de ${playerName(state, owner)}.`);
    moveCard(state, iid, "library");
    shuffle(state, state.players[owner].library);
  }
  for (const p of controllers) {
    const { hit, rest } = exileUntilNonland(db, state, p);
    bottomRandom(state, rest);
    if (hit) askYesNo(state, p, `Guff Rewrites History : lancer ${state.cards[hit].name} sans payer son coût ?`, "waGuffCast", { iid: hit });
  }
}
defineChoice("waGuffCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (answer.yes && state.cards[iid]?.zone === "exile") castWithoutPaying(db, state, player, iid);
});

spell("Guff Rewrites History", {
  targets: [],
  anyTargets: GUFF_TARGET,
  askTargets: (db, state, player, inst) => {
    const order = livingPlayers(state).map((p) => p.id);
    const from = Math.max(0, order.indexOf(player));
    if (!targetOptions(db, state, GUFF_TARGET, player, inst.iid).length) return false; // aucune cible possible : lancé sans cible
    guffNext(db, state, player, inst.iid, [...order.slice(from), ...order.slice(0, from)], []);
    return true;
  },
  checkTargets: (_db, state, targets) => {
    const who = targets.map((t) => (t.kind === "card" ? state.cards[t.iid]?.controller : undefined));
    return new Set(who).size === who.length ? null : "Un seul permanent ciblé par joueur.";
  },
  summary: "Pour chaque joueur, cible un permanent non-terrain et non-enchantement qu'il contrôle (cibles choisies au lancement) : leurs propriétaires les mélangent dans leur bibliothèque, puis leurs contrôleurs exilent jusqu'à une carte non-terrain et peuvent la lancer gratuitement.",
  resolve: ({ db, state, controller, item }) => {
    // Seules les cibles encore légales sont mélangées ; aucune cible légale : le sort est contrecarré.
    const picks = item.targets.filter((t) => t.kind === "card" && isValidTarget(state, db, GUFF_TARGET, t, controller, item.iid)).map((t) => (t as { iid: string }).iid);
    if (item.targets.length && !picks.length) {
      log(state, "Guff Rewrites History : aucune de ses cibles n'est encore valide.");
      return;
    }
    guffFinish(db, state, picks);
  },
});

// ───────────────────────── Seize the Spotlight ─────────────────────────

function seizeNext(db: CardDb, state: GameState, controller: number, rest: number[], fame: number[], fortune: number) {
  if (rest.length) {
    const [opp, ...others] = rest;
    return ask(state, {
      kind: "chooseMode",
      player: opp,
      prompt: `Seize the Spotlight : ${playerName(state, controller)} prend le contrôle d'une de tes créatures (gloire), ou pioche une carte et crée un Trésor (fortune) ?`,
      modes: ["Gloire : l'adversaire prend le contrôle d'une de mes créatures jusqu'à la fin du tour", "Fortune : l'adversaire pioche une carte et crée un Trésor"],
      key: "waSeize",
      data: { controller, opp, rest: others, fame, fortune },
    });
  }
  if (fortune) {
    drawCards(state, controller, fortune);
    createTreasures(state, controller, fortune);
  }
  for (const opp of fame) {
    const creatures = battlefieldOf(state, opp).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
    choose(state, controller, `Seize the Spotlight : choisis une créature de ${playerName(state, opp)} dont tu prends le contrôle jusqu'à la fin du tour.`, creatures, 1, 1, "waSeizeTake");
  }
}
defineChoice("waSeize", (db, state, _player, answer, data) => {
  const fame = [...(data.fame as number[])];
  let fortune = data.fortune as number;
  if ((answer.mode ?? 0) === 0) fame.push(data.opp as number);
  else fortune++;
  seizeNext(db, state, data.controller as number, data.rest as number[], fame, fortune);
});
defineChoice("waSeizeTake", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  const c: CardInstance | undefined = iid ? state.cards[iid] : undefined;
  if (!c || c.zone !== "battlefield") return;
  if (c.controller !== player) {
    if (c.eotControl === undefined) c.eotControl = c.controller;
    c.controller = player;
  }
  c.sick = true;
  if (c.tapped) {
    c.tapped = false;
    state.events.push({ kind: "untapped", iid: c.iid, player: c.controller });
  }
  grantUntilEndOfTurn(state, c.iid, "Haste");
  log(state, `${playerName(state, player)} prend le contrôle de ${c.name} jusqu'à la fin du tour, le dégage ; il gagne la célérité.`);
});

spell("Seize the Spotlight", {
  targets: [],
  summary: "Chaque adversaire choisit la gloire (tu prends une de ses créatures, dégagée, avec la célérité, jusqu'à la fin du tour) ou la fortune (tu pioches une carte et crées un Trésor).",
  resolve: ({ db, state, controller }) => seizeNext(db, state, controller, opponents(state, controller), [], 0),
});
