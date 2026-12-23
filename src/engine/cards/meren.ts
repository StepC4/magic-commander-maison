// Cartes du deck « Meren of Clan Nel Toth » (réanimation, bracket 3, Archidekt).
// Règles ajoutées au moteur pour ces cartes : ward « sacrifier trois permanents non-terrain » (ward.ts, events.ts), Valgavoth
// (ops.ts : exil au lieu du cimetière ; game/costs.ts et game/stack.ts : lancer en payant des PV), protection contre les Humains,
// dragage de Dakmor Salvage et Stinkweed Imp, créatures ayant convoqué un sort (Lethal Scheme).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasLandType, isArtifact, isCreature, isEnchantment, isLand, isPlaneswalker, subtypes } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { counterItem } from "../game.ts";
import { payMana } from "../game/costs.ts";
import { addCounters, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, payLife, playerName, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, make, self, spell, targetCard } from "./lib/base.ts";
import { copyTokens, proliferate } from "./lib/actions.ts";
import { convoke } from "./lib/keywords.ts";
import { surveil } from "./lib/library.ts";
import { reanimate } from "./lib/zones.ts";

const INSECT = tokenDef("Insect", "Token Creature — Insect", 1, 1, ["G"]);
const PEST = tokenDef("Pest", "Token Creature — Pest", 1, 1, ["B", "G"], [], "When this creature dies, you gain 1 life.");

// ───────────────────────── Aides ─────────────────────────

const data = (db: CardDb, state: GameState, iid: string) => cardData(db, state.cards[iid]);
const yardCreatures = (db: CardDb, state: GameState, player: number) => state.players[player].graveyard.filter((i) => isCreature(data(db, state, i)));
const isBasicLand = (db: CardDb, state: GameState, iid: string) => /\bBasic\b/.test(data(db, state, iid).typeLine) && isLand(data(db, state, iid));
const opponents = (state: GameState, me: number) => state.players.filter((p) => !p.lost && isOpponent(state, me, p.id)).map((p) => p.id);
/** Joueurs vivants dans l'ordre du tour à partir de `first`. */
const inOrder = (state: GameState, first: number) => state.players.map((_, k) => state.players[(first + k) % state.players.length]).filter((p) => !p.lost).map((p) => p.id);
const meDies: TriggeredAbility["condition"] = (_db, _s, me, e) => e.iid === me.iid;
const otherDies = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; snapshot?: CardInstance }) =>
  e.iid !== me.iid && !!e.snapshot && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot));
const yesNo = (state: GameState, player: number, prompt: string, key: string, d: Record<string, unknown> = {}) => ask(state, { kind: "yesNo", player, prompt, key, data: d });
const another = (db: CardDb, state: GameState, i: CardInstance, src?: CardInstance) => i.iid !== src?.iid && isCreature(cardData(db, i));
/** « Une ou plusieurs … » : ajoute la carte à la capacité déjà en attente ; renvoie vrai si c'est le cas. */
function addToPending(state: GameState, me: CardInstance, label: string, iid: string): boolean {
  const waiting = state.triggers.find((t) => t.source === me.iid && t.label.includes(label));
  if (!waiting) return false;
  const ev = waiting.data?.event as { iid?: string; iids?: string[] };
  const list = (ev.iids ??= ev.iid ? [ev.iid] : []);
  if (!list.includes(iid)) list.push(iid);
  return true;
}

/** Pose plusieurs cartes en même temps sur le champ de bataille. */
function ontoBattlefield(db: CardDb, state: GameState, iids: string[], under?: number) {
  for (const iid of iids) if (state.cards[iid] && state.cards[iid].zone !== "battlefield") {
    if (state.cards[iid].zone === "graveyard") reanimate(db, state, iid, under ?? state.cards[iid].owner);
    else moveCard(state, iid, "battlefield");
  }
}

// ───────────────────────── Commandant et créatures légendaires ─────────────────────────

defineCard("Meren of Clan Nel Toth", {
  complete: true,
  triggered: [
    {
      label: "Une autre de tes créatures meurt : un marqueur d'expérience",
      event: "dies",
      condition: otherDies,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        p.experience = (p.experience ?? 0) + 1;
        log(state, `${p.name} a ${p.experience} marqueur(s) d'expérience.`);
      },
    },
    {
      label: "Étape de fin : une carte de créature de ton cimetière revient (champ de bataille ou main)",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        if (data(db, state, iid).cmc <= (state.players[controller].experience ?? 0)) reanimate(db, state, iid, controller);
        else {
          moveCard(state, iid, "hand");
          log(state, `Meren : ${state.cards[iid].name} revient dans la main de ${playerName(state, controller)}.`);
        }
      },
    },
  ],
});

defineCard("Aatchik, Emerald Radian", {
  complete: true,
  triggered: [
    {
      label: "Arrive : un Insecte 1/1 par carte d'artefact ou de créature dans ton cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const n = state.players[controller].graveyard.filter((i) => isCreature(data(db, state, i)) || isArtifact(data(db, state, i))).length;
        if (n) make(state, controller, INSECT, n);
      },
    },
    {
      label: "Un autre de tes Insectes meurt : un marqueur +1/+1, chaque adversaire perd 1 PV",
      event: "dies",
      condition: (db, state, me, e) => e.iid !== me.iid && !!e.snapshot && e.snapshot.controller === me.controller && hasCreatureType(db, state, e.snapshot, "Insect"),
      resolve: ({ state, source, controller }) => {
        if (source && alive(state, source.iid)) addCounters(state, source.iid, "+1/+1", 1);
        for (const p of opponents(state, controller)) loseLife(state, p, 1);
      },
    },
  ],
});

defineCard("Beledros Witherbloom", {
  complete: true,
  triggered: [
    {
      label: "Chaque entretien : un Nuisible 1/1",
      event: "upkeep",
      condition: () => true,
      resolve: ({ state, controller }) => void make(state, controller, PEST),
    },
  ],
  activated: [
    {
      label: "Payer 10 PV : dégager tous tes terrains (une fois par tour)",
      cost: { life: 10 },
      oncePerTurn: true,
      resolve: ({ db, state, controller }) => {
        for (const i of battlefieldOf(state, controller)) if (isLand(data(db, state, i.iid))) i.tapped = false;
        log(state, `${playerName(state, controller)} dégage tous ses terrains.`);
      },
    },
  ],
});

// Braids : sacrifice facultatif, puis chaque adversaire à son tour.
const PERMANENT_TYPES = ["Artifact", "Creature", "Enchantment", "Land", "Planeswalker"] as const;
const typesOf = (db: CardDb, inst: CardInstance) => {
  const front = cardData(db, inst).typeLine.split(" // ")[0].split("—")[0];
  return PERMANENT_TYPES.filter((t) => front.includes(t));
};
const braidsEligible = (db: CardDb, i: CardInstance) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i)) || isEnchantment(cardData(db, i)) || isLand(cardData(db, i)) || isPlaneswalker(cardData(db, i));

defineCard("Braids, Arisen Nightmare", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de fin : sacrifier un permanent, les adversaires en sacrifient un ou tu pioches",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const mine = battlefieldOf(state, controller).filter((i) => braidsEligible(db, i)).map((i) => i.iid);
        choose(state, controller, "Braids : sacrifier un artefact, une créature, un enchantement, un terrain ou un planeswalker ? (aucun = non)", mine, 0, 1, "braidsMine");
      },
    },
  ],
});
function braidsNext(db: CardDb, state: GameState, controller: number, types: string[], rest: number[]) {
  const [who, ...others] = rest;
  if (who === undefined) return;
  const options = battlefieldOf(state, who).filter((i) => typesOf(db, i).some((t) => types.includes(t))).map((i) => i.iid);
  if (!options.length) return braidsOutcome(db, state, controller, types, who, undefined, others);
  choose(state, who, "Braids : sacrifier un permanent qui partage un type ? (sinon tu perds 2 PV et le lanceur pioche)", options, 0, 1, "braidsFoe", { controller, types, who, others });
}
function braidsOutcome(db: CardDb, state: GameState, controller: number, types: string[], who: number, iid: string | undefined, others: number[]) {
  if (iid && alive(state, iid)) sacrificeByName(state, iid);
  else {
    loseLife(state, who, 2);
    drawCards(state, controller, 1);
  }
  braidsNext(db, state, controller, types, others);
}
defineChoice("braidsMine", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  const types = typesOf(db, state.cards[iid]);
  sacrificeByName(state, iid);
  braidsNext(db, state, player, types, inOrder(state, player).filter((p) => isOpponent(state, player, p)));
});
defineChoice("braidsFoe", (db, state, _p, answer, d) => braidsOutcome(db, state, d.controller as number, d.types as string[], d.who as number, answer.iids?.[0], d.others as number[]));
function sacrificeByName(state: GameState, iid: string) {
  const inst = state.cards[iid];
  log(state, `${playerName(state, inst.controller)} sacrifie ${inst.name}.`);
  state.events.push({ kind: "sacrificed", iid, snapshot: structuredClone(inst), player: inst.controller });
  moveCard(state, iid, "graveyard");
}

defineCard("Jarad, Golgari Lich Lord", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par carte de créature dans ton cimetière",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      power: (db, state, me) => yardCreatures(db, state, me.controller).length,
      toughness: (db, state, me) => yardCreatures(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "{1}{B}{G}, sacrifier une autre créature : chaque adversaire perd des PV égaux à sa force",
      cost: { mana: "{1}{B}{G}", sacrifice: { n: 1, label: "une autre créature", filter: another } },
      resolve: ({ state, controller, item }) => {
        const n = (item.data?.costPower as number[] | undefined)?.[0] ?? 0;
        for (const p of opponents(state, controller)) loseLife(state, p, n);
      },
    },
    {
      label: "Sacrifier un Marais et une Forêt : revient en main depuis le cimetière",
      zone: "graveyard",
      cost: { sacrifice: { n: 2, label: "un Marais et une Forêt", filter: (db, state, i) => hasLandType(db, state, i, "Swamp") || hasLandType(db, state, i, "Forest") } },
      restriction: (db, state, inst) => {
        const lands = battlefieldOf(state, inst.owner);
        const sw = lands.filter((i) => hasLandType(db, state, i, "Swamp"));
        const fo = lands.filter((i) => hasLandType(db, state, i, "Forest"));
        return sw.length && fo.length && new Set([...sw, ...fo].map((i) => i.iid)).size >= 2 ? null : "Il faut un Marais et une Forêt.";
      },
      checkCost: (db, state, _inst, _t, _mv, choices) => {
        const [a, b] = (choices ?? []).map((i) => state.cards[i]);
        const is = (c: CardInstance, t: string) => hasLandType(db, state, c, t);
        const ok = !!a && !!b && ((is(a, "Swamp") && is(b, "Forest")) || (is(b, "Swamp") && is(a, "Forest")));
        return ok ? null : "Il faut sacrifier un Marais et une Forêt.";
      },
      resolve: ({ state, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

// ───────────────────────── Dragons-esprits ─────────────────────────

defineCard("Junji, the Midnight Sky", {
  complete: true,
  triggered: [
    {
      label: "Meurt : défausse et perte de PV, ou réanimation",
      event: "dies",
      fromGraveyard: true,
      condition: meDies,
      resolve: ({ db, state, controller }) => {
        const creatures = junjiTargets(db, state);
        const modes = ["Chaque adversaire se défausse de deux cartes et perd 2 PV", "Réanimer une créature non-Dragon d'un cimetière (tu perds 2 PV)"];
        if (!creatures.length) modes.pop();
        ask(state, { kind: "chooseMode", player: controller, prompt: "Junji : choisis un effet.", modes, key: "junjiMode", data: {} });
      },
    },
  ],
});
const junjiTargets = (db: CardDb, state: GameState) =>
  state.players.flatMap((p) => p.graveyard).filter((i) => isCreature(data(db, state, i)) && !hasCreatureType(db, state, state.cards[i], "Dragon"));
function junjiDiscard(state: GameState, rest: number[]) {
  const [who, ...others] = rest;
  if (who === undefined) return;
  const hand = state.players[who].hand;
  loseLife(state, who, 2);
  if (!hand.length) return junjiDiscard(state, others);
  choose(state, who, "Junji : défausse deux cartes.", [...hand], 2, 2, "junjiDiscard", { others });
}
defineChoice("junjiDiscard", (_db, state, _p, answer, d) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "graveyard");
  junjiDiscard(state, d.others as number[]);
});
defineChoice("junjiMode", (db, state, player, answer) => {
  if ((answer.mode ?? 0) === 0) return junjiDiscard(state, inOrder(state, player).filter((p) => isOpponent(state, player, p)));
  choose(state, player, "Junji : quelle créature non-Dragon réanimer ?", junjiTargets(db, state), 1, 1, "junjiBack");
});
defineChoice("junjiBack", (db, state, player, answer) => {
  if (reanimate(db, state, answer.iids?.[0], player)) loseLife(state, player, 2);
});

defineCard("Kokusho, the Evening Star", {
  complete: true,
  triggered: [
    {
      label: "Meurt : chaque adversaire perd 5 PV, tu gagnes autant",
      event: "dies",
      fromGraveyard: true,
      condition: meDies,
      resolve: ({ state, controller }) => {
        let total = 0;
        for (const p of opponents(state, controller)) total += loseLife(state, p, 5);
        gainLife(state, controller, total);
      },
    },
  ],
});

defineCard("Razaketh, the Foulblooded", {
  complete: true,
  activated: [
    {
      label: "Payer 2 PV, sacrifier une autre créature : chercher une carte",
      cost: { life: 2, sacrifice: { n: 1, label: "une autre créature", filter: another } },
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Razaketh : une carte à mettre en main" }),
    },
  ],
});

defineCard("Yawgmoth, Thran Physician", {
  complete: true, // protection contre les Humains : characteristics.ts
  activated: [
    {
      label: "Payer 1 PV, sacrifier une autre créature : marqueur -1/-1 (jusqu'à une cible) et piocher",
      cost: { life: 1, sacrifice: { n: 1, label: "une autre créature", filter: another } },
      resolve: ({ db, state, controller }) => {
        const all = state.battlefield.filter((i) => isCreature(data(db, state, i)));
        // Les adversaires d'abord : choix par défaut de l'IA.
        all.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller));
        if (all.length) choose(state, controller, "Yawgmoth : marqueur -1/-1 sur quelle créature (jusqu'à une) ?", all, 0, 1, "yawgCounter");
        drawCards(state, controller, 1);
      },
    },
    {
      label: "{B}{B}, défausser une carte : proliférer",
      cost: { mana: "{B}{B}", discard: 1 },
      resolve: ({ state, controller }) => proliferate(state, controller),
    },
  ],
});
defineChoice("yawgCounter", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && alive(state, iid)) addCounters(state, iid, "-1/-1", 1);
});

defineCard("Valgavoth, Terror Eater", {
  complete: true, // ward (events.ts), exil des cartes adverses (ops.ts), lancement en payant des PV (game/costs.ts, stack.ts)
});
defineKeywordAbility("wardThree", {
  label: "Ward : sacrifier trois permanents non-terrain",
  event: "targeted",
  condition: () => false,
  resolve: ({ db, state, item }) => {
    const ev = item.data?.event as { item?: string } | undefined;
    const target = state.stack.find((s) => s.id === ev?.item);
    if (!target) return;
    const options = battlefieldOf(state, target.controller).filter((i) => !isLand(data(db, state, i.iid))).map((i) => i.iid);
    if (options.length < 3) return void counterItem(db, state, target);
    yesNo(state, target.controller, `Ward : sacrifier trois permanents non-terrain pour que « ${target.label} » ne soit pas contrecarré ?`, "wardThreeAsk", { item: target.id, options });
  },
});
defineChoice("wardThreeAsk", (db, state, player, answer, d) => {
  const target = state.stack.find((s) => s.id === d.item);
  if (!target) return;
  if (!answer.yes) return void counterItem(db, state, target);
  choose(state, player, "Ward : quels trois permanents non-terrain sacrifier ?", (d.options as string[]).filter((i) => alive(state, i)), 3, 3, "wardThreeSac");
});
defineChoice("wardThreeSac", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) sacrificeByName(state, i);
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Circle of the Land Druid", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux meuler quatre cartes",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => yesNo(state, controller, "Circle of the Land Druid : meuler quatre cartes ?", "circleMill"),
    },
    {
      label: "Meurt : une carte de terrain de ton cimetière revient en main",
      event: "dies",
      fromGraveyard: true,
      condition: meDies,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de terrain de ton cimetière", where: (state, db, iid) => isLand(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});
defineChoice("circleMill", (_db, state, player, answer) => {
  if (answer.yes) mill(state, player, 4);
});

const REAVER = "Des cartes de créature arrivent au cimetière depuis ta bibliothèque";
defineCard("Colossal Grave-Reaver", {
  complete: true,
  triggered: [
    {
      label: "Arrive : meuler trois cartes",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => void mill(state, controller, 3),
    },
    {
      label: "Attaque : meuler trois cartes",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => void mill(state, controller, 3),
    },
    {
      label: REAVER,
      event: "toGraveyard",
      condition: (db, state, me, e) =>
        e.from === "library" && e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(data(db, state, e.iid)) && !addToPending(state, me, REAVER, e.iid),
      resolve: ({ state, controller, event }) => {
        const list = (event.iids ?? [event.iid!]).filter((i) => state.cards[i]?.zone === "graveyard");
        choose(state, controller, "Colossal Grave-Reaver : quelle créature mettre sur le champ de bataille ?", list, 1, 1, "reaverBack");
      },
    },
  ],
});
defineChoice("reaverBack", (db, state, player, answer) => void reanimate(db, state, answer.iids?.[0], player));

defineCard("Fiend Artisan", {
  complete: true,
  statics: [
    {
      label: "+1/+1 par carte de créature dans ton cimetière",
      appliesTo: (_db, _s, me, o) => me.iid === o.iid,
      power: (db, state, me) => yardCreatures(db, state, me.controller).length,
      toughness: (db, state, me) => yardCreatures(db, state, me.controller).length,
    },
  ],
  activated: [
    {
      label: "{X}{B/G}, {T}, sacrifier une autre créature : chercher une créature de valeur de mana X ou moins",
      cost: { mana: "{X}{B/G}", tap: true, sacrifice: { n: 1, label: "une autre créature", filter: another } },
      sorcery: true,
      resolve: ({ db, state, controller, x }) => searchLibrary(db, state, controller, (c) => isCreature(c) && c.cmc <= x, { to: "battlefield", prompt: `Fiend Artisan : une créature de valeur de mana ${x} ou moins` }),
    },
  ],
});

defineCard("Hermit Druid", {
  complete: true,
  activated: [
    {
      label: "{G}, {T} : révéler jusqu'à un terrain de base (en main), le reste au cimetière",
      cost: { mana: "{G}", tap: true },
      resolve: ({ db, state, controller }) => {
        const lib = [...state.players[controller].library];
        const at = lib.findIndex((i) => isBasicLand(db, state, i));
        const revealed = at < 0 ? lib : lib.slice(0, at);
        log(state, `Hermit Druid : ${playerName(state, controller)} révèle ${revealed.length + (at < 0 ? 0 : 1)} carte(s)${at < 0 ? "" : ` jusqu'à ${state.cards[lib[at]].name}`}.`);
        if (at >= 0) moveCard(state, lib[at], "hand");
        for (const i of revealed) moveCard(state, i, "graveyard");
      },
    },
  ],
});

defineCard("Protean Hulk", {
  complete: true,
  triggered: [
    {
      label: "Meurt : chercher des créatures de valeur de mana totale 6 ou moins",
      event: "dies",
      fromGraveyard: true,
      condition: meDies,
      resolve: ({ db, state, controller }) => {
        state.events.push({ kind: "search", player: controller });
        const options = state.players[controller].library.filter((i) => isCreature(data(db, state, i)) && data(db, state, i).cmc <= 6);
        options.sort((a, b) => data(db, state, b).cmc - data(db, state, a).cmc);
        if (!options.length) return void shuffle(state, state.players[controller].library);
        choose(state, controller, "Protean Hulk : des créatures de valeur de mana totale 6 ou moins.", options, 0, options.length, "hulk");
      },
    },
  ],
});
defineChoice("hulk", (db, state, player, answer) => {
  let budget = 6;
  const taken: string[] = [];
  for (const i of answer.iids ?? []) {
    const mv = data(db, state, i).cmc;
    if (state.cards[i]?.zone === "library" && mv <= budget) {
      taken.push(i);
      budget -= mv;
    }
  }
  ontoBattlefield(db, state, taken, player);
  shuffle(state, state.players[player].library);
});

defineCard("Satyr Wayfinder", {
  complete: true,
  triggered: [
    {
      label: "Arrive : révéler quatre cartes, un terrain en main, le reste au cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 4);
        log(state, `Satyr Wayfinder : ${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
        const lands = top.filter((i) => isLand(data(db, state, i)));
        if (!lands.length) return top.forEach((i) => moveCard(state, i, "graveyard"));
        choose(state, controller, "Satyr Wayfinder : quel terrain mettre en main ? (aucun = non)", lands, 0, 1, "wayfinder", { top });
      },
    },
  ],
});
defineChoice("wayfinder", (_db, state, _p, answer, d) => {
  const pick = answer.iids?.[0];
  if (pick) moveCard(state, pick, "hand");
  for (const i of d.top as string[]) if (i !== pick && state.cards[i]?.zone === "library") moveCard(state, i, "graveyard");
});

defineCard("Town Greeter", {
  complete: true,
  triggered: [
    {
      label: "Arrive : meuler quatre cartes, un terrain peut revenir en main",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const milled = mill(state, controller, 4).filter((i) => state.cards[i]?.zone === "graveyard" && isLand(data(db, state, i)));
        choose(state, controller, "Town Greeter : quel terrain meulé mettre en main ? (aucun = non)", milled, 0, 1, "greeter");
      },
    },
  ],
});
defineChoice("greeter", (db, state, player, answer) => {
  const pick = answer.iids?.[0];
  if (!pick || state.cards[pick]?.zone !== "graveyard") return;
  moveCard(state, pick, "hand");
  if (subtypes(data(db, state, pick)).includes("Town")) gainLife(state, player, 2);
});

defineCard("Spore Frog", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : prévenir toutes les blessures de combat ce tour-ci",
      cost: { sacrificeSelf: true },
      resolve: ({ state }) => {
        state.combatFog = state.turn;
        log(state, "Toutes les blessures de combat sont prévenues ce tour-ci.");
      },
    },
  ],
});

defineCard("Stinkweed Imp", {
  complete: true, // dragage 5 : ops.ts
  triggered: [
    {
      label: "Blessures de combat à une créature : la détruire",
      event: "damage",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!e.combat && !!e.target,
      resolve: ({ db, state, event }) => {
        if (alive(state, event.target)) destroy(state, db, event.target!);
      },
    },
  ],
});

const DIVINER = "Une autre créature arrive depuis un cimetière";
defineCard("Twilight Diviner", {
  complete: true,
  triggered: [
    {
      label: "Arrive : surveiller 2",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => surveil(state, controller, 2),
    },
    {
      label: DIVINER,
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || c.iid === me.iid || c.controller !== me.controller || !isCreature(cardData(db, c)) || (e.from !== "graveyard" && c.castFrom !== "graveyard")) return false;
        if (addToPending(state, me, DIVINER, c.iid)) return false;
        if (me.activations.diviner === state.turn) return false;
        me.activations.diviner = state.turn;
        return true;
      },
      resolve: ({ state, controller, event }) => {
        const list = (event.iids ?? [event.iid!]).filter((i) => alive(state, i));
        choose(state, controller, "Twilight Diviner : de quelle créature faire un jeton copie ?", list, 1, 1, "diviner");
      },
    },
  ],
});
defineChoice("diviner", (db, state, player, answer) => {
  const inst = alive(state, answer.iids?.[0]);
  if (inst) copyTokens(db, state, player, inst, 1);
});

defineCard("Viridian Emissary", {
  complete: true,
  triggered: [
    {
      label: "Meurt : un terrain de base sur le champ de bataille engagé",
      event: "dies",
      fromGraveyard: true,
      condition: meDies,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /\bBasic\b/.test(c.typeLine) && isLand(c), { to: "battlefield", tapped: true, prompt: "Viridian Emissary : un terrain de base (ou aucun)" }),
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Buried Alive", {
  targets: [],
  summary: "Mettre jusqu'à trois cartes de créature de ta bibliothèque au cimetière.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c), { to: "graveyard", max: 3, prompt: "Buried Alive : jusqu'à trois créatures à mettre au cimetière" }),
});
spell("Entomb", {
  targets: [],
  summary: "Mettre une carte de ta bibliothèque au cimetière.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, () => true, { to: "graveyard", prompt: "Entomb : une carte à mettre au cimetière" }),
});
function exhumeNext(db: CardDb, state: GameState, rest: number[], chosen: string[]) {
  const [who, ...others] = rest;
  if (who === undefined) return ontoBattlefield(db, state, chosen);
  const options = yardCreatures(db, state, who).sort((a, b) => data(db, state, b).cmc - data(db, state, a).cmc);
  if (!options.length) return exhumeNext(db, state, others, chosen);
  choose(state, who, "Exhume : quelle créature de ton cimetière revient ?", options, 1, 1, "exhume", { others, chosen });
}
defineChoice("exhume", (db, state, _p, answer, d) => exhumeNext(db, state, d.others as number[], [...(d.chosen as string[]), ...(answer.iids ?? [])]));
spell("Exhume", {
  targets: [],
  summary: "Chaque joueur renvoie une carte de créature de son cimetière sur le champ de bataille.",
  resolve: ({ db, state }) => exhumeNext(db, state, inOrder(state, state.activePlayer), []),
});

spell(
  "Lethal Scheme",
  {
    targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
    summary: "Détruire une créature ou un planeswalker ; chaque créature ayant convoqué ce sort complote.",
    resolve: ({ db, state, controller, source, targets }) => {
      const iid = targetCard(targets[0]);
      if (iid && alive(state, iid)) destroy(state, db, iid);
      const helpers = source?.convoked?.turn === state.turn ? source.convoked.iids : [];
      if (source) delete state.cards[source.iid]?.convoked;
      conniveNext(state, controller, helpers, 1);
    },
  },
  { activated: [convoke] },
);
/** Conniver X, créature par créature. */
function conniveNext(state: GameState, player: number, iids: string[], x: number) {
  const [iid, ...rest] = iids;
  if (!iid) return;
  if (!alive(state, iid)) return conniveNext(state, player, rest, x);
  drawCards(state, player, x);
  const hand = state.players[player].hand;
  if (!hand.length) return conniveNext(state, player, rest, x);
  choose(state, player, `Conniver (${state.cards[iid].name}) : défausse ${Math.min(x, hand.length)} carte(s).`, [...hand], x, x, "conniveX", { iid, rest, x });
}
defineChoice("conniveX", (db, state, player, answer, d) => {
  const picked = answer.iids ?? [];
  const nonland = picked.filter((i) => !isLand(data(db, state, i))).length;
  for (const i of picked) moveCard(state, i, "graveyard");
  const iid = d.iid as string;
  if (nonland && alive(state, iid)) addCounters(state, iid, "+1/+1", nonland);
  conniveNext(state, player, d.rest as string[], d.x as number);
});

spell("Natural Order", {
  targets: [],
  additional: { label: "une créature verte à sacrifier", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) && cardData(db, i).colors.includes("G") },
  summary: "Sacrifier une créature verte : chercher une créature verte et la mettre sur le champ de bataille.",
  resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c) && c.colors.includes("G"), { to: "battlefield", prompt: "Natural Order : une créature verte" }),
});

defineCard("Pattern of Rebirth", {
  complete: true,
  triggered: [
    {
      label: "La créature enchantée meurt : chercher une créature",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => !!e.iids?.includes(me.iid),
      resolve: ({ db, state, controller, event }) => {
        const who = event.snapshot?.controller ?? controller;
        searchLibrary(db, state, who, (c) => isCreature(c), { to: "battlefield", prompt: "Pattern of Rebirth : une créature (ou aucune)" });
      },
    },
  ],
});

defineCard("Ripples of Undeath", {
  complete: true,
  triggered: [
    {
      label: "Ta première phase principale : meuler trois cartes, en reprendre une",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => {
        const milled = mill(state, controller, 3);
        if (milled.length && state.players[controller].life >= 3) yesNo(state, controller, "Ripples of Undeath : payer {1} et 3 PV pour reprendre une des cartes meulées ?", "ripplesPay", { milled });
      },
    },
  ],
});
defineChoice("ripplesPay", (db, state, player, answer, d) => {
  if (!answer.yes || state.players[player].life < 3) return;
  const list = (d.milled as string[]).filter((i) => state.cards[i]?.zone === "graveyard");
  if (!list.length) return;
  try {
    payMana(db, state, player, "{1}", 0, "Ripples of Undeath");
  } catch {
    return;
  }
  payLife(state, player, 3);
  choose(state, player, "Ripples of Undeath : quelle carte mettre en main ?", list, 1, 1, "ripplesTake");
});
defineChoice("ripplesTake", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Dakmor Salvage", { complete: true, etb: { tapped: true } }); // dragage 2 : ops.ts

defineCard("Spymaster's Vault", {
  complete: true,
  etb: { untappedIf: (db, state, controller) => battlefieldOf(state, controller).some((i) => hasLandType(db, state, i, "Swamp")) },
  activated: [
    {
      label: "{B}, {T} : une de tes créatures complote X (créatures mortes ce tour-ci)",
      cost: { mana: "{B}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, targets }) => {
        const x = state.players.reduce((n, p) => n + (p.creaturesDied?.turn === state.turn ? p.creaturesDied.n : 0), 0);
        const iid = targetCard(targets[0]);
        if (iid && x > 0) conniveNext(state, controller, [iid], x);
      },
    },
  ],
});
