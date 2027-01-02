// Cartes du deck « Talrand, Sky Summoner » (bracket 3, Archidekt) : éphémères et rituels bleus, jetons Drake.
// Règles ajoutées au moteur pour ces cartes :
// - characteristics.ts (addedLandTypes) : un terrain avec un marqueur d'inondation est aussi une Île (Eluge, the Shoreless Sea) ;
// - cards/superfriends.ts : `empowerJace` est exporté (Theorist's Sanctum : Empower Jace 2).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasKeyword, hasLandType, isCreature, isInstant, isLand, isSorcery } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { applyEtbRules, askYesNo } from "../game.ts";
import { counterItem } from "../game/actions.ts";
import { addCounters, drawCards, log, moveCard, playerName, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, delay, make, self, spell, targetCard } from "./lib/base.ts";
import { targetSpellItem } from "./lib/common.ts";
import { convoke } from "./lib/keywords.ts";
import { orderCards, scry } from "./lib/library.ts";
import { empowerJace } from "./superfriends.ts";
import "./nekusar.ts"; // Chiffrement : choix « nekCipher » et capacité « cipherCast »

// ───────────────────────── Aides ─────────────────────────

const DRAKE = tokenDef("Drake", "Token Creature — Drake", 2, 2, ["U"], ["Flying"]);
const BIRD = tokenDef("Bird", "Token Creature — Bird", 1, 1, ["U"], ["Flying", "Vigilance"]);
const FISH = tokenDef("Fish", "Token Creature — Fish", 1, 1, ["U"]);

const castCard = (db: CardDb, state: GameState, e: { iid?: string }): Card | null => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return c ? cardData(db, c) : null;
};
const isInstantOrSorcery = (card: Card | null) => !!card && (isInstant(card) || isSorcery(card));
const youCast = (pred: (card: Card) => boolean) => (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const card = castCard(db, state, e);
  return e.player === me.controller && !!card && pred(card);
};
const yourInstantOrSorcery = youCast((c) => isInstant(c) || isSorcery(c));
const yourNoncreature = youCast((c) => !isCreature(c));

/** Carte de la main de ce joueur : choix d'une défausse. */
function discardOne(state: GameState, player: number) {
  choose(state, player, "Quelle carte défausser ?", [...state.players[player].hand], 1, 1, "tlDiscard");
}
defineChoice("tlDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});

// ───────────────────────── Regarder le dessus de la bibliothèque ─────────────────────────

/** Regarde les N cartes du dessus : en prend `take` dans la main, le reste va au-dessous (ordre au choix ou aléatoire). */
function lookTake(state: GameState, player: number, n: number, take: number, random = false, prompt = "") {
  const top = state.players[player].library.slice(0, n);
  if (!top.length) return;
  log(state, `${playerName(state, player)} regarde ${top.map((i) => state.cards[i].name).join(", ")}.`);
  choose(state, player, prompt || `Quelle carte mettre dans ta main${take > 1 ? ` (${take})` : ""} ? Les autres vont au-dessous de ta bibliothèque.`, top, Math.min(take, top.length), Math.min(take, top.length), "tlTake", { top, random });
}
defineChoice("tlTake", (_db, state, player, answer, data) => {
  const top = (data.top as string[]) ?? [];
  const chosen = answer.iids ?? [];
  for (const iid of chosen) {
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} met ${state.cards[iid].name} dans sa main.`);
  }
  const rest = top.filter((i) => !chosen.includes(i) && state.cards[i]?.zone === "library");
  if (data.random) {
    const order = [...rest];
    shuffle(state, order);
    for (const i of order) moveCard(state, i, "library", "bottom");
  } else orderCards(state, player, rest, "bottom");
});

/** Telling Time : une carte en main, une sur le dessus, une au-dessous. */
function tellingTime(state: GameState, player: number) {
  const top = state.players[player].library.slice(0, 3);
  if (!top.length) return;
  log(state, `${playerName(state, player)} regarde ${top.map((i) => state.cards[i].name).join(", ")}.`);
  choose(state, player, "Telling Time : quelle carte mettre dans ta main ?", top, 1, 1, "tlTellHand", { top });
}
defineChoice("tlTellHand", (_db, state, player, answer, data) => {
  const top = (data.top as string[]) ?? [];
  const hand = answer.iids?.[0];
  if (hand) moveCard(state, hand, "hand");
  const rest = top.filter((i) => i !== hand && state.cards[i]?.zone === "library");
  if (rest.length >= 2) choose(state, player, "Telling Time : quelle carte remettre sur le dessus (l'autre va au-dessous) ?", rest, 1, 1, "tlTellTop", { rest });
});
defineChoice("tlTellTop", (_db, state, _p, answer, data) => {
  const rest = (data.rest as string[]) ?? [];
  const top = answer.iids?.[0];
  for (const i of rest) if (i !== top && state.cards[i]?.zone === "library") moveCard(state, i, "library", "bottom");
});

const landCount = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i))).length;

spell("Anticipate", { targets: [], summary: "Regarde les trois cartes du dessus : une en main, les autres au-dessous dans l'ordre de ton choix.", resolve: ({ state, controller }) => lookTake(state, controller, 3, 1) });
spell("Telling Time", { targets: [], summary: "Regarde les trois cartes du dessus : une en main, une sur le dessus, une au-dessous.", resolve: ({ state, controller }) => tellingTime(state, controller) });
spell("Flow State", {
  targets: [],
  summary: "Regarde les trois cartes du dessus : une en main (deux s'il y a un éphémère et un rituel dans ton cimetière), les autres au-dessous.",
  resolve: ({ db, state, controller }) => {
    const yard = state.players[controller].graveyard.map((i) => cardData(db, state.cards[i]));
    lookTake(state, controller, 3, yard.some(isInstant) && yard.some(isSorcery) ? 2 : 1);
  },
});
spell(
  "Consult the Star Charts",
  {
    targets: [],
    summary: "Regarde X cartes du dessus (X = tes terrains) : une en main (deux avec le kicker), les autres au-dessous dans un ordre aléatoire.",
    alt: [{ key: "kicked", label: "Avec kicker {1}{U} : deux cartes en main", cost: "{2}{U}{U}", instant: true, targets: [] }],
    resolve: ({ db, state, controller, item }) => lookTake(state, controller, landCount(db, state, controller), item.iid && state.cards[item.iid]?.castMode === "kicked" ? 2 : 1, true),
  },
);

// ───────────────────────── Pioche ─────────────────────────

spell("Meeting of Minds", { targets: [], summary: "Convocation. Pioche deux cartes.", resolve: ({ state, controller }) => void drawCards(state, controller, 2) }, { activated: [convoke] });
spell(
  "Unexpected Assistance",
  {
    targets: [],
    summary: "Convocation. Pioche trois cartes, puis défausse une carte.",
    resolve: ({ state, controller }) => {
      drawCards(state, controller, 3);
      discardOne(state, controller);
    },
  },
  { activated: [convoke] },
);

// ───────────────────────── Talrand, Hermes, Archmage ─────────────────────────

defineCard("Talrand, Sky Summoner", {
  complete: true,
  triggered: [{ label: "Tu lances un éphémère ou un rituel : un Drake 2/2 bleu volant", event: "cast", condition: yourInstantOrSorcery, resolve: ({ state, controller }) => void make(state, controller, DRAKE) }],
});

defineCard("Hermes, Overseer of Elpis", {
  complete: true,
  triggered: [
    { label: "Tu lances un sort non-créature : un Oiseau 1/1 bleu volant et vigilance", event: "cast", condition: yourNoncreature, resolve: ({ state, controller }) => void make(state, controller, BIRD) },
    {
      label: "Tu attaques avec au moins un Oiseau : regard 2",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && (e.iids ?? []).some((i) => state.cards[i] && cardData(db, state.cards[i]).typeLine.split("—")[1]?.split(" ").includes("Bird")),
      resolve: ({ state, controller }) => scry(state, controller, 2),
    },
  ],
});

defineCard("Archmage of Runes", {
  complete: true,
  costReductions: [{ label: "Les éphémères et rituels que tu lances coûtent {1} de moins", amount: (db, _s, _me, spell) => (isInstantOrSorcery(cardData(db, spell)) ? 1 : 0) }],
  triggered: [{ label: "Tu lances un éphémère ou un rituel : pioche une carte", event: "cast", condition: yourInstantOrSorcery, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

// ───────────────────────── Enduring Curiosity, Reconnaissance Mission, Vulture, Anthropological Mission ─────────────────────────

const yourCreatureHitsPlayer: TriggeredAbility["condition"] = (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && e.player !== undefined && e.player !== me.controller;

defineCard("Enduring Curiosity", {
  complete: true, // Flash : texte de la carte
  triggered: [
    { label: "Une de tes créatures blesse un joueur en combat : pioche une carte", event: "combatDamagePlayer", condition: yourCreatureHitsPlayer, resolve: ({ state, controller }) => void drawCards(state, controller, 1) },
    {
      label: "Meurt (si c'était une créature) : revient comme enchantement (pas une créature)",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !e.snapshot?.enchantmentOnly,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "battlefield");
        const inst = state.cards[iid];
        inst.controller = inst.owner;
        inst.enchantmentOnly = true;
        applyEtbRules(db, state, iid, 0);
        log(state, `${inst.name} revient sur le champ de bataille : c'est un enchantement, plus une créature.`);
      },
    },
  ],
});

defineCard("Reconnaissance Mission", {
  complete: true, // Cyclage : compilateur
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur en combat : tu peux piocher",
      event: "combatDamagePlayer",
      condition: yourCreatureHitsPlayer,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Reconnaissance Mission : piocher une carte ?", "tlMayDraw", {}),
    },
  ],
});
defineChoice("tlMayDraw", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

type Grouped = { kind?: string; iid?: string; player?: number; vulture?: string[] };
const flies = (db: CardDb, state: GameState, me: CardInstance, iid?: string) => {
  const c = iid ? state.cards[iid] : undefined;
  return !!c && c.controller === me.controller && c.zone === "battlefield" && hasKeyword(db, state, c, "Flying");
};
defineCard("Vulture, Feathered Fiend", {
  complete: true, // Vol : texte de la carte
  triggered: [
    {
      label: "Des créatures volantes te blessent un joueur en combat : un marqueur +1/+1 sur chacune, pioche une carte",
      event: "combatDamagePlayer",
      condition: (db, state, me, e: Grouped) => {
        if (!flies(db, state, me, e.iid)) return false;
        // Une seule fois par joueur blessé : sur le dernier événement du groupe, qui garde la liste des créatures.
        const mine = [...(e.vulture ?? []), e.iid!];
        const later = (state.events as Grouped[]).find((x) => x !== e && x.kind === "combatDamagePlayer" && x.player === e.player && flies(db, state, me, x.iid));
        if (later) {
          later.vulture = [...(later.vulture ?? []), ...mine];
          return false;
        }
        e.vulture = mine;
        return true;
      },
      resolve: ({ state, controller, event }) => {
        for (const iid of new Set((event as Grouped).vulture ?? [])) if (alive(state, iid)) addCounters(state, iid, "+1/+1", 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Anthropological Mission", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort non-créature : marqueur de quête, pioche une carte, puis défausse sauf avec trois marqueurs de quête",
      event: "cast",
      condition: yourNoncreature,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "quest", 1);
        drawCards(state, controller, 1);
        if ((me?.counters.quest ?? 0) < 3) discardOne(state, controller);
      },
    },
  ],
});

// ───────────────────────── Katara ─────────────────────────

defineCard("Katara, Waterbending Master", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort pendant le tour d'un adversaire : un marqueur d'expérience",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && isOpponent(state, me.controller, state.activePlayer),
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        p.experience = (p.experience ?? 0) + 1;
        log(state, `${p.name} a ${p.experience} marqueur(s) d'expérience.`);
      },
    },
    {
      label: "Attaque : tu peux piocher une carte par marqueur d'expérience ; dans ce cas, défausse une carte",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => {
        const n = state.players[controller].experience ?? 0;
        if (n > 0) askYesNo(state, controller, `Katara : piocher ${n} carte(s), puis en défausser une ?`, "tlKatara", { n });
      },
    },
  ],
});
defineChoice("tlKatara", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  drawCards(state, player, data.n as number);
  discardOne(state, player);
});

// ───────────────────────── Eluge ─────────────────────────

const islandsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isLand(cardData(db, i)) && hasLandType(db, state, i, "Island")).length;
const floodedOf = (state: GameState, player: number) => battlefieldOf(state, player).filter((i) => (i.counters.flood ?? 0) > 0).length;
const firstInstantSorcery = (state: GameState, player: number) => state.players[player].instantSorceryCast?.turn !== state.turn;
/** Les pips {U} du coût de ce sort et sa part générique. */
const costParts = (spell: Card) => {
  const cost = spell.manaCost.split(" // ")[0];
  return { generic: Number(/\{(\d+)\}/.exec(cost)?.[1] ?? 0), blue: (cost.match(/\{U\}/g) ?? []).length };
};

const floodLand: TriggeredAbility["resolve"] = ({ state, targets }) => {
  const t = alive(state, targetCard(targets[0]));
  if (!t) return;
  addCounters(state, t.iid, "flood", 1);
  log(state, `${t.name} reçoit un marqueur d'inondation : c'est aussi une Île.`);
};

defineCard("Eluge, the Shoreless Sea", {
  complete: true,
  statics: [
    {
      label: "Force et endurance : le nombre d'Îles que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => islandsOf(db, state, me.controller),
      toughness: (db, state, me) => islandsOf(db, state, me.controller),
    },
  ],
  triggered: [
    { label: "Arrive : un marqueur d'inondation sur un terrain", event: "etb", condition: self, targets: [{ kind: "land", label: "Cible : un terrain" }], resolve: floodLand },
    { label: "Attaque : un marqueur d'inondation sur un terrain", event: "attacks", condition: self, targets: [{ kind: "land", label: "Cible : un terrain" }], resolve: floodLand },
  ],
  costReductions: [
    {
      label: "Le premier éphémère ou rituel de chaque tour coûte {U} (ou {1}) de moins par terrain avec un marqueur d'inondation",
      amount: (db, state, me, spell) => (isInstantOrSorcery(cardData(db, spell)) && firstInstantSorcery(state, me.controller) ? Math.min(floodedOf(state, me.controller), costParts(cardData(db, spell)).generic) : 0),
      colored: (db, state, me, spell) => {
        const card = cardData(db, spell);
        if (!isInstantOrSorcery(card) || !firstInstantSorcery(state, me.controller)) return [];
        const { generic, blue } = costParts(card);
        return Array(Math.max(0, Math.min(floodedOf(state, me.controller) - generic, blue))).fill("U");
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

const hasJace = (db: CardDb, state: GameState, player: number) =>
  battlefieldOf(state, player).some((i) => /\bJace\b/.test((cardData(db, i).typeLine.split("—")[1] ?? "")) && cardData(db, i).typeLine.includes("Planeswalker")) ||
  state.players[player].hand.some((i) => /Planeswalker/.test(cardData(db, state.cards[i]).typeLine) && /\bJace\b/.test(cardData(db, state.cards[i]).typeLine.split("—")[1] ?? ""));

defineCard("Theorist's Sanctum", {
  complete: true,
  // En arrivant, on peut « évoquer » (behold) un Jace : en contrôler un ou en révéler un de sa main ; sinon le terrain arrive engagé.
  etb: { tapped: true, untappedIf: (db, state, controller) => hasJace(db, state, controller) },
  activated: [{ label: "{2}{U}, {T} : Empower Jace 2", cost: { mana: "{2}{U}", tap: true }, resolve: ({ state, controller }) => empowerJace(state, controller, 2) }],
});

defineCard("Ni'Var Science Academy", {
  complete: true,
  etb: { tapped: true, untappedIf: (db, state, controller) => battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i))).length >= 3 },
  triggered: [
    {
      label: "Arrive dégagé : une créature gagne le vol jusqu'à la fin du tour, ou surveillance 1",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.tapped,
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Ni'Var Science Academy : quel mode ?", modes: ["Une créature gagne le vol jusqu'à la fin du tour", "Surveillance 1"], key: "tlNiVar", data: {} }),
    },
  ],
});
defineChoice("tlNiVar", (db, state, player, answer) => {
  if (answer.mode === 1) {
    const top = state.players[player].library.slice(0, 1);
    if (top.length) choose(state, player, "Surveillance 1 : mettre la carte du dessus au cimetière ?", top, 0, 1, "tlSurveil1");
    return;
  }
  const creatures = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
  choose(state, player, "Quelle créature gagne le vol jusqu'à la fin du tour ?", creatures, 1, 1, "tlFlying");
});
defineChoice("tlSurveil1", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "graveyard");
  log(state, `${playerName(state, player)} met ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "aucune carte"} au cimetière (surveillance 1).`);
});
defineChoice("tlFlying", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) grantUntilEndOfTurn(state, t.iid, "Flying");
});

// ───────────────────────── Sorts d'éphémère et de rituel ─────────────────────────

spell("Hidden Strings", {
  targets: [
    { kind: "permanent", label: "Cible : un permanent" },
    { kind: "permanent", label: "Cible : un autre permanent" },
  ],
  summary: "Tu peux engager ou dégager un permanent, puis un autre. Chiffrement.",
  resolve: ({ db, state, controller, item, targets }) => {
    const a = targetCard(targets[0]);
    const b = targetCard(targets[1]);
    askTap(db, state, controller, a, b, item.iid ?? "");
  },
});
const TAP_MODES = ["Engager", "Dégager", "Ne rien faire"];
function askTap(db: CardDb, state: GameState, player: number, a: string | null, b: string | null, card: string) {
  const first = alive(state, a);
  if (!first) return askSecond(db, state, player, b, card);
  ask(state, { kind: "chooseMode", player, prompt: `Hidden Strings : ${first.name} ?`, modes: TAP_MODES, key: "tlTapA", data: { a, b, card } });
}
function applyTap(state: GameState, iid: string | null, mode: number | undefined) {
  const t = alive(state, iid);
  if (!t || mode === 2 || mode === undefined) return;
  if (mode === 0 && !t.tapped) {
    t.tapped = true;
    state.events.push({ kind: "tapped", iid: t.iid, player: t.controller });
  } else if (mode === 1 && t.tapped) {
    t.tapped = false;
    state.events.push({ kind: "permanentUntapped", iid: t.iid, player: t.controller });
  }
}
defineChoice("tlTapA", (db, state, player, answer, data) => {
  applyTap(state, data.a as string | null, answer.mode);
  askSecond(db, state, player, data.b as string | null, data.card as string);
});
function askSecond(db: CardDb, state: GameState, player: number, b: string | null, card: string) {
  const second = alive(state, b);
  if (!second) return cipher(db, state, player, card);
  ask(state, { kind: "chooseMode", player, prompt: `Hidden Strings : ${second.name} ?`, modes: TAP_MODES, key: "tlTapB", data: { b, card } });
}
defineChoice("tlTapB", (db, state, player, answer, data) => {
  applyTap(state, data.b as string | null, answer.mode);
  cipher(db, state, player, data.card as string);
});
/** Chiffrement : la carte peut être exilée encodée sur une créature (réponse par « nekCipher », cards/nekusar.ts). */
function cipher(db: CardDb, state: GameState, player: number, card: string) {
  const inst = state.cards[card];
  if (!inst || inst.isToken || inst.zone !== "stack") return;
  const mine = battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
  choose(state, player, "Chiffrement : encoder Hidden Strings sur quelle créature ? (aucune = cimetière)", mine, 0, 1, "nekCipher", { card });
}

/** Mission Briefing : la suite de la surveillance reçoit `null` à la place de la base de cartes (library.ts). */
let dbRef: CardDb | null = null;

spell(
  "Mission Briefing",
  {
    targets: [],
    summary: "Surveillance 2, puis choisis un éphémère ou un rituel de ton cimetière : tu peux le lancer ce tour-ci (exilé ensuite).",
    resolve: ({ db, state, controller }) => {
      dbRef = db;
      const top = state.players[controller].library.slice(0, 2);
      if (!top.length) return mbChoose(db, state, controller);
      choose(state, controller, "Surveillance 2 : choisis les cartes à mettre au cimetière (les autres restent dessus).", top, 0, top.length, "tlMbSurveil", { top });
    },
  },
);
defineChoice("tlMbSurveil", (_db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  for (const iid of chosen) moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} met ${chosen.map((i) => state.cards[i]?.name).join(", ") || "aucune carte"} au cimetière.`);
  orderCards(state, player, ((data.top as string[]) ?? []).filter((i) => !chosen.includes(i)), "top", { after: "tlMbAfter" });
});
defineChoice("tlMbAfter", (_db, state, player) => mbChoose(dbRef as CardDb, state, player));
function mbChoose(db: CardDb, state: GameState, player: number) {
  const options = state.players[player].graveyard.filter((i) => isInstantOrSorcery(cardData(db, state.cards[i])));
  if (!options.length) return;
  choose(state, player, "Mission Briefing : quel éphémère ou rituel de ton cimetière pourras-tu lancer ce tour-ci ?", options, 1, 1, "tlMbPick");
}
defineChoice("tlMbPick", (_db, state, player, answer) => {
  const c = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!c || c.zone !== "graveyard") return;
  c.playable = { player, until: state.turn, spellOnly: true };
  c.exileInstead = true; // « S'il devait aller au cimetière, exilez-le à la place. »
  delay(state, "tlMbClear", player, { iid: c.iid });
  log(state, `${playerName(state, player)} pourra lancer ${c.name} depuis son cimetière ce tour-ci.`);
});
defineChoice("tlMbClear", (_db, state, _p, _a, data) => {
  const c = state.cards[data.iid as string];
  if (c && c.zone === "graveyard") {
    delete c.exileInstead;
    delete c.playable;
  }
});

spell("Mirrorform", {
  targets: [{ kind: "permanent", label: "Cible : un permanent qui n'est pas une Aura", where: (state, db, iid) => !/\bAura\b/.test(cardData(db, state.cards[iid]).typeLine) }],
  summary: "Chaque permanent non-terrain que tu contrôles devient une copie du permanent ciblé.",
  resolve: ({ db, state, controller, targets }) => {
    const model = alive(state, targetCard(targets[0]));
    if (!model) return;
    const copy = cardData(db, { ...model, animated: undefined });
    for (const inst of battlefieldOf(state, controller)) {
      if (isLand(cardData(db, inst))) continue;
      inst.copied = structuredClone(copy);
      log(state, `${inst.name} devient une copie de ${copy.name}.`);
    }
  },
});

/** Un adversaire reçoit un Poisson engagé (cadeau), puis l'effet. */
spell("Into the Flood Maw", {
  targets: [{ kind: "creatureOpponent", label: "Cible : une créature qu'un adversaire contrôle" }],
  summary: "Cadeau (un Poisson engagé) : renvoie en main une créature adverse, ou n'importe quel permanent non-terrain adverse si le cadeau est fait.",
  alt: [
    {
      key: "gift",
      label: "Avec cadeau (un adversaire crée un Poisson 1/1 engagé) : n'importe quel permanent non-terrain adverse",
      cost: "{U}",
      instant: true,
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain qu'un adversaire contrôle" }],
      resolve: ({ state, controller, targets }) => {
        const opps = state.players.filter((p) => !p.lost && isOpponent(state, controller, p.id)).map((p) => p.id);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Cadeau : quel adversaire crée un Poisson 1/1 engagé ?", modes: opps.map((o) => state.players[o].name), key: "tlGift", data: { opps, target: targetCard(targets[0]) } });
      },
    },
  ],
  resolve: ({ state, targets }) => bounce(state, targetCard(targets[0])),
});
function bounce(state: GameState, iid: string | null) {
  const t = alive(state, iid);
  if (t) moveCard(state, t.iid, "hand");
}
defineChoice("tlGift", (_db, state, _p, answer, data) => {
  const who = (data.opps as number[])[answer.mode ?? 0];
  if (who !== undefined) for (const iid of make(state, who, FISH)) state.cards[iid].tapped = true;
  bounce(state, data.target as string | null);
});

spell("Submerge", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Mets une créature sur le dessus de la bibliothèque de son propriétaire. Gratuit si un adversaire contrôle une Forêt et que tu contrôles une Île.",
  alt: [
    {
      key: "free",
      label: "Sans payer son coût (un adversaire contrôle une Forêt et tu contrôles une Île)",
      cost: "",
      instant: true,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      available: (db, state, player) =>
        battlefieldOf(state, player).some((i) => hasLandType(db, state, i, "Island")) &&
        state.battlefield.some((i) => state.cards[i].controller !== player && isOpponent(state, player, state.cards[i].controller) && hasLandType(db, state, state.cards[i], "Forest")),
      resolve: ({ state, targets }) => topOfLibrary(state, targetCard(targets[0])),
    },
  ],
  resolve: ({ state, targets }) => topOfLibrary(state, targetCard(targets[0])),
});
function topOfLibrary(state: GameState, iid: string | null) {
  const t = alive(state, iid);
  if (!t) return;
  log(state, `${t.name} est mis sur le dessus de la bibliothèque de son propriétaire.`);
  moveCard(state, t.iid, "library");
}

spell("Delay", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Contrecarre un sort ; s'il l'est, il est exilé avec trois marqueurs de temps (et gagne la suspension).",
  resolve: ({ db, state, targets }) => {
    const item = targetSpellItem(state, targets[0] as Target | undefined);
    if (!item) return;
    const iid = item.iid;
    if (!counterItem(db, state, item) || !iid) return;
    const c = state.cards[iid];
    if (!c || c.isToken || c.zone !== "graveyard") return;
    moveCard(state, iid, "exile");
    const after = state.cards[iid];
    if (after?.zone !== "exile") return;
    after.counters.time = 3;
    after.suspendedBy = after.owner;
    log(state, `${after.name} est exilé avec trois marqueurs de temps (suspension).`);
  },
});
