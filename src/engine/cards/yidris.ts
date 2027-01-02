// Cartes du deck « Yidris, Maelstrom Wielder » (bracket 3, Archidekt) : défausses, « roues » (Wheel of Fortune), cascade.
// Règles ajoutées au moteur : défausse = carte mise de la main au cimetière (événement toGraveyard, from « hand »),
// cascade donnée par Yidris (CardInstance de joueur cascadeTurn : events.ts), Notion Thief (ops.ts : drawCards),
// traversée des terrains non-base (Trailblazer's Boots : characteristics.ts), Psychic Paper (nom et type de créature :
// psychic / psychicName / psychicType, game/stateBased.ts, characteristics.ts), Brotherhood Regalia (Assassin : characteristics.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type GameEvent, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isInstant, isLand, isLegendary, isSorcery } from "../characteristics.ts";
import { ask, pump, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game.ts";
import { addCounters, dealDamage, drawCards, log, loseLife, moveCard, opponents, playerName, random, sacrifice, tokenDef } from "../ops.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { preparedCast } from "./anikthea.ts";
import { alive, choose, createTreasures, make, onHost, self, spell, targetOptions } from "./lib/base.ts";
import { defineDistribution, distribute } from "./lib/common.ts";
import { equip, levelUp, classLevel, suspend, putOnto } from "./lib/keywords.ts";

// ───────────────────────── Aides ─────────────────────────

const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);

const askMode = (state: GameState, player: number, prompt: string, modes: string[], key: string, data: Record<string, unknown> = {}) =>
  ask(state, { kind: "chooseMode", player, prompt, modes, key, data });

/** Joueurs vivants dans l'ordre du tour, à partir de `from`. */
function turnOrder(state: GameState, from: number): number[] {
  const out: number[] = [];
  let p = from;
  for (let i = 0; i < state.players.length; i++) {
    if (!state.players[p].lost && !out.includes(p)) out.push(p);
    p = (p + 1) % state.players.length;
  }
  return out;
}

/** « Chacun se défausse de sa main » (ceux de `players`), puis ils piochent `n` cartes (ou autant qu'ils ont défaussé, plus `plus`). */
function wheel(state: GameState, players: number[], n: number | "same", plus = 0) {
  const counts = new Map<number, number>();
  for (const id of players) {
    const p = state.players[id];
    if (p.lost) continue;
    const hand = [...p.hand];
    counts.set(id, hand.length);
    for (const i of hand) moveCard(state, i, "graveyard");
    if (hand.length) log(state, `${p.name} se défausse de sa main (${hand.length} carte${hand.length > 1 ? "s" : ""}).`);
  }
  for (const id of players) if (!state.players[id].lost) drawCards(state, id, n === "same" ? (counts.get(id) ?? 0) + plus : n);
}

/** Une carte vient d'être défaussée par le contrôleur de cette source (de la main au cimetière). */
const youDiscard = (_db: CardDb, state: GameState, me: CardInstance, e: GameEvent) => e.player === me.controller && e.from === "hand" && !!e.iid && state.cards[e.iid]?.zone === "graveyard";

/** Cartes défaussées ce tour-ci par ce joueur qui sont encore dans son cimetière, dans l'ordre. */
const discardedThisTurn = (state: GameState, player: number) => state.players[player].graveyard.filter((i) => state.cards[i]?.discardedTurn === state.turn);

// ───────────────────────── Yidris, Maelstrom Wielder ─────────────────────────

defineCard("Yidris, Maelstrom Wielder", {
  complete: true, // piétinement : texte de la carte
  triggered: [
    {
      label: "Blesse un joueur au combat : les sorts que tu lances depuis ta main ce tour-ci ont la cascade",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller }) => {
        state.players[controller].cascadeTurn = state.turn;
        log(state, `Yidris : les sorts lancés depuis la main de ${playerName(state, controller)} ce tour-ci ont la cascade.`);
      },
    },
  ],
});

// ───────────────────────── Cool but Rude (Classe) ─────────────────────────

defineChoice("yidLoot", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
  drawCards(state, player, 1);
});
defineChoice("yidRandomDiscard", (_db, state, player) => {
  const hand = state.players[player].hand;
  if (!hand.length) return;
  const iid = hand[Math.floor(random(state) * hand.length)];
  log(state, `${playerName(state, player)} se défausse au hasard de ${state.cards[iid].name}.`);
  moveCard(state, iid, "graveyard");
});

const coolLevelThree: ActivatedAbility = {
  ...levelUp(3, "{1}{R}"),
  resolve: (ctx) => {
    levelUp(3, "{1}{R}").resolve(ctx);
    if (ctx.source?.zone !== "battlefield") return;
    searchLibrary(ctx.db, ctx.state, ctx.controller, () => true, { to: "hand", prompt: "Cool but Rude (niveau 3) : cherche une carte (elle va dans ta main, puis tu te défausses d'une carte au hasard).", then: { key: "yidRandomDiscard", data: {} } });
  },
};
defineCard("Cool but Rude", {
  complete: true,
  activated: [levelUp(2, "{1}{R}"), coolLevelThree],
  triggered: [
    {
      label: "Tu attaques : tu peux te défausser d'une carte ; si tu le fais, pioche une carte",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "Cool but Rude : te défausser d'une carte pour en piocher une ? (aucune = refuser)", [...hand], 0, 1, "yidLoot");
      },
    },
    {
      label: "Niveau 2 : tu te défausses d'une carte, 2 blessures à chaque adversaire",
      event: "toGraveyard",
      condition: (db, state, me, e) => classLevel(me) >= 2 && youDiscard(db, state, me, e),
      resolve: ({ db, state, source }) => {
        for (const o of opponents(state, source?.controller ?? 0)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 2);
      },
    },
  ],
});

// ───────────────────────── Roues ─────────────────────────

const WHEEL_SUMMARY = "Chaque joueur se défausse de sa main, puis pioche sept cartes.";

// Naktamun Lorespinner // Wheel of Fortune (carte préparée ; « Wheel of Fortune » est définie dans electro.ts)
defineCard("Naktamun Lorespinner // Wheel of Fortune", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : si un joueur a une carte ou moins en main, elle devient préparée",
      event: "upkeep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players.some((p) => !p.lost && p.hand.length <= 1),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me && state.players.some((p) => !p.lost && p.hand.length <= 1)) {
          me.prepared = true;
          log(state, `${me.name} devient préparée.`);
        }
      },
    },
  ],
  activated: [preparedCast("Wheel of Fortune")],
});

// Variable Chaser // Arc of Fortune
defineCard("Variable Chaser // Arc of Fortune", {
  complete: true, // vol et prouesse : texte de la carte
  etb: { prepared: true },
  activated: [preparedCast("Arc of Fortune")],
});
spell("Arc of Fortune", {
  targets: [],
  summary: "Chaque joueur peut se défausser de sa main et piocher sept cartes.",
  resolve: ({ state, controller }) => arcNext(state, { order: turnOrder(state, controller), idx: 0, yes: [] }),
});
function arcNext(state: GameState, d: { order: number[]; idx: number; yes: number[] }) {
  if (d.idx >= d.order.length) {
    wheel(state, d.yes, 7);
    return;
  }
  askYesNo(state, d.order[d.idx], "Arc of Fortune : te défausser de ta main et piocher sept cartes ?", "yidArc", { ...d });
}
defineChoice("yidArc", (_db, state, player, answer, data) => {
  const d = data as { order: number[]; idx: number; yes: number[] };
  arcNext(state, { order: d.order, idx: d.idx + 1, yes: answer.yes ? [...d.yes, player] : d.yes });
});

defineCard("Wheel of Fate", {
  complete: true,
  activated: [suspend(4, "{1}{R}")],
  spell: { targets: [], summary: WHEEL_SUMMARY, resolve: ({ state, controller }) => wheel(state, turnOrder(state, controller), 7) },
});

defineCard("Magus of the Wheel", {
  complete: true,
  activated: [
    {
      label: "{1}{R}, {T}, sacrifier Magus of the Wheel : chaque joueur se défausse de sa main, puis pioche sept cartes",
      cost: { mana: "{1}{R}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => wheel(state, turnOrder(state, controller), 7),
    },
  ],
});

defineCard("Profane Tutor", {
  complete: true,
  activated: [suspend(2, "{1}{B}")],
  spell: {
    targets: [],
    summary: "Cherche une carte dans ta bibliothèque, mets-la dans ta main, puis mélange.",
    resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Profane Tutor : cherche une carte." }),
  },
});

// ───────────────────────── Khorvath's Fury ─────────────────────────

spell("Khorvath's Fury", {
  targets: [],
  summary: "Pour chaque joueur, choisis ami ou ennemi. Chaque ami se défausse de sa main puis pioche autant de cartes plus une. Inflige à chaque ennemi autant de blessures que de cartes dans sa main.",
  resolve: ({ db, state, controller, item }) => furyNext(db, state, { order: turnOrder(state, controller), idx: 0, friends: [], foes: [], src: item.iid ?? "" }),
});
type Fury = { order: number[]; idx: number; friends: number[]; foes: number[]; src: string };
function furyNext(db: CardDb, state: GameState, d: Fury) {
  if (d.idx >= d.order.length) {
    // Les amis se défaussent puis piochent ; les ennemis reçoivent des blessures égales à leur main.
    wheel(state, d.friends, "same", 1);
    const src = state.cards[d.src] ?? null;
    for (const f of d.foes) if (state.players[f].hand.length) dealDamage(state, db, src, { kind: "player", player: f }, state.players[f].hand.length);
    return;
  }
  const who = d.order[d.idx];
  const controller = d.order[0];
  const friendlyFirst = who === controller || !isOpponent(state, controller, who);
  askMode(state, controller, `Khorvath's Fury : ${playerName(state, who)} est un ami ou un ennemi ?`, friendlyFirst ? ["Ami", "Ennemi"] : ["Ennemi", "Ami"], "yidFury", { ...d, friendlyFirst });
}
defineChoice("yidFury", (db, state, _p, answer, data) => {
  const d = data as unknown as Fury & { friendlyFirst: boolean };
  const who = d.order[d.idx];
  const friend = (answer.mode ?? 0) === (d.friendlyFirst ? 0 : 1);
  furyNext(db, state, { order: d.order, idx: d.idx + 1, friends: friend ? [...d.friends, who] : d.friends, foes: friend ? d.foes : [...d.foes, who], src: d.src });
});

// ───────────────────────── Fire Covenant ─────────────────────────

spell("Fire Covenant", {
  targets: [],
  lifeX: true,
  summary: "Coût supplémentaire : payer X PV. Inflige X blessures réparties comme tu veux entre n'importe quel nombre de créatures ciblées.",
  resolve: ({ db, state, controller, x, item }) => {
    const options = targetOptions(db, state, { kind: "creature", label: "Cible : une créature" }, controller, item.iid);
    if (x <= 0 || !options.length) return;
    choose(state, controller, `Fire Covenant : quelles créatures (jusqu'à ${x}) recevront des blessures ?`, options, 0, Math.min(x, options.length), "yidCovenant", { x, src: item.iid });
  },
});
defineChoice("yidCovenant", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield");
  if (!iids.length) return;
  distribute(db, state, player, data.x as number, iids, "Fire Covenant", "yidCovenantHit", { src: data.src });
});
defineDistribution("yidCovenantHit", (db, state, _player, iids, amounts, data) => {
  const src = state.cards[data.src as string] ?? null;
  iids.forEach((iid, k) => {
    if (state.cards[iid]?.zone === "battlefield") dealDamage(state, db, src, { kind: "card", iid }, amounts[k]);
  });
});

// ───────────────────────── Créatures et permanents qui réagissent à la défausse ─────────────────────────

defineCard("Archfiend of Ifnir", {
  complete: true, // vol et cyclage : texte de la carte
  triggered: [
    {
      label: "Tu cycles ou défausses une autre carte : un marqueur −1/−1 sur chaque créature de tes adversaires",
      event: "toGraveyard",
      condition: (db, state, me, e) => youDiscard(db, state, me, e) && e.iid !== me.iid,
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) for (const c of battlefieldOf(state, o)) if (isCreature(cardData(db, c))) addCounters(state, c.iid, "-1/-1", 1);
      },
    },
  ],
});

defineCard("Bone Miser", {
  complete: true,
  triggered: [
    {
      label: "Tu défausses une carte de créature : un Zombie 2/2 noir",
      event: "toGraveyard",
      condition: (db, state, me, e) => youDiscard(db, state, me, e) && isCreature(cardData(db, state.cards[e.iid!])),
      resolve: ({ state, controller }) => void make(state, controller, ZOMBIE),
    },
    {
      label: "Tu défausses un terrain : ajoute {B}{B}",
      event: "toGraveyard",
      condition: (db, state, me, e) => youDiscard(db, state, me, e) && isLand(cardData(db, state.cards[e.iid!])),
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.B += 2;
        log(state, `Bone Miser : ${playerName(state, controller)} ajoute {B}{B}.`);
      },
    },
    {
      label: "Tu défausses une carte qui n'est ni une créature ni un terrain : pioche une carte",
      event: "toGraveyard",
      condition: (db, state, me, e) => youDiscard(db, state, me, e) && !isCreature(cardData(db, state.cards[e.iid!])) && !isLand(cardData(db, state.cards[e.iid!])),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Rielle, the Everwise", {
  complete: true,
  statics: [
    {
      label: "+1/+0 par éphémère et rituel dans ton cimetière",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => state.players[me.controller].graveyard.filter((i) => isInstant(cardData(db, state.cards[i])) || isSorcery(cardData(db, state.cards[i]))).length,
    },
  ],
  triggered: [
    {
      label: "Tu te défausses pour la première fois ce tour-ci : pioche autant de cartes",
      event: "toGraveyard",
      condition: (db, state, me, e) => youDiscard(db, state, me, e) && discardedThisTurn(state, me.controller)[0] === e.iid,
      resolve: ({ state, controller }) => void drawCards(state, controller, discardedThisTurn(state, controller).length),
    },
  ],
});

defineCard("Monument to Endurance", {
  complete: true,
  triggered: [
    {
      label: "Tu défausses une carte : choisis un mode qui n'a pas été choisi ce tour-ci",
      event: "toGraveyard",
      condition: youDiscard,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const left = [0, 1, 2].filter((k) => me.activations[`monument${k}`] !== state.turn);
        if (!left.length) return;
        if (left.length === 1) return monumentDo(state, controller, me.iid, left[0]);
        askMode(state, controller, "Monument to Endurance : quel mode ?", left.map((k) => MONUMENT[k]), "yidMonument", { src: me.iid, left });
      },
    },
  ],
});
const MONUMENT = ["Piocher une carte", "Créer un Trésor", "Chaque adversaire perd 3 PV"];
function monumentDo(state: GameState, player: number, src: string, k: number) {
  const me = state.cards[src];
  if (me) me.activations[`monument${k}`] = state.turn;
  if (k === 0) drawCards(state, player, 1);
  else if (k === 1) createTreasures(state, player, 1);
  else for (const o of opponents(state, player)) loseLife(state, o, 3);
}
defineChoice("yidMonument", (_db, state, player, answer, data) => monumentDo(state, player, data.src as string, (data.left as number[])[answer.mode ?? 0]));

// ───────────────────────── Pioche des adversaires ─────────────────────────

defineCard("Notion Thief", { complete: true }); // flash : texte de la carte ; remplacement de pioche : ops.ts (drawCards)

defineCard("Fate Unraveler", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche une carte : 1 blessure à ce joueur",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ db, state, source, event }) => dealDamage(state, db, source ?? null, { kind: "player", player: event.player! }, 1),
    },
  ],
});

defineCard("Kederekt Parasite", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire pioche une carte : si tu contrôles un permanent rouge, tu peux lui infliger 1 blessure",
      event: "draw",
      condition: (db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && battlefieldOf(state, me.controller).some((c) => cardData(db, c).colors.includes("R" as never)),
      resolve: ({ db, state, controller, source, event }) => {
        if (!battlefieldOf(state, controller).some((c) => cardData(db, c).colors.includes("R" as never))) return;
        askYesNo(state, controller, `Kederekt Parasite : infliger 1 blessure à ${playerName(state, event.player!)} ?`, "yidParasite", { src: source?.iid, target: event.player });
        void db;
      },
    },
  ],
});
defineChoice("yidParasite", (db, state, _p, answer, data) => {
  if (!answer.yes) return;
  const src = alive(state, data.src as string);
  if (src) dealDamage(state, db, src, { kind: "player", player: data.target as number }, 1);
});

// ───────────────────────── Mana, exaltation, équipements ─────────────────────────

defineCard("Ignoble Hierarch", {
  complete: true, // capacité de mana : texte de la carte
  triggered: [
    {
      label: "Exaltation : une créature que tu contrôles attaque seule, elle gagne +1/+1 jusqu'à la fin du tour",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && e.iids?.length === 1,
      resolve: ({ state, event }) => void pump(state, event.iids![0], 1, 1),
    },
  ],
});

defineCard("Trailblazer's Boots", {
  complete: true, // « Équiper {2} » : compilateur
  statics: [{ label: "La créature équipée a la traversée des terrains non-base", appliesTo: onHost, keywords: ["Nonbasic landwalk"] }],
});

defineCard("Brotherhood Regalia", {
  complete: true, // « Équiper {3} » : compilateur ; Assassin : characteristics.ts
  activated: [
    {
      ...equip("{1}"),
      label: "Équiper une créature légendaire {1}",
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature légendaire que tu contrôles", where: (state, db, iid) => isLegendary(cardData(db, state.cards[iid])) }],
    },
  ],
  statics: [{ label: "La créature équipée a ward {2} et ne peut pas être bloquée", appliesTo: onHost, keywords: ["Unblockable"], ward: 2 }],
});

// Psychic Paper : en étant attaché, on choisit un nom de carte de créature (parmi celles de la partie) et un type de créature.
defineCard("Psychic Paper", {
  complete: true,
  ...{ replaceActivated: true },
  activated: [
    {
      ...equip("{2}"),
      resolve: ({ db, state, controller, source, targets }) => {
        const t = alive(state, targets[0]?.kind === "card" ? targets[0].iid : null);
        if (!source || source.zone !== "battlefield" || !t) return;
        source.attachedTo = t.iid;
        log(state, `${source.name} est attaché à ${t.name}.`);
        const names = new Set<string>();
        const types = new Set<string>();
        for (const c of Object.values(state.cards)) {
          if (c.isToken || (c.zone as string) === "gone") continue;
          const card = cardData(db, c);
          if (!isCreature(card)) continue;
          names.add(card.name);
          for (const w of (card.typeLine.split(" — ")[1] ?? "").split(" ")) if (w) types.add(w);
        }
        const mine = cardData(db, t);
        const nameList = [mine.name, ...[...names].filter((n) => n !== mine.name).sort()].slice(0, 400);
        const ownTypes = (mine.typeLine.split(" — ")[1] ?? "").trim();
        const typeList = [...(ownTypes ? [ownTypes] : []), ...[...types].filter((ty) => ty !== ownTypes).sort()];
        askMode(state, controller, "Psychic Paper : choisis un nom de carte de créature.", nameList, "yidPaperName", { paper: source.iid, names: nameList, types: typeList });
      },
    },
  ],
});
defineChoice("yidPaperName", (_db, state, player, answer, data) => {
  const name = (data.names as string[])[answer.mode ?? 0];
  askMode(state, player, "Psychic Paper : choisis un type de créature.", data.types as string[], "yidPaperType", { paper: data.paper, name });
});
defineChoice("yidPaperType", (_db, state, _p, answer, data) => {
  const paper = alive(state, data.paper as string);
  const type = (data.types as string[] | undefined)?.[answer.mode ?? 0];
  if (!paper) return;
  paper.psychic = { name: data.name as string, type: type ?? "" };
  log(state, `Psychic Paper : la créature équipée est ${data.name} (${type}).`);
});

// ───────────────────────── Seven of Nine ─────────────────────────

const landNames = (db: CardDb, state: GameState, player: number) => new Set(battlefieldOf(state, player).filter((c) => isLand(cardData(db, c))).map((c) => cardData(db, c).name));

defineCard("Seven of Nine, Unassimilated", {
  complete: true,
  triggered: [
    {
      label: "Début de ta première phase principale : pioche une carte, puis défausse-toi d'une carte sauf si tu contrôles cinq terrains de noms différents ou plus",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        if (landNames(db, state, controller).size < 5 && state.players[controller].hand.length) ask(state, { kind: "discard", player: controller, count: 1 });
      },
    },
  ],
  activated: [
    {
      label: "{6}{U} : la force et l'endurance de base deviennent 7/9",
      cost: { mana: "{6}{U}" },
      restriction: (db, state, me) => (landNames(db, state, me.controller).size >= 7 ? null : "Il faut sept terrains de noms différents."),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.basePT = [7, 9];
        log(state, "Seven of Nine : force et endurance de base 7/9.");
      },
    },
  ],
});

// ───────────────────────── Tergrid, God of Fright // Tergrid's Lantern ─────────────────────────

defineChoice("yidTergrid", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "graveyard") return;
  putOnto(db, state, iid, player);
  log(state, `Tergrid : ${playerName(state, player)} met ${state.cards[iid]?.name} sur le champ de bataille sous son contrôle.`);
});
const tergridAsk = (state: GameState, controller: number, iid: string) => askYesNo(state, controller, `Tergrid : mettre ${state.cards[iid]?.name} sur le champ de bataille sous ton contrôle ?`, "yidTergrid", { iid });

defineCard("Tergrid, God of Fright // Tergrid's Lantern", {
  complete: true, // menace : texte de la carte
  spell: {
    targets: [],
    summary: "Tergrid, God of Fright (créature 4/5 {3}{B}{B}). Face arrière : Tergrid's Lantern ({3}{B}), un artefact légendaire.",
    resolve: () => undefined,
    alt: [{ key: "back", label: "Face arrière : Tergrid's Lantern {3}{B}", cost: "{3}{B}", targets: [] }],
  },
  triggered: [
    {
      label: "Un adversaire sacrifie un permanent non-jeton : tu peux le mettre sur le champ de bataille sous ton contrôle",
      event: "sacrificed",
      condition: (_db, state, me, e) => !me.backFace && e.player !== undefined && isOpponent(state, me.controller, e.player) && !!e.snapshot && !e.snapshot.isToken && state.cards[e.iid ?? ""]?.zone === "graveyard",
      resolve: ({ state, controller, event }) => {
        if (state.cards[event.iid!]?.zone === "graveyard") tergridAsk(state, controller, event.iid!);
      },
    },
    {
      label: "Un adversaire défausse une carte de permanent : tu peux la mettre sur le champ de bataille sous ton contrôle",
      event: "toGraveyard",
      condition: (db, state, me, e) => !me.backFace && e.player !== undefined && e.from === "hand" && isOpponent(state, me.controller, e.player) && !!e.iid && state.cards[e.iid]?.zone === "graveyard" && !isInstant(cardData(db, state.cards[e.iid])) && !isSorcery(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, event }) => {
        if (state.cards[event.iid!]?.zone === "graveyard") tergridAsk(state, controller, event.iid!);
      },
    },
  ],
  activated: [
    {
      label: "Lanterne — {T} : la cible perd 3 PV à moins qu'elle sacrifie un permanent non-terrain ou se défausse d'une carte",
      cost: { tap: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      restriction: (_db, _s, me) => (me.backFace ? null : "Seulement pour Tergrid's Lantern, la face arrière."),
      resolve: ({ db, state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const p = state.players[t.player];
        const sacs = battlefieldOf(state, t.player).filter((c) => !isLand(cardData(db, c))).map((c) => c.iid);
        const keys: string[] = [];
        const modes: string[] = [];
        if (p.hand.length) {
          keys.push("discard");
          modes.push("Te défausser d'une carte");
        }
        if (sacs.length) {
          keys.push("sac");
          modes.push("Sacrifier un permanent non-terrain");
        }
        keys.push("life");
        modes.push("Perdre 3 PV");
        askMode(state, t.player, "Tergrid's Lantern : que choisis-tu ?", modes, "yidLantern", { keys });
      },
    },
    {
      label: "Lanterne — {3}{B} : dégage Tergrid's Lantern",
      cost: { mana: "{3}{B}" },
      restriction: (_db, _s, me) => (me.backFace ? null : "Seulement pour Tergrid's Lantern, la face arrière."),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) me.tapped = false;
      },
    },
  ],
});
defineChoice("yidLantern", (db, state, player, answer, data) => {
  const k = (data.keys as string[])[answer.mode ?? 0];
  if (k === "life") loseLife(state, player, 3);
  else if (k === "discard") ask(state, { kind: "discard", player, count: 1 });
  else {
    const sacs = battlefieldOf(state, player).filter((c) => !isLand(cardData(db, c))).map((c) => c.iid);
    choose(state, player, "Tergrid's Lantern : quel permanent non-terrain sacrifier ?", sacs, 1, 1, "yidSacOne");
  }
});
defineChoice("yidSacOne", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

// ───────────────────────── Kefka, Court Mage // Kefka, Ruler of Ruin ─────────────────────────

const CARD_TYPES = ["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"];
type Kefka = { order: number[]; idx: number; discarded: string[]; controller: number };
function kefkaNext(db: CardDb, state: GameState, d: Kefka) {
  while (d.idx < d.order.length && !state.players[d.order[d.idx]].hand.length) d.idx++;
  if (d.idx >= d.order.length) {
    const types = new Set<string>();
    for (const iid of d.discarded) {
      const head = cardData(db, state.cards[iid]).typeLine.split(" // ")[0].split(" — ")[0].split(" ");
      for (const w of head) if (CARD_TYPES.includes(w)) types.add(w);
    }
    if (types.size) drawCards(state, d.controller, types.size);
    return;
  }
  const who = d.order[d.idx];
  choose(state, who, "Kefka : quelle carte défausser ?", [...state.players[who].hand], 1, 1, "yidKefka", { ...d });
}
defineChoice("yidKefka", (db, state, _p, answer, data) => {
  const d = data as unknown as Kefka;
  const iid = answer.iids?.[0];
  const discarded = [...d.discarded];
  if (iid && state.cards[iid]?.zone === "hand") {
    log(state, `${playerName(state, state.cards[iid].owner)} se défausse de ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
    discarded.push(iid);
  }
  kefkaNext(db, state, { order: d.order, idx: d.idx + 1, discarded, controller: d.controller });
});
const kefkaDiscard = (label: string, event: "etb" | "attacks"): TriggeredAbility => ({
  label,
  event,
  condition: (_db, _s, me, e) => !me.transformed && e.iid === me.iid,
  resolve: ({ db, state, controller }) => kefkaNext(db, state, { order: turnOrder(state, controller), idx: 0, discarded: [], controller }),
});
defineCard("Kefka, Court Mage // Kefka, Ruler of Ruin", {
  complete: true,
  triggered: [kefkaDiscard("Arrive : chaque joueur se défausse d'une carte, puis pioche une carte par type de carte défaussé", "etb"), kefkaDiscard("Attaque : chaque joueur se défausse d'une carte, puis pioche une carte par type de carte défaussé", "attacks")],
  activated: [
    {
      label: "{8} : chaque adversaire sacrifie un permanent de son choix ; transforme Kefka",
      cost: { mana: "{8}" },
      sorcery: true,
      restriction: (_db, _s, me) => (me.transformed ? "Kefka est déjà transformé." : null),
      resolve: ({ state, controller, source }) => {
        for (const o of opponents(state, controller)) {
          const options = battlefieldOf(state, o).map((c) => c.iid);
          if (options.length) choose(state, o, "Kefka : quel permanent sacrifier ?", options, 1, 1, "yidSacOne");
        }
        const me = alive(state, source?.iid);
        if (me && !me.transformed) {
          me.transformed = true;
          log(state, "Kefka se transforme : Kefka, Ruler of Ruin.");
        }
      },
    },
  ],
});
defineCard("Kefka, Ruler of Ruin", {
  complete: true,
  statics: [{ label: "Vol", appliesTo: (_db, _s, me, o) => o.iid === me.iid, keywords: ["Flying"] }],
  triggered: [
    {
      label: "Un adversaire perd des PV pendant ton tour : pioche autant de cartes",
      event: "lifeLost",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && isActive(state, me.controller) && (e.amount ?? 0) > 0,
      resolve: ({ state, controller, event }) => void drawCards(state, controller, event.amount ?? 0),
    },
  ],
});
