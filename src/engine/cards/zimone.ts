// Cartes du deck « Zimone, Infinite Analyst » de Stéphane (ajout du 2026-12-11) : sorts avec {X}, Hydres, marqueurs +1/+1, flash.
// Règles générales ajoutées au moteur pour ces cartes :
// - game/stack.ts : suivi des sorts lancés avec {X} dans leur coût de mana (Player.xSpellCast : Zimone) ;
// - cardScripts.ts : selfColored (mana coloré retiré de son propre coût : Even the Score) ;
// - game/lands.ts : mana de Gwenna (deux mana répartis comme on veut, réservés aux créatures) ;
// - ops.ts : Benevolent Hydra (un marqueur +1/+1 de plus sur les autres créatures) ;
// - cards/lib : clones (enterAsCopy), sorts à modes (modalSpell), répartition (distribute), phasage, créatures face cachée.
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, costOf, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isCreature, isInstant, isLand, isPermanentCard, isSorcery, power } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { copySpell, offerNewTargets } from "../game.ts";
import { abilityByKey } from "../events.ts";
import { addCounters, drawCards, gainLife, log, moveCard, opponents, playerName, random, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, convoke, creaturesOf, make, self, spell, targetCard, targetOptions } from "./lib/index.ts";
import { counterUnlessPays, defineDistribution, distribute, enterAsCopy, FIGHT_TARGETS, fight, modalSpell, phaseOut, targetSpellItem } from "./lib/index.ts";
import { connive, filterMana, morphSpell, scry, warpSpell } from "./lib/index.ts";

// ───────────────────────── Aides ─────────────────────────

const hasX = (card: { manaCost: string }) => /\{X\}/.test(card.manaCost.split(" // ")[0]);
const countersOf = (inst: CardInstance | undefined, kind = "+1/+1") => inst?.counters[kind] ?? 0;
const mine = (me: CardInstance, o: CardInstance | undefined) => !!o && o.controller === me.controller && o.zone === "battlefield";

/** Sorts de permanent ou d'éphémère/rituel lancés par le contrôleur de `me`. */
const youCast = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; player?: number }) => {
  const s = e.iid ? state.cards[e.iid] : undefined;
  return e.player === me.controller && !!s && s.zone === "stack" ? cardData(db, s) : null;
};

/** Marqueurs +1/+1 sur les créatures, comme au moment de l'arrivée : X (Hydres, Ravenous). */
const xCounters = { counters: (_db: CardDb, _s: GameState, _i: CardInstance, x: number) => x };

/** Ravenous : si X vaut 5 ou plus, on pioche une carte à l'arrivée. */
const ravenous: TriggeredAbility = {
  label: "Ravenous : si X vaut 5 ou plus, pioche une carte",
  event: "etb",
  condition: self,
  resolve: ({ state, controller, source }) => {
    if ((source?.castX ?? 0) >= 5) drawCards(state, controller, 1);
  },
};

const SNAKE = tokenDef("Snake", "Token Creature — Snake", 1, 1, ["G"]);
const TYRANID = tokenDef("Tyranid", "Token Creature — Tyranid", 1, 1, ["G"]);

// ───────────────────────── Zimone ─────────────────────────

defineCard("Zimone, Infinite Analyst", {
  complete: true,
  costReductions: [
    {
      label: "Le premier sort avec {X} de chaque tour coûte {1} de moins par marqueur +1/+1 sur Zimone",
      amount: (db, state, me, spellInst) => {
        const x = state.players[me.controller].xSpellCast;
        if (x?.turn === state.turn && x.n > 0) return 0;
        return hasX(cardData(db, spellInst)) ? countersOf(me) : 0;
      },
    },
  ],
  triggered: [
    {
      label: "Tu lances ton premier sort avec {X} du tour : deux marqueurs +1/+1 sur Zimone",
      event: "cast",
      condition: (db, state, me, e) => {
        const card = youCast(db, state, me, e);
        return !!card && hasX(card) && state.players[me.controller].xSpellCast?.n === 1;
      },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 2);
      },
    },
  ],
});

// ───────────────────────── Clones ─────────────────────────

defineCard("Altered Ego", {
  complete: true, // « ne peut pas être contrecarré » : géré par le moteur
  etb: xCounters,
  spell: enterAsCopy("Altered Ego", {
    filter: () => true,
    prompt: "Altered Ego : quelle créature copier ? (aucune : elle reste une 0/0 avec ses marqueurs)",
    summary: "Arrive avec X marqueurs +1/+1 en plus ; peut arriver en tant que copie d'une créature.",
  }),
});

defineCard("Mockingbird", {
  complete: true,
  spell: enterAsCopy("Mockingbird", {
    filter: (db, _s, model, me) => cardData(db, model).cmc <= Object.values(me.manaSpent ?? {}).reduce((n, k) => n + (k ?? 0), 0),
    prompt: "Mockingbird : quelle créature copier (valeur de mana au plus égale au mana dépensé) ?",
    modify: (card) => {
      card.typeLine = card.typeLine.includes("—") ? (card.typeLine.includes("Bird") ? card.typeLine : `${card.typeLine} Bird`) : `${card.typeLine} — Bird`;
      if (!card.keywords.includes("Flying")) card.keywords = [...card.keywords, "Flying"];
    },
    summary: "Peut arriver en tant que copie d'une créature de valeur de mana au plus égale au mana dépensé ; c'est un Oiseau et elle a le vol.",
  }),
});

// ───────────────────────── Hydres et créatures à marqueurs ─────────────────────────

defineCard("Voracious Hydra", {
  complete: true,
  etb: xCounters,
  triggered: [
    {
      label: "Arrive : double les marqueurs +1/+1, ou combat contre une créature que tu ne contrôles pas",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Voracious Hydra : choisis un mode.", modes: ["Double le nombre de marqueurs +1/+1 sur elle", "Elle combat une créature que tu ne contrôles pas"], key: "vorHydra", data: { iid: source?.iid } }),
    },
  ],
});
defineChoice("vorHydra", (db, state, player, answer, data) => {
  const me = alive(state, data.iid as string);
  if (!me) return;
  if ((answer.mode ?? 0) === 0) {
    const n = countersOf(me);
    if (n > 0) addCounters(state, me.iid, "+1/+1", n);
    log(state, `Voracious Hydra double ses marqueurs +1/+1.`);
    return;
  }
  const options = targetOptions(db, state, { kind: "creatureOpponent", label: "" }, player, me.iid);
  choose(state, player, "Voracious Hydra : contre quelle créature se bat-elle ?", options, 1, 1, "vorHydraFight", { iid: me.iid });
});
defineChoice("vorHydraFight", (db, state, _p, answer, data) => {
  fight(db, state, data.iid as string, answer.iids?.[0]);
});

defineCard("Benevolent Hydra", {
  complete: true, // le marqueur de plus sur les autres créatures : géré par le moteur (ops.ts, extraCounters)
  etb: xCounters,
  activated: [
    {
      label: "{T}, retire un marqueur +1/+1 : un marqueur +1/+1 sur une autre créature que tu contrôles",
      cost: { tap: true, removeCounters: { kind: "+1/+1", n: 1 } },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_state, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Hooded Hydra", {
  complete: true,
  etb: xCounters,
  spell: morphSpell("{3}{G}{G}", "Arrive avec X marqueurs +1/+1. Métamorphose {3}{G}{G} : face cachée pour {3} ; retournée, elle reçoit cinq marqueurs +1/+1."),
  turnedUp: (_db, state, inst) => addCounters(state, inst.iid, "+1/+1", 5),
  triggered: [
    {
      label: "Meurt : un Serpent 1/1 vert par marqueur +1/+1 qu'elle portait",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => make(state, controller, SNAKE, countersOf(event.snapshot)),
    },
  ],
});

defineCard("Broodguard Elite", {
  complete: true,
  etb: xCounters,
  spell: warpSpell("{X}{G}", "Arrive avec X marqueurs +1/+1. Distorsion {X}{G}."),
  triggered: [
    {
      label: "Quitte le champ de bataille : ses marqueurs vont sur une créature que tu contrôles",
      event: "leaves",
      condition: self,
      fromGraveyard: true,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, event, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || !event.snapshot) return;
        for (const [kind, n] of Object.entries(event.snapshot.counters)) if (n > 0) addCounters(state, t.iid, kind, n);
        log(state, `Les marqueurs de ${event.snapshot.name} passent sur ${t.name}.`);
      },
    },
  ],
});

defineCard("Broodlord", {
  complete: true,
  etb: xCounters,
  triggered: [
    ravenous,
    {
      label: "Télépathie de la couvée : répartis X marqueurs +1/+1 entre d'autres créatures que tu contrôles",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const x = source?.castX ?? 0;
        if (x <= 0) return;
        const options = creaturesOf(db, state, controller).filter((i) => i.iid !== source?.iid).map((i) => i.iid);
        choose(state, controller, `Broodlord : choisis les autres créatures qui reçoivent des marqueurs (${x} à répartir, au moins 1 chacune).`, options, 0, Math.min(x, options.length), "broodlordPick", { x });
      },
    },
  ],
});
defineChoice("broodlordPick", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  if (iids.length) distribute(db, state, player, data.x as number, iids, "Broodlord", "counters");
});
defineDistribution("counters", (_db, state, _p, iids, amounts) => {
  iids.forEach((iid, i) => {
    if (alive(state, iid) && amounts[i] > 0) addCounters(state, iid, "+1/+1", amounts[i]);
  });
});

defineCard("Tervigon", {
  complete: true,
  etb: xCounters,
  triggered: [
    ravenous,
    {
      label: "Blesse un joueur au combat : autant de jetons Tyranide 1/1 verts",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => make(state, controller, TYRANID, event.amount ?? 0),
    },
  ],
});

defineCard("Tyrant Guard", {
  complete: true,
  etb: xCounters,
  triggered: [ravenous],
  activated: [
    {
      label: "Sacrifie-la : tes créatures avec des marqueurs ont la défense talismanique et l'indestructible jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          if (Object.values(c.counters).some((n) => n > 0)) c.grants.push("Hexproof", "Indestructible");
        }
      },
    },
  ],
});

defineCard("Marketback Walker", {
  complete: true,
  etb: xCounters,
  activated: [
    {
      label: "{4} : un marqueur +1/+1 sur cette créature",
      cost: { mana: "{4}" },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
  ],
  triggered: [
    {
      label: "Meurt : pioche une carte par marqueur +1/+1 qu'elle portait",
      event: "dies",
      condition: self,
      fromGraveyard: true,
      resolve: ({ state, controller, event }) => {
        const n = countersOf(event.snapshot);
        if (n > 0) drawCards(state, controller, n);
      },
    },
  ],
});

defineCard("Rampaging Yao Guai", {
  complete: true,
  etb: xCounters,
  triggered: [
    {
      label: "Arrive : détruit des artefacts et/ou enchantements de valeur de mana totale X ou moins",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const x = source?.castX ?? 0;
        const options = state.battlefield.filter((i) => {
          const c = state.cards[i];
          if (!c || c.iid === source?.iid) return false;
          const card = cardData(db, c);
          return (card.typeLine.includes("Artifact") || card.typeLine.includes("Enchantment")) && card.cmc <= x;
        });
        if (options.length) choose(state, controller, `Rampaging Yao Guai : choisis des artefacts et/ou enchantements (valeur de mana totale ${x} ou moins).`, options, 0, options.length, "yaoGuai", { x });
      },
    },
  ],
});
defineChoice("yaoGuai", (db, state, player, answer, data) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  const total = iids.reduce((n, i) => n + cardData(db, state.cards[i]).cmc, 0);
  if (total > (data.x as number)) {
    const options = state.battlefield.filter((i) => {
      const card = state.cards[i] && cardData(db, state.cards[i]);
      return card && (card.typeLine.includes("Artifact") || card.typeLine.includes("Enchantment")) && card.cmc <= (data.x as number);
    });
    choose(state, player, `La valeur de mana totale dépasse ${data.x} : choisis de nouveau.`, options, 0, options.length, "yaoGuai", data);
    return;
  }
  for (const iid of iids) {
    const inst = alive(state, iid);
    if (inst) moveCard(state, iid, "graveyard");
  }
  if (iids.length) log(state, `${playerName(state, player)} détruit ${iids.map((i) => state.cards[i]?.name).join(", ")}.`);
});

// ───────────────────────── Sorts avec {X} ─────────────────────────

spell("Biomass Mutation", {
  targets: [],
  summary: "Tes créatures ont une force et une endurance de base de X/X jusqu'à la fin du tour.",
  resolve: ({ db, state, controller, x }) => {
    for (const c of creaturesOf(db, state, controller)) c.baseXY = x;
    log(state, `Les créatures de ${playerName(state, controller)} ont une force et une endurance de base de ${x}/${x} jusqu'à la fin du tour.`);
    void db;
  },
});

spell("Blue Sun's Zenith", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Un joueur pioche X cartes. Mélange ce sort dans la bibliothèque de son propriétaire.",
  resolve: ({ state, targets, item, x }) => {
    const t = targets[0];
    if (t?.kind === "player" && !state.players[t.player].lost) drawCards(state, t.player, x);
    const inst = item.iid ? state.cards[item.iid] : undefined;
    if (inst?.zone === "stack") {
      moveCard(state, inst.iid, "library");
      shuffle(state, state.players[inst.owner].library);
      log(state, "Blue Sun's Zenith est mélangé dans la bibliothèque de son propriétaire.");
    }
  },
});

spell("Mathemagics", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Un joueur pioche 2^X cartes.",
  resolve: ({ state, targets, x }) => {
    const t = targets[0];
    if (t?.kind === "player" && !state.players[t.player].lost) drawCards(state, t.player, 2 ** x);
  },
});

spell("Transcendent Message", {
  targets: [],
  summary: "Convocation. Pioche X cartes.",
  resolve: ({ state, controller, x }) => drawCards(state, controller, x),
}, { activated: [convoke] });

spell("Even the Score", {
  targets: [],
  summary: "Coûte {U}{U}{U} de moins si un adversaire a pioché au moins quatre cartes ce tour-ci. Pioche X cartes.",
  resolve: ({ state, controller, x }) => drawCards(state, controller, x),
}, {
  selfColored: (_db, state, player) => (opponents(state, player).some((o) => (state.players[o].drawnThisTurn ?? 0) >= 4) ? ["U", "U", "U"] : []),
});

spell("Diviner's Portent", {
  targets: [],
  summary: "Lance un d20 et ajoute le nombre de cartes en main. 1–14 : pioche X cartes. 15 ou plus : regard X, puis pioche X cartes.",
  resolve: ({ state, controller, x }) => {
    const roll = Math.floor(random(state) * 20) + 1;
    const total = roll + state.players[controller].hand.length;
    log(state, `${playerName(state, controller)} lance un d20 : ${roll} + ${state.players[controller].hand.length} carte(s) en main = ${total}.`);
    if (total >= 15) scry(state, controller, x, { draw: x });
    else drawCards(state, controller, x);
  },
});

spell("Condescend", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Contrecarre un sort à moins que son contrôleur paie {X}. Regard 2.",
  resolve: ({ state, controller, targets, x }) => {
    if (x > 0) counterUnlessPays(state, targetSpellItem(state, targets[0]), `{${x}}`, "Condescend");
    scry(state, controller, 2);
  },
});

spell("Decisive Denial", modalSpell({
  cost: "{G}{U}",
  pick: 1,
  instant: true,
  summary: "Choisis un mode : une créature que tu contrôles combat une créature que tu ne contrôles pas ; ou contrecarre un sort non-créature à moins que son contrôleur paie {3}.",
  modes: [
    { name: "combat", targets: FIGHT_TARGETS, run: ({ db, state }, t) => void fight(db, state, targetCard(t[0]), targetCard(t[1])) },
    {
      name: "contresort",
      targets: [{ kind: "spell", label: "Cible : un sort non-créature", where: (state, db, iid) => !isCreature(cardData(db, state.cards[iid])) }],
      run: ({ state }, t) => counterUnlessPays(state, targetSpellItem(state, t[0]), "{3}", "Decisive Denial"),
    },
  ],
}));

spell("Repulsive Mutation", {
  targets: [
    { kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" },
    { kind: "spell", label: "Cible : un sort (facultatif)" },
  ],
  summary: "X marqueurs +1/+1 sur une créature, puis contrecarre jusqu'à un sort à moins que son contrôleur paie la plus grande force parmi tes créatures.",
  resolve: ({ db, state, controller, targets, x }) => {
    const c = alive(state, targetCard(targets[0]));
    if (c && x > 0) addCounters(state, c.iid, "+1/+1", x);
    const best = Math.max(0, ...creaturesOf(db, state, controller).map((i) => power(db, state, i)));
    const item = targetSpellItem(state, targets[1]);
    if (item && best > 0) counterUnlessPays(state, item, `{${best}}`, "Repulsive Mutation");
  },
});

spell("Serene Sunset", {
  targets: [],
  summary: "Prévient toutes les blessures de combat que X créatures ciblées infligeraient ce tour-ci.",
  resolve: ({ db, state, controller, x }) => {
    const options = state.battlefield.filter((i) => state.cards[i] && isCreature(cardData(db, state.cards[i])) && !state.cards[i].grants.includes("NoCombatDamageDealt"));
    const n = Math.min(x, options.length);
    if (n > 0) choose(state, controller, `Serene Sunset : choisis ${n} créature(s) : elles n'infligeront pas de blessures de combat ce tour-ci.`, options, n, n, "sereneSunset");
    void db;
  },
});
defineChoice("sereneSunset", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) {
    const c = alive(state, iid);
    if (!c) continue;
    c.grants.push("NoCombatDamageDealt");
    log(state, `${c.name} n'infligera pas de blessures de combat ce tour-ci.`);
  }
});

spell("Change of Plans", {
  targets: [],
  summary: "X créatures que tu contrôles conniveront ; tu peux en faire passer n'importe quel nombre hors phase.",
  resolve: ({ db, state, controller, x }) => {
    const options = creaturesOf(db, state, controller).map((i) => i.iid);
    const n = Math.min(x, options.length);
    if (n > 0) choose(state, controller, `Change of Plans : choisis ${n} créature(s) qui conniveront.`, options, n, n, "changeOfPlans");
    void db;
  },
});
defineChoice("changeOfPlans", (_db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => alive(state, i));
  for (const iid of iids) connive(state, player, iid);
  choose(state, player, "Change of Plans : lesquelles passent hors phase ? (jusqu'à ton prochain tour)", iids, 0, iids.length, "changeOfPlansPhase");
});
defineChoice("changeOfPlansPhase", (_db, state, player, answer) => phaseOut(state, player, answer.iids ?? []));

spell("Epiphany at the Drownyard", {
  targets: [],
  summary: "Révèle les X+1 cartes du dessus de ta bibliothèque et sépare-les en deux piles. Un adversaire choisit une pile : elle va dans ta main, l'autre dans ton cimetière.",
  resolve: ({ state, controller, x }) => {
    const top = state.players[controller].library.slice(0, x + 1);
    if (!top.length) return;
    log(state, `${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
    choose(state, controller, "Epiphany at the Drownyard : choisis les cartes de la première pile (les autres forment la seconde).", top, 0, top.length, "epiphanySplit", { top });
  },
});
defineChoice("epiphanySplit", (_db, state, player, answer, data) => {
  const top = (data.top as string[]).filter((i) => state.cards[i]?.zone === "library");
  const a = (answer.iids ?? []).filter((i) => top.includes(i));
  const b = top.filter((i) => !a.includes(i));
  const opps = opponents(state, player);
  if (!opps.length) return epiphanyTake(state, player, a, b, 0);
  if (opps.length === 1) return epiphanyAsk(state, player, opps[0], a, b);
  ask(state, { kind: "chooseMode", player, prompt: "Epiphany at the Drownyard : quel adversaire choisit une pile ?", modes: opps.map((o) => playerName(state, o)), key: "epiphanyOpp", data: { a, b, opps } });
});
defineChoice("epiphanyOpp", (_db, state, player, answer, data) => epiphanyAsk(state, player, (data.opps as number[])[answer.mode ?? 0], data.a as string[], data.b as string[]));
function epiphanyAsk(state: GameState, player: number, opp: number, a: string[], b: string[]) {
  const names = (l: string[]) => (l.length ? l.map((i) => state.cards[i].name).join(", ") : "aucune carte");
  ask(state, { kind: "chooseMode", player: opp, prompt: "Epiphany at the Drownyard : quelle pile va dans la main de son lanceur ?", modes: [`Pile 1 : ${names(a)}`, `Pile 2 : ${names(b)}`], key: "epiphanyPile", data: { a, b, player } });
}
defineChoice("epiphanyPile", (_db, state, _p, answer, data) => epiphanyTake(state, data.player as number, data.a as string[], data.b as string[], answer.mode ?? 0));
function epiphanyTake(state: GameState, player: number, a: string[], b: string[], pile: number) {
  const [hand, yard] = pile === 0 ? [a, b] : [b, a];
  for (const iid of hand) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "hand");
  for (const iid of yard) if (state.cards[iid]?.zone === "library") moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} prend ${hand.length} carte(s) en main ; ${yard.length} carte(s) vont au cimetière.`);
}

spell("Inscription of Abundance", modalSpell({
  cost: "{1}{G}",
  pick: 1,
  instant: true,
  combos: [[0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]],
  costOf: (combo) => (combo.length > 1 ? "{3}{G}{G}" : null),
  summary: "Kicker {2}{G}. Choisis un mode (ou n'importe quel nombre si le sort est kické) : deux marqueurs +1/+1 ; un joueur gagne X PV (X = plus grande force parmi ses créatures) ; une créature que tu contrôles combat une créature que tu ne contrôles pas.",
  modes: [
    {
      name: "deux marqueurs +1/+1",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      run: ({ state }, t) => {
        const c = alive(state, targetCard(t[0]));
        if (c) addCounters(state, c.iid, "+1/+1", 2);
      },
    },
    {
      name: "gain de PV",
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      run: ({ db, state }, t) => {
        const p = t[0];
        if (p?.kind !== "player") return;
        const best = Math.max(0, ...creaturesOf(db, state, p.player).map((i) => power(db, state, i)));
        gainLife(state, p.player, best);
      },
    },
    { name: "combat", targets: FIGHT_TARGETS, run: ({ db, state }, t) => void fight(db, state, targetCard(t[0]), targetCard(t[1])) },
  ],
}));

// ───────────────────────── Flash, mana et enchantements ─────────────────────────

const flashSpells = (label: string) => ({
  label,
  appliesTo: (_db: CardDb, _s: GameState, me: CardInstance, other: CardInstance) => other.zone !== "battlefield" && other.owner === me.controller,
  flash: true,
});

defineCard("Leyline of Anticipation", { complete: true, statics: [flashSpells("Tu peux lancer des sorts comme s'ils avaient le flash")] }); // « début de partie sur le champ de bataille » : géré par le moteur
defineCard("Vedalken Orrery", { complete: true, statics: [flashSpells("Tu peux lancer des sorts comme s'ils avaient le flash")] });
defineCard("High Fae Trickster", { complete: true, statics: [flashSpells("Tu peux lancer des sorts comme s'ils avaient le flash")] });

defineCard("Gwenna, Eyes of Gaea", {
  complete: true, // le mana de Gwenna : géré par le moteur (manaOptions)
  triggered: [
    {
      label: "Tu lances un sort de créature de force 5 ou plus : un marqueur +1/+1 sur Gwenna, puis elle se dégage",
      event: "cast",
      condition: (db, state, me, e) => {
        const card = youCast(db, state, me, e);
        return !!card && isCreature(card) && (parseInt(card.power ?? "0", 10) || 0) >= 5;
      },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        me.tapped = false;
        state.events.push({ kind: "untapped", iid: me.iid, player: me.controller });
        state.events.push({ kind: "permanentUntapped", iid: me.iid, player: me.controller });
      },
    },
  ],
});

defineCard("Overflowing Basin", {
  complete: true,
  activated: [filterMana("{1}, {T} : ajoute {G}{U}", "{1}", ["G", "U"])],
});

defineCard("Wilderness Reclamation", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : dégage tous tes terrains",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        for (const l of battlefieldOf(state, controller).filter((i) => isLand(cardData(db, i)) && i.tapped)) {
          l.tapped = false;
          state.events.push({ kind: "untapped", iid: l.iid, player: controller });
          state.events.push({ kind: "permanentUntapped", iid: l.iid, player: controller });
        }
        log(state, `${playerName(state, controller)} dégage ses terrains.`);
      },
    },
  ],
});

// ───────────────────────── Unbound Flourishing ─────────────────────────

defineCard("Unbound Flourishing", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort de permanent avec {X} dans son coût : double la valeur de X",
      event: "cast",
      condition: (db, state, me, e) => {
        const card = youCast(db, state, me, e);
        return !!card && isPermanentCard(card) && hasX(card);
      },
      resolve: ({ state, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item) return;
        item.x *= 2;
        item.label = item.label.replace(/ \(X=\d+\)/, ` (X=${item.x})`);
        log(state, `Unbound Flourishing double X : ${item.x}.`);
      },
    },
    {
      label: "Tu lances un éphémère ou un rituel avec {X} dans son coût : copie-le (nouvelles cibles possibles)",
      event: "cast",
      condition: (db, state, me, e) => {
        const card = youCast(db, state, me, e);
        return !!card && (isInstant(card) || isSorcery(card)) && hasX(card);
      },
      resolve: ({ db, state, controller, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!item) return;
        const copy = copySpell(state, item, controller);
        offerNewTargets(db, state, controller, [copy.id]);
      },
    },
    {
      label: "Tu actives une capacité avec {X} dans son coût d'activation : copie-la (nouvelles cibles possibles)",
      event: "activated",
      condition: (db, state, me, e) => {
        const item = state.stack.find((s) => s.id === e.item);
        if (!item?.ability || item.controller !== me.controller) return false;
        const src = item.source ? state.cards[item.source] : undefined;
        const ab = abilityByKey(db, state, item.ability, item.source);
        if (!ab || !src || !("cost" in ab)) return false;
        return !!costOf(db, state, ab as ActivatedAbility, src).mana?.includes("{X}");
      },
      resolve: ({ db, state, controller, event }) => {
        const item = state.stack.find((s) => s.id === event.item);
        if (!item) return;
        const copy = copySpell(state, item, controller);
        offerNewTargets(db, state, controller, [copy.id]);
      },
    },
  ],
});
