// Cartes du deck « Superfriends » (commandants Kasmina, Enigma Sage et Tam, the Possibility) de Stéphane (ajout du 2026-12-18) :
// planeswalkers, serments (Oath), emblèmes.
// Règles générales ajoutées au moteur pour ces cartes :
// - game/abilities.ts : plusieurs capacités de loyauté par tour (Oath of Teferi, Comet, The Chain Veil), capacités de loyauté à vitesse
//   d'éphémère (Teferi, Master of Time ; The Wandering Emperor), [+1] supplémentaire de Carth the Lion, capacités de loyauté des autres
//   planeswalkers (Nicol Bolas, Dragon-God), événement « activated » avec `loyalty` (Ajani Unrelenting) ;
// - cardScripts.ts / events.ts / characteristics.ts : emblèmes à capacité déclenchée et à effet continu ;
// - game/combat.ts : une seule créature par planeswalker (The Eternal Wanderer, Tomik), Onakke Oathkeeper, Jace, Multiverse Architect ;
// - game/costs.ts : emblème de Tamiyo (sorts gratuits), Teferi, Time Raveler, Oath of Nissa ;
// - CardInstance.typeOverride : Vraska, Betrayal's Sting (devient un Trésor) ; Compleated (loyauté en moins).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemStatic, defineEmblemTrigger, defineKeywordAbility, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isPlaneswalker, isSorcery, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game.ts";
import { addCounters, addPoison, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, loyaltyGain, moveCard, opponents, playerName, random, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, controlsCommander, delay, payGeneric, self, spell, targetCard } from "./lib/base.ts";
import { phaseOut } from "./lib/common.ts";
import { proliferate } from "./lib/actions.ts";
import { putOnto } from "./lib/keywords.ts";
import { orderCards } from "./lib/library.ts";
import { flicker, reanimate } from "./lib/zones.ts";

// ───────────────────────── Aides ─────────────────────────

const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const CLUE = tokenDef("Clue", "Token Artifact — Clue", null, null, [], [], "{2}, Sacrifice this artifact: Draw a card.");
const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const SAMURAI = tokenDef("Samurai", "Token Creature — Samurai", 2, 2, ["W"], ["Double strike"]);
const SAMURAI_VIGILANCE = tokenDef("Samurai", "Token Creature — Samurai", 2, 2, ["W"], ["Vigilance"]);
const KOR_ALLY = tokenDef("Kor Ally", "Token Creature — Kor Ally", 1, 1, ["W"]);
const ILLUSION = tokenDef("Illusion", "Token Creature — Illusion", 1, 1, ["U"]);
const SQUIRREL = tokenDef("Squirrel", "Token Creature — Squirrel", 1, 1, ["G"]);
const FRACTAL = tokenDef("Fractal", "Token Creature — Fractal", 0, 0, ["G", "U"]);
const CADET = tokenDef("Cadet", "Token Creature — Wizard Soldier", 2, 2);
const WIZARD = tokenDef("Wizard", "Token Creature — Wizard", 1, 1, ["R"], [], "{T}: Add {R}. Spend this mana only to cast a planeswalker spell.");
const JACE_TOKEN: Card = (() => {
  const def = tokenDef("Jace", "Token Legendary Planeswalker — Jace", null, null, ["U"], [], "[−1]: Surveil 1.\n[−3]: Draw a card.");
  def.loyalty = "0";
  return def;
})();

const isPW = (db: CardDb, inst: CardInstance) => isPlaneswalker(cardData(db, inst));
const pwsOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isPW(db, i));
const creaturesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i)));
const loyaltyOf = (inst: CardInstance) => inst.counters.loyalty ?? 0;
const stackItemOf = (state: GameState, id: string) => state.stack.find((s) => s.id === id);

/** Planeswalker : [+N] ou [−N] au milieu d'un effet (Comet). */
function adjustLoyalty(state: GameState, player: number, inst: CardInstance, n: number) {
  inst.counters.loyalty = Math.max(0, loyaltyOf(inst) + (n > 0 ? loyaltyGain(state, player, n) : n));
}

/** Types de planeswalker (sous-types) parmi les planeswalkers d'un joueur (Tam). */
function planeswalkerTypes(db: CardDb, state: GameState, player: number): number {
  const types = new Set<string>();
  for (const i of pwsOf(db, state, player)) for (const t of (cardData(db, i).typeLine.split(" — ")[1] ?? "").split(" ")) if (t) types.add(t);
  return types.size;
}

/** Mettre ces cartes sur le dessus de la bibliothèque : la première de la liste finit tout en haut. */
function putOnTop(state: GameState, player: number, iids: string[]) {
  for (const iid of [...iids].reverse()) {
    if (state.cards[iid]?.zone === "hand" || state.cards[iid]?.zone === "graveyard" || state.cards[iid]?.zone === "library") {
      moveCard(state, iid, "library");
    }
  }
  log(state, `${playerName(state, player)} met ${iids.length} carte(s) sur le dessus de sa bibliothèque.`);
}

const askMode = (state: GameState, player: number, prompt: string, modes: string[], key: string, data: Record<string, unknown> = {}) =>
  ask(state, { kind: "chooseMode", player, prompt, modes, key, data });

/** Choix de X (de 0 à `max`, du plus grand au plus petit : le choix par défaut est le plus grand). */
function askX(state: GameState, player: number, prompt: string, max: number, key: string, data: Record<string, unknown>) {
  askMode(state, player, prompt, Array.from({ length: max + 1 }, (_, i) => `X = ${max - i}`), key, { ...data, max });
}

/** Aide : cartes révélées parmi les N premières, filtre, le reste au-dessous. */
function lookTop(db: CardDb, state: GameState, player: number, n: number, filter: (card: Card) => boolean, prompt: string, key: string) {
  const top = state.players[player].library.slice(0, n);
  log(state, `${playerName(state, player)} regarde ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
  const options = top.filter((i) => filter(cardData(db, state.cards[i])));
  if (!options.length) {
    for (const i of top) moveCard(state, i, "library", "bottom");
    return;
  }
  choose(state, player, prompt, options, 0, 1, key, { top });
}

defineChoice("sfLookTopRest", (_db, state, player, answer, data) => {
  const top = (data.top as string[]) ?? [];
  const chosen = answer.iids ?? [];
  for (const i of chosen) {
    moveCard(state, i, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[i].name} et le met dans sa main.`);
  }
  const rest = top.filter((i) => !chosen.includes(i));
  if (data.random) {
    // Dans un ordre aléatoire.
    const order = [...rest];
    shuffle(state, order);
    for (const i of order) moveCard(state, i, "library", "bottom");
  } else if (rest.length > 1) orderCards(state, player, rest, "bottom");
  else for (const i of rest) moveCard(state, i, "library", "bottom");
});

/** Empower Jace N : N marqueurs de loyauté sur un jeton Jace (créé s'il n'y en a pas). */
export function empowerJace(state: GameState, player: number, n: number) {
  let jace = battlefieldOf(state, player).find((i) => i.isToken && i.name === "Jace");
  if (!jace) {
    jace = state.cards[createToken(state, player, JACE_TOKEN, 1)[0]];
    log(state, `${playerName(state, player)} crée un jeton planeswalker Jace.`);
  }
  addCounters(state, jace.iid, "loyalty", n);
  log(state, `${playerName(state, player)} met ${n} marqueur(s) de loyauté sur Jace.`);
}

defineCard("Jace", {
  complete: true,
  activated: [
    { label: "−1 : surveillance 1", cost: { loyalty: -1 }, resolve: ({ state, controller }) => surveil1(state, controller) },
    { label: "−3 : pioche une carte", cost: { loyalty: -3 }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) },
  ],
});

function surveil1(state: GameState, player: number) {
  const top = state.players[player].library.slice(0, 1);
  if (!top.length) return;
  choose(state, player, "Surveillance 1 : mettre la carte du dessus au cimetière ?", top, 0, 1, "sfSurveilYard", {});
}
defineChoice("sfSurveilYard", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "graveyard");
  log(state, `${playerName(state, player)} met ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "aucune carte"} au cimetière (surveillance).`);
});

// ───────────────────────── Piocher puis remettre sur le dessus / en dessous ─────────────────────────

defineChoice("sfTopFromHand", (_db, state, player, answer, data) => {
  const chosen = answer.iids ?? [];
  if (chosen.length >= 2 && (data.ordered as boolean | undefined) !== false) {
    choose(state, player, "Quelle carte met-on tout en haut de la bibliothèque ?", chosen, 1, 1, "sfTopOrder", { cards: chosen });
    return;
  }
  putOnTop(state, player, chosen);
});
defineChoice("sfTopOrder", (_db, state, player, answer, data) => {
  const first = answer.iids?.[0];
  const cards = (data.cards as string[]) ?? [];
  putOnTop(state, player, first ? [first, ...cards.filter((i) => i !== first)] : cards);
});
defineChoice("sfBottomFromHand", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "library", "bottom");
  log(state, `${playerName(state, player)} met ${(answer.iids ?? []).length} carte(s) au-dessous de sa bibliothèque.`);
});
defineChoice("sfDiscardOne", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "graveyard");
  log(state, `${playerName(state, player)} défausse ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "rien"}.`);
});

// ───────────────────────── Tam, the Possibility ─────────────────────────

defineCard("Tam, the Possibility", {
  complete: true,
  costReductions: [
    {
      label: "Les sorts de planeswalker que tu lances coûtent {1} de moins",
      amount: (db, _s, me, sp) => (sp.controller === me.controller && isPlaneswalker(cardData(db, sp)) ? 1 : 0),
    },
  ],
  activated: [
    {
      label: "{W}{U}{B}{R}{G}, {T} : prolifère X fois, X = nombre de types de planeswalker parmi tes planeswalkers",
      cost: { mana: "{W}{U}{B}{R}{G}", tap: true },
      resolve: ({ db, state, controller }) => {
        const x = planeswalkerTypes(db, state, controller);
        log(state, `Tam : prolifération ${x} fois.`);
        for (let i = 0; i < x; i++) proliferate(state, controller);
      },
    },
  ],
});

defineCard("Atraxa, Praetors' Voice", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : prolifère",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => proliferate(state, controller),
    },
  ],
});

defineCard("Brokers Ascendancy", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : un marqueur +1/+1 sur chacune de tes créatures et un marqueur de loyauté sur chacun de tes planeswalkers",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
        for (const p of pwsOf(db, state, controller)) addCounters(state, p.iid, "loyalty", 1);
      },
    },
  ],
});

defineCard("Dreamtide Whale", {
  complete: true,
  etb: { withCounters: { time: 2 } },
  triggered: [
    {
      label: "Évanescence : au début de ton entretien, retire un marqueur de temps ; quand le dernier est retiré, sacrifie-la",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && (me.counters.time ?? 0) > 0,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me || (me.counters.time ?? 0) <= 0) return;
        addCounters(state, me.iid, "time", -1, true);
        if ((me.counters.time ?? 0) <= 0) {
          log(state, `${me.name} : le dernier marqueur de temps est retiré, elle est sacrifiée.`);
          sacrifice(state, me.iid);
        }
      },
    },
    {
      label: "Un joueur lance son deuxième sort du tour : prolifère",
      event: "cast",
      condition: (_db, state, _me, e) => e.player !== undefined && state.players[e.player].spellsCast === 2,
      resolve: ({ state, controller }) => proliferate(state, controller),
    },
  ],
});

// ───────────────────────── Serments (Oath) et enchantements ─────────────────────────

defineCard("Oath of Nissa", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regarde les trois cartes du dessus ; tu peux en révéler une (créature, terrain ou planeswalker) pour ta main, le reste au-dessous",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        lookTop(db, state, controller, 3, (c) => isCreature(c) || isLand(c) || isPlaneswalker(c), "Oath of Nissa : révèle une créature, un terrain ou un planeswalker (ou aucun) pour ta main.", "sfLookTopRest"),
    },
  ],
});

defineCard("Oath of Teferi", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile un autre permanent que tu possèdes ; il revient sous le contrôle de son propriétaire au début de la prochaine étape de fin",
      event: "etb",
      condition: self,
      targets: [{ kind: "permanent", label: "Cible : un autre permanent que tu possèdes", where: (state, _db, iid, src) => state.cards[iid]?.owner === state.cards[src ?? ""]?.controller && iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || t.owner !== controller) return;
        // Sans « sous votre contrôle » : il revient sous le contrôle de son propriétaire.
        const iid = t.iid;
        t.flickering = true;
        moveCard(state, iid, "exile");
        const after = state.cards[iid];
        if (!after) return;
        delete after.flickering;
        if (after.zone === "exile") delay(state, "returnFromExile", controller, { iids: [iid] });
      },
    },
  ],
});

defineCard("Oath of Ajani", {
  complete: true,
  costReductions: [
    {
      label: "Les sorts de planeswalker que tu lances coûtent {1} de moins",
      amount: (db, _s, me, sp) => (sp.controller === me.controller && isPlaneswalker(cardData(db, sp)) ? 1 : 0),
    },
  ],
  triggered: [
    {
      label: "Arrive : un marqueur +1/+1 sur chacune de tes créatures",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Oath of Gideon", {
  complete: true,
  triggered: [
    {
      label: "Arrive : crée deux jetons Allié Kor 1/1 blancs",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        createToken(state, controller, KOR_ALLY, 2);
        log(state, `${playerName(state, controller)} crée deux jetons Allié Kor.`);
      },
    },
  ],
});

defineCard("Way of the Pyromancer", {
  complete: true,
  triggered: [
    {
      label: "Arrive : renforce Jace 2 (deux marqueurs de loyauté sur un jeton Jace, créé au besoin)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => empowerJace(state, controller, 2),
    },
  ],
  statics: [
    {
      label: "Tes planeswalkers ont « [+1] : ajoute {R} »",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isPW(db, o),
      activated: [
        {
          label: "+1 : ajoute {R}",
          cost: { loyalty: 1 },
          resolve: ({ state, controller }) => {
            state.players[controller].manaPool.R++;
            log(state, `${playerName(state, controller)} ajoute {R}.`);
          },
        },
      ],
    },
  ],
});

defineCard("Sanctum Lurker", {
  complete: true,
  triggered: [
    {
      label: "Arrive : renforce Jace 1",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => empowerJace(state, controller, 1),
    },
  ],
  statics: [
    {
      label: "Tes planeswalkers ont « [+2] : 1 blessure à chaque adversaire et tu gagnes 1 PV » (et ne vont pas au cimetière à 0 loyauté)",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isPW(db, o),
      activated: [
        {
          label: "+2 : 1 blessure à chaque adversaire, tu gagnes 1 PV",
          cost: { loyalty: 2 },
          resolve: ({ db, state, controller, source }) => {
            for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
            gainLife(state, controller, 1);
          },
        },
      ],
    },
  ],
});

defineCard("Gideon's Memorial", {
  complete: true,
  statics: [
    {
      label: "Tes jetons de créature ont +1/+0 et la vigilance",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && o.isToken && isCreature(cardData(db, o)),
      power: 1,
      keywords: ["Vigilance"],
    },
  ],
  activated: [
    {
      label: "{1}{W}, défausse cette carte : 4 blessures à une créature attaquante ou bloqueuse",
      zone: "hand",
      cost: { mana: "{1}{W}", discardSelf: true },
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature attaquante ou bloqueuse",
          where: (state, _db, iid) => !!state.combat && (state.combat.attacks.some((a) => a.attacker === iid) || state.combat.blocks.some((b) => b.blocker === iid)),
        },
      ],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)) dealDamage(state, db, null, { kind: "card", iid: t }, 4);
      },
    },
  ],
});

defineCard("All Will Be One", {
  complete: true,
  triggered: [
    {
      label: "Tu mets des marqueurs sur un permanent : autant de blessures à un adversaire, une créature adverse ou un planeswalker adverse",
      event: "counters",
      condition: (_db, _s, me, e) => e.controller === me.controller && (e.amount ?? 0) > 0,
      targets: [{ kind: "opponentOrOpponentPermanent", label: "Cible : un adversaire, une créature ou un planeswalker d'un adversaire" }],
      resolve: ({ db, state, source, targets, event }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], event.amount ?? 0);
      },
    },
  ],
});

defineCard("Tomik, Orzhov Lawmage", {
  complete: true,
  activated: [
    {
      label: "{T} : une créature avec un marqueur +1/+1 gagne le vol jusqu'à la fin du tour",
      cost: { tap: true },
      targets: [{ kind: "creature", label: "Cible : une créature avec un marqueur +1/+1", where: (state, _db, iid) => (state.cards[iid]?.counters["+1/+1"] ?? 0) > 0 }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)) grantUntilEndOfTurn(state, t, "Flying");
      },
    },
  ],
});

defineCard("Onakke Oathkeeper", {
  complete: true,
  activated: [
    {
      label: "{4}{W}{W}, exile cette carte de ton cimetière : un planeswalker de ton cimetière arrive sur le champ de bataille",
      zone: "graveyard",
      cost: { mana: "{4}{W}{W}", exileSelf: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un planeswalker de ton cimetière", where: (state, db, iid) => isPlaneswalker(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, targets }) => {
        reanimate(db, state, targetCard(targets[0]), controller);
      },
    },
  ],
});

defineCard("Bountiful Promenade", {
  complete: true,
  etb: { untappedIf: (_db, state, controller) => opponents(state, controller).length >= 2 },
});

defineCard("Carth the Lion", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regarde les sept cartes du dessus ; tu peux révéler un planeswalker pour ta main, le reste au-dessous au hasard",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => carthLook(db, state, controller),
    },
    {
      label: "Un planeswalker que tu contrôles meurt : regarde les sept cartes du dessus ; tu peux révéler un planeswalker pour ta main, le reste au-dessous au hasard",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && isPlaneswalker(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller }) => carthLook(db, state, controller),
    },
  ],
});
function carthLook(db: CardDb, state: GameState, player: number) {
  const top = state.players[player].library.slice(0, 7);
  log(state, `${playerName(state, player)} regarde ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
  const options = top.filter((i) => isPlaneswalker(cardData(db, state.cards[i])));
  if (!options.length) {
    const order = [...top];
    shuffle(state, order);
    for (const i of order) moveCard(state, i, "library", "bottom");
    return;
  }
  choose(state, player, "Carth : révèle un planeswalker (ou aucun) pour ta main.", options, 0, 1, "sfLookTopRest", { top, random: true });
}

defineCard("The Chain Veil", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : si tu n'as activé aucune capacité de loyauté ce tour-ci, tu perds 2 PV",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].loyaltyTurn !== state.turn,
      resolve: ({ state, controller }) => {
        if (state.players[controller].loyaltyTurn === state.turn) return;
        loseLife(state, controller, 2);
        log(state, `${playerName(state, controller)} perd 2 PV (The Chain Veil).`);
      },
    },
  ],
  activated: [
    {
      label: "{4}, {T} : pour chacun de tes planeswalkers, tu peux activer une de ses capacités de loyauté une fois ce tour-ci comme si aucune n'avait été activée",
      cost: { mana: "{4}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const p of pwsOf(db, state, controller)) {
          const used = Object.entries(p.activations).reduce((n, [k, v]) => (k.startsWith("loyalty") ? n + v : n), 0);
          const base = 1 + (battlefieldOf(state, controller).some((o) => o.name === "Oath of Teferi" && !o.suppressed) ? 1 : 0);
          p.activations.bonusLoyalty = Math.max(p.activations.bonusLoyalty ?? 0, used + 1 - base);
        }
        log(state, `${playerName(state, controller)} peut activer à nouveau une capacité de loyauté de chacun de ses planeswalkers.`);
      },
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

spell("Loyal Tutor", {
  targets: [],
  summary: "Cherche dans ta bibliothèque un planeswalker, révèle-le, mélange et mets-le sur le dessus.",
  resolve: ({ db, state, controller }) =>
    searchLibrary(db, state, controller, (c) => isPlaneswalker(c), { to: "library-top", prompt: "Loyal Tutor : choisis un planeswalker (il ira sur le dessus de ta bibliothèque).", reveal: true }),
});

spell("Entrust the Spark", {
  targets: [],
  summary: "Tu peux sacrifier un planeswalker. Si tu le fais, cherche un planeswalker, mets-le sur le champ de bataille, puis mélange.",
  resolve: ({ db, state, controller }) => {
    const mine = pwsOf(db, state, controller).map((i) => i.iid);
    if (!mine.length) return log(state, "Entrust the Spark : aucun planeswalker à sacrifier.");
    choose(state, controller, "Entrust the Spark : sacrifier un planeswalker ? (aucun : rien ne se passe)", mine, 0, 1, "sfEntrust");
  },
});
defineChoice("sfEntrust", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  sacrifice(state, iid);
  searchLibrary(db, state, player, (c) => isPlaneswalker(c), { to: "battlefield", prompt: "Entrust the Spark : choisis un planeswalker, il arrive sur le champ de bataille." });
});

spell("Face Yourself", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Pour chaque créature que le joueur ciblé contrôle, crée un jeton copie, avec la célérité et « au début de l'étape de fin, si tu ne contrôles pas de planeswalker, sacrifie ce jeton ».",
  resolve: ({ db, state, controller, targets }) => {
    const t = targets[0];
    if (!t || t.kind !== "player") return;
    for (const c of creaturesOf(db, state, t.player)) {
      const card = structuredClone(cardData(db, { ...c, animated: undefined }));
      const def: Card = { ...card, layout: card.layout === "token" ? "token" : "copy" };
      for (const iid of createToken(state, controller, def, 1)) {
        const tok = state.cards[iid];
        tok.grants.push("Haste");
        tok.mutatedNames = [...(tok.mutatedNames ?? []), "Face Yourself"];
        log(state, `${playerName(state, controller)} crée un jeton copie de ${c.name} (célérité).`);
      }
    }
  },
}, {
  triggered: [
    {
      label: "Début de l'étape de fin : si tu ne contrôles pas de planeswalker, sacrifie ce jeton",
      event: "endStep",
      condition: (db, state, me) => me.isToken && !pwsOf(db, state, me.controller).length,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) sacrifice(state, me.iid);
      },
    },
  ],
});

spell("Deflecting Swat", {
  targets: [],
  summary: "Si tu contrôles un commandant, tu peux lancer ce sort sans payer son coût de mana. Tu peux choisir de nouvelles cibles pour un sort ou une capacité.",
  alt: [
    {
      key: "free",
      label: "Sans payer son coût de mana (tu contrôles un commandant)",
      cost: "",
      targets: [],
      instant: true,
      available: (_db, state, player) => controlsCommander(state, player),
    },
  ],
  resolve: ({ db, state, controller }) => {
    const options = state.stack.filter((s) => s.targets.length > 0);
    if (!options.length) return log(state, "Deflecting Swat : aucun sort ni capacité avec des cibles.");
    askMode(state, controller, "Deflecting Swat : de quel sort ou capacité choisir de nouvelles cibles ?", options.map((s) => s.label), "sfSwat", { ids: options.map((s) => s.id) });
    void db;
  },
});
defineChoice("sfSwat", async (db, state, player, answer, data) => {
  const item = stackItemOf(state, (data.ids as string[])[answer.mode ?? 0]);
  if (!item) return;
  const { offerNewTargets } = await import("../game.ts");
  offerNewTargets(db, state, player, [item.id]);
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Aminatou, the Fateshifter", {
  complete: true,
  activated: [
    {
      label: "+1 : pioche une carte, puis mets une carte de ta main sur le dessus de ta bibliothèque",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        choose(state, controller, "Aminatou : mets une carte de ta main sur le dessus de ta bibliothèque.", [...state.players[controller].hand], 1, 1, "sfTopFromHand");
      },
    },
    {
      label: "−1 : exile un autre permanent que tu possèdes, puis renvoie-le sur le champ de bataille sous ton contrôle",
      cost: { loyalty: -1 },
      targets: [{ kind: "permanent", label: "Cible : un autre permanent que tu possèdes", where: (state, _db, iid, src) => state.cards[iid]?.owner === state.cards[src ?? ""]?.controller && iid !== src }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t && t.owner === controller) flicker(db, state, [t.iid], controller);
      },
    },
    {
      label: "−6 : choisis la gauche ou la droite ; chaque joueur prend le contrôle de tous les permanents non-terrain (hors Aminatou) du joueur suivant dans ce sens",
      cost: { loyalty: -6 },
      resolve: ({ state, controller, source }) => askMode(state, controller, "Aminatou : gauche ou droite ?", ["Gauche", "Droite"], "sfAminatou", { source: source?.iid }),
    },
  ],
});
defineChoice("sfAminatou", (db, state, _p, answer, data) => {
  const ids = state.players.filter((p) => !p.lost).map((p) => p.id);
  const dir = (answer.mode ?? 0) === 0 ? 1 : -1;
  const next = (id: number) => ids[(ids.indexOf(id) + dir + ids.length) % ids.length];
  const moves: [string, number][] = [];
  for (const id of ids) {
    const from = next(id);
    for (const i of battlefieldOf(state, from)) {
      if (i.iid === data.source || isLand(cardData(db, i))) continue;
      moves.push([i.iid, id]);
    }
  }
  for (const [iid, to] of moves) {
    const inst = state.cards[iid];
    if (!inst || inst.controller === to) continue;
    inst.controller = to;
    inst.sick = true;
  }
  log(state, `Aminatou : les permanents changent de contrôleur (${(answer.mode ?? 0) === 0 ? "gauche" : "droite"}).`);
});

defineCard("Chandra, Chill of Compliance", {
  complete: true,
  activated: [
    {
      label: "+1 : surveillance 1 ; si tu mets une carte non-créature et non-terrain au cimetière, mets-la dans ta main",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 1);
        if (!top.length) return;
        choose(state, controller, "Chandra : surveillance 1 — mettre la carte du dessus au cimetière ? (une carte non-créature et non-terrain ira dans ta main)", top, 0, 1, "sfChandraSurveil");
      },
    },
    {
      label: "+1 : ajoute {U} (à dépenser seulement pour lancer un sort non-créature)",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        state.players[controller].restricted.push({ color: "U", n: 1, only: "noncreature" });
        log(state, `${playerName(state, controller)} ajoute {U} (sorts non-créature).`);
      },
    },
    {
      label: "−X : engage un artefact ou une créature ; mets X marqueurs d'étourdissement dessus",
      cost: { loyalty: 0 },
      targets: [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature" }],
      resolve: ({ state, controller, source, targets }) => {
        if (!source) return;
        askX(state, controller, "Chandra : combien de marqueurs de loyauté retirer (X) ?", loyaltyOf(source), "sfChandraX", { iid: source.iid, target: targetCard(targets[0]) });
      },
    },
    {
      label: "−6 : tu obtiens un emblème « chaque fois que tu lances un sort, pioche une carte »",
      cost: { loyalty: -6 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("sfChandraDraw");
        log(state, `${playerName(state, controller)} obtient l'emblème de Chandra.`);
      },
    },
  ],
});
defineChoice("sfChandraSurveil", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    moveCard(state, iid, "graveyard");
    const card = cardData(db, state.cards[iid]);
    log(state, `${playerName(state, player)} met ${card.name} au cimetière.`);
    if (!isCreature(card) && !isLand(card) && state.cards[iid].zone === "graveyard") {
      moveCard(state, iid, "hand");
      log(state, `${card.name} va dans la main de ${playerName(state, player)}.`);
    }
  }
});
defineChoice("sfChandraX", (_db, state, player, answer, data) => {
  const max = data.max as number;
  const x = max - (answer.mode ?? 0);
  const src = alive(state, data.iid as string);
  if (src) src.counters.loyalty = Math.max(0, loyaltyOf(src) - x);
  const t = alive(state, data.target as string | null);
  if (t && x > 0) {
    t.tapped = true;
    state.events.push({ kind: "tapped", iid: t.iid, player });
    addCounters(state, t.iid, "stun", x, true);
    log(state, `${t.name} est engagé et reçoit ${x} marqueur(s) d'étourdissement.`);
  }
});
defineEmblemTrigger("sfChandraDraw", {
  label: "Emblème de Chandra : tu lances un sort, pioche une carte",
  event: "cast",
  condition: (_db, _s, player, e) => e.player === player,
  resolve: ({ state, controller }) => void drawCards(state, controller, 1),
});

defineCard("Chandra, Legacy of Fire", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : X blessures à chaque adversaire, X = nombre de planeswalkers que tu contrôles",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        const x = pwsOf(db, state, controller).length;
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, x);
      },
    },
  ],
  activated: [
    {
      label: "+1 : ajoute {R} par planeswalker que tu contrôles",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const n = pwsOf(db, state, controller).length;
        state.players[controller].manaPool.R += n;
        log(state, `${playerName(state, controller)} ajoute ${n} mana rouge.`);
      },
    },
    {
      label: "0 : retire un marqueur de loyauté de chacun des permanents de ton choix que tu contrôles ; exile autant de cartes du dessus de ta bibliothèque ; tu peux les jouer ce tour-ci",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => {
        const options = battlefieldOf(state, controller).filter((i) => (i.counters.loyalty ?? 0) > 0).map((i) => i.iid);
        choose(state, controller, "Chandra : retire un marqueur de loyauté de chacun des permanents choisis.", options, 0, options.length, "sfChandraZero");
      },
    },
  ],
});
defineChoice("sfChandraZero", (_db, state, player, answer) => {
  const chosen = (answer.iids ?? []).filter((i) => (state.cards[i]?.counters.loyalty ?? 0) > 0);
  for (const i of chosen) state.cards[i].counters.loyalty = Math.max(0, state.cards[i].counters.loyalty - 1);
  const lib = state.players[player].library;
  const exiled = lib.slice(0, chosen.length);
  for (const i of exiled) {
    moveCard(state, i, "exile");
    if (state.cards[i]?.zone === "exile") state.cards[i].playable = { player, until: state.turn };
  }
  log(state, `${playerName(state, player)} exile ${exiled.map((i) => state.cards[i].name).join(", ") || "rien"} et peut les jouer ce tour-ci.`);
});

defineCard("Comet, Stellar Pup", {
  complete: true,
  activated: [
    {
      label: "0 : lance un dé à six faces (1-2 : [+2] et deux Écureuils ; 3 : [−1] et un sort de valeur 2 ou moins du cimetière ; 4-5 : blessures égales à sa loyauté puis [−2] ; 6 : [+1] et deux activations de plus)",
      cost: { loyalty: 0 },
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const roll = 1 + Math.floor(random(state) * 6);
        log(state, `${playerName(state, controller)} lance un dé à six faces : ${roll}.`);
        if (roll <= 2) {
          adjustLoyalty(state, controller, me, 2);
          for (const iid of createToken(state, controller, SQUIRREL, 2)) grantUntilEndOfTurn(state, iid, "Haste");
          log(state, "Comet : deux jetons Écureuil 1/1 avec la célérité.");
        } else if (roll === 3) {
          adjustLoyalty(state, controller, me, -1);
          const opts = state.players[controller].graveyard.filter((i) => cardData(db, state.cards[i]).cmc <= 2);
          choose(state, controller, "Comet : reprends en main une carte de valeur de mana 2 ou moins de ton cimetière.", opts, 1, 1, "sfCometReturn");
        } else if (roll <= 5) {
          const dmg = loyaltyOf(me);
          const opts: { label: string; target: { kind: "player"; player: number } | { kind: "card"; iid: string } }[] = [
            ...state.players.filter((p) => !p.lost).map((p) => ({ label: `Joueur : ${p.name}`, target: { kind: "player" as const, player: p.id } })),
            ...state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i]))).map((i) => ({ label: `Créature : ${state.cards[i].name}`, target: { kind: "card" as const, iid: i } })),
          ];
          askMode(state, controller, `Comet : ${dmg} blessure(s) à une créature ou un joueur.`, opts.map((o) => o.label), "sfCometDamage", { dmg, iid: me.iid, options: opts.map((o) => o.target) });
        } else {
          adjustLoyalty(state, controller, me, 1);
          me.activations.bonusLoyalty = (me.activations.bonusLoyalty ?? 0) + 2;
          log(state, "Comet : tu peux activer sa capacité de loyauté deux fois de plus ce tour-ci.");
        }
      },
    },
  ],
});
defineChoice("sfCometReturn", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
  log(state, `${playerName(state, player)} reprend ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "aucune carte"} en main.`);
});
defineChoice("sfCometDamage", (db, state, player, answer, data) => {
  const t = (data.options as { kind: "player"; player: number }[] & { kind: "card"; iid: string }[])[answer.mode ?? 0];
  const me = alive(state, data.iid as string);
  if (t) dealDamage(state, db, me ?? null, t as never, data.dmg as number);
  if (me) adjustLoyalty(state, player, me, -2);
});

defineCard("Commodore Guff", {
  complete: true,
  triggered: [
    {
      label: "Début de ton étape de fin : un marqueur de loyauté sur un autre planeswalker que tu contrôles",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "permanentYouControl", label: "Cible : un autre planeswalker que tu contrôles", where: (state, db, iid, src) => iid !== src && isPlaneswalker(cardData(db, state.cards[iid])) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "loyalty", 1);
      },
    },
  ],
  activated: [
    {
      label: "+1 : crée un jeton Sorcier 1/1 rouge (« {T} : ajoute {R}, à dépenser seulement pour un sort de planeswalker »)",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, WIZARD, 1);
        log(state, `${playerName(state, controller)} crée un jeton Sorcier.`);
      },
    },
    {
      label: "−3 : tu pioches X cartes et Commodore Guff inflige X blessures à chaque adversaire, X = nombre de planeswalkers que tu contrôles",
      cost: { loyalty: -3 },
      resolve: ({ db, state, controller, source }) => {
        const x = pwsOf(db, state, controller).length;
        drawCards(state, controller, x);
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, x);
      },
    },
  ],
});

defineCard("Jace, Multiverse Architect", {
  complete: true,
  triggered: [
    {
      label: "Début du combat de chaque adversaire : il peut payer {2} ; sinon ses créatures ne peuvent pas attaquer tes Jace ce tour-ci",
      event: "beginCombat",
      condition: (_db, state, me, e) => e.player !== undefined && e.player !== me.controller && isOpponent(state, me.controller, e.player),
      resolve: ({ state, controller, event }) => {
        if (event.player === undefined) return;
        askYesNo(state, event.player, "Jace, Multiverse Architect : payer {2} ? Sinon, tes créatures ne pourront pas attaquer ses Jace ce tour-ci.", "sfJacePay", { owner: controller });
      },
    },
  ],
  activated: [
    {
      label: "+1 : pioche deux cartes, puis mets une carte de ta main au-dessous de ta bibliothèque",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 2);
        choose(state, controller, "Jace : mets une carte de ta main au-dessous de ta bibliothèque.", [...state.players[controller].hand], 1, 1, "sfBottomFromHand");
      },
    },
    {
      label: "−3 : exile un autre planeswalker ou créature que tu contrôles ; révèle des cartes jusqu'à une créature ou un planeswalker, mets-la en jeu, le reste au-dessous au hasard",
      cost: { loyalty: -3 },
      targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : un autre planeswalker ou créature que tu contrôles", where: (state, _db, iid, src) => iid !== src && state.cards[iid]?.controller === state.cards[src ?? ""]?.controller }],
      resolve: ({ db, state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || t.controller !== controller) return;
        moveCard(state, t.iid, "exile");
        const lib = state.players[controller].library;
        const revealed: string[] = [];
        let found: string | undefined;
        for (const i of [...lib]) {
          revealed.push(i);
          const c = cardData(db, state.cards[i]);
          if (isCreature(c) || isPlaneswalker(c)) {
            found = i;
            break;
          }
        }
        log(state, `${playerName(state, controller)} révèle ${revealed.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
        const rest = revealed.filter((i) => i !== found);
        shuffle(state, rest);
        for (const i of rest) moveCard(state, i, "library", "bottom");
        if (found) putOnto(db, state, found, controller);
      },
    },
  ],
});
defineChoice("sfJacePay", (db, state, player, answer, data) => {
  const paid = !!answer.yes && payGeneric(db, state, player, 2);
  if (paid) return log(state, `${playerName(state, player)} paie {2} (Jace, Multiverse Architect).`);
  (state.jaceBans ??= []).push({ turn: state.turn, attacker: player, owner: data.owner as number });
  log(state, `${playerName(state, player)} ne paie pas : ses créatures ne peuvent pas attaquer les Jace de ${playerName(state, data.owner as number)} ce tour-ci.`);
});

defineCard("Jace, the Mind Sculptor", {
  complete: true,
  activated: [
    {
      label: "+2 : regarde la carte du dessus de la bibliothèque d'un joueur ; tu peux la mettre au-dessous",
      cost: { loyalty: 2 },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (!t || t.kind !== "player") return;
        const top = state.players[t.player].library.slice(0, 1);
        if (!top.length) return;
        log(state, `${playerName(state, controller)} regarde ${state.cards[top[0]].name}.`);
        choose(state, controller, `Jace : mettre ${state.cards[top[0]].name} au-dessous de la bibliothèque de ${playerName(state, t.player)} ?`, top, 0, 1, "sfJaceBottom", { owner: t.player });
      },
    },
    {
      label: "0 : pioche trois cartes, puis mets deux cartes de ta main sur le dessus de ta bibliothèque dans l'ordre de ton choix",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 3);
        choose(state, controller, "Jace : mets deux cartes de ta main sur le dessus de ta bibliothèque.", [...state.players[controller].hand], 2, 2, "sfTopFromHand");
      },
    },
    {
      label: "−1 : renvoie une créature dans la main de son propriétaire",
      cost: { loyalty: -1 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)) moveCard(state, t, "hand");
      },
    },
    {
      label: "−12 : exile toutes les cartes de la bibliothèque d'un joueur, puis il mélange sa main dans sa bibliothèque",
      cost: { loyalty: -12 },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (!t || t.kind !== "player") return;
        const p = state.players[t.player];
        for (const i of [...p.library]) moveCard(state, i, "exile");
        for (const i of [...p.hand]) moveCard(state, i, "library");
        shuffle(state, p.library);
        log(state, `${p.name} voit sa bibliothèque exilée, puis mélange sa main dans sa bibliothèque.`);
      },
    },
  ],
});
defineChoice("sfJaceBottom", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "library", "bottom");
});

defineCard("Nicol Bolas, God-Pharaoh", {
  complete: true,
  activated: [
    {
      label: "+2 : un adversaire exile des cartes du dessus de sa bibliothèque jusqu'à une carte non-terrain ; jusqu'à la fin du tour, tu peux la lancer sans payer son coût de mana",
      cost: { loyalty: 2 },
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targets[0];
        if (!t || t.kind !== "player") return;
        for (const i of [...state.players[t.player].library]) {
          moveCard(state, i, "exile");
          const c = state.cards[i];
          if (c?.zone !== "exile") continue;
          if (!isLand(cardData(db, c))) {
            c.playable = { player: controller, until: state.turn, free: true };
            log(state, `${playerName(state, controller)} peut lancer ${c.name} sans payer son coût de mana ce tour-ci.`);
            break;
          }
        }
      },
    },
    {
      label: "+1 : chaque adversaire exile deux cartes de sa main",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) {
          const hand = [...state.players[o].hand];
          choose(state, o, "Nicol Bolas : exile deux cartes de ta main.", hand, Math.min(2, hand.length), Math.min(2, hand.length), "sfExileHand");
        }
      },
    },
    {
      label: "−4 : 7 blessures à un adversaire, une créature adverse ou un planeswalker adverse",
      cost: { loyalty: -4 },
      targets: [{ kind: "opponentOrOpponentPermanent", label: "Cible : un adversaire, une créature ou un planeswalker d'un adversaire" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 7);
      },
    },
    {
      label: "−12 : exile chaque permanent non-terrain de tes adversaires",
      cost: { loyalty: -12 },
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) for (const i of battlefieldOf(state, o)) if (!isLand(cardData(db, i))) moveCard(state, i.iid, "exile");
      },
    },
  ],
});
defineChoice("sfExileHand", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "exile");
  log(state, `${playerName(state, player)} exile ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "rien"} de sa main.`);
});

// ───────────────────────── Oko ─────────────────────────

defineCard("Oko, Thief of Crowns", {
  complete: true,
  activated: [
    {
      label: "+2 : crée un jeton Nourriture",
      cost: { loyalty: 2 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, FOOD, 1);
        log(state, `${playerName(state, controller)} crée un jeton Nourriture.`);
      },
    },
    {
      label: "+1 : un artefact ou une créature perd toutes ses capacités et devient une créature Élan vert 3/3",
      cost: { loyalty: 1 },
      targets: [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.suppressed = true;
        t.animated = { power: 3, toughness: 3, type: "Elk", keywords: [], colors: ["G"], lasting: true, onlyCreature: true };
        log(state, `${t.name} perd toutes ses capacités et devient une créature Élan verte 3/3.`);
      },
    },
    {
      label: "−5 : échange le contrôle d'un artefact ou d'une créature que tu contrôles et d'une créature adverse de force 3 ou moins",
      cost: { loyalty: -5 },
      targets: [
        { kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" },
        { kind: "creatureOpponent", label: "Cible : une créature adverse de force 3 ou moins", where: (state, db, iid) => power(db, state, state.cards[iid]) <= 3 },
      ],
      resolve: ({ state, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        const b = alive(state, targetCard(targets[1]));
        if (!a || !b || a.controller === b.controller) return;
        const [ca, cb] = [a.controller, b.controller];
        a.controller = cb;
        b.controller = ca;
        a.sick = true;
        b.sick = true;
        log(state, `${a.name} et ${b.name} changent de contrôleur.`);
      },
    },
  ],
});

// ───────────────────────── Teferi, Tamiyo, Elspeth, etc. ─────────────────────────

defineCard("Tamiyo, Field Researcher", {
  complete: true,
  activated: [
    {
      label: "+1 : jusqu'à deux créatures ; jusqu'à ton prochain tour, chaque fois que l'une d'elles inflige des blessures de combat, tu pioches une carte",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const opts = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Tamiyo : choisis jusqu'à deux créatures.", opts, 0, 2, "sfTamiyoDraw");
      },
    },
    {
      label: "−2 : engage jusqu'à deux permanents non-terrain ; ils ne se dégagent pas lors de la prochaine étape de dégagement de leur contrôleur",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => {
        const opts = state.battlefield.filter((i) => !isLand(cardData(db, state.cards[i])));
        choose(state, controller, "Tamiyo : engage jusqu'à deux permanents non-terrain.", opts, 0, 2, "sfTamiyoTap");
      },
    },
    {
      label: "−7 : pioche trois cartes ; tu obtiens un emblème « tu peux lancer les sorts de ta main sans payer leur coût de mana »",
      cost: { loyalty: -7 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 3);
        (state.players[controller].emblems ??= []).push("tamiyoFree");
        log(state, `${playerName(state, controller)} obtient l'emblème de Tamiyo.`);
      },
    },
  ],
});
defineChoice("sfTamiyoDraw", (_db, state, player, answer) => {
  const iids = answer.iids ?? [];
  if (!iids.length) return;
  (state.sfEffects ??= []).push({ kind: "tamiyoDraw", until: player, owner: player, iids });
  log(state, `Tamiyo : ${iids.map((i) => state.cards[i].name).join(", ")} — tu pioches quand elles infligent des blessures de combat (jusqu'à ton prochain tour).`);
});
defineChoice("sfTamiyoTap", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    const t = state.cards[i];
    if (!t || t.zone !== "battlefield") continue;
    t.tapped = true;
    t.exerted = true; // ne se dégagera pas lors de la prochaine étape de dégagement
    state.events.push({ kind: "tapped", iid: i, player });
  }
  log(state, `${playerName(state, player)} engage ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "rien"} (Tamiyo).`);
});
defineKeywordAbility("tamiyoDraw", {
  label: "Tamiyo, Field Researcher : tu pioches une carte",
  event: "damage",
  condition: () => false,
  resolve: ({ state, controller }) => void drawCards(state, controller, 1),
});

defineCard("Teferi, Hero of Dominaria", {
  complete: true,
  activated: [
    {
      label: "+1 : pioche une carte ; au début de la prochaine étape de fin, dégage jusqu'à deux terrains",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        delay(state, "sfUntapLands", controller, {});
      },
    },
    {
      label: "−3 : mets un permanent non-terrain dans la bibliothèque de son propriétaire, à la troisième place depuis le dessus",
      cost: { loyalty: -3 },
      targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        const t = alive(state, iid);
        if (!t || !iid) return;
        const owner = t.owner;
        moveCard(state, iid, "library");
        const lib = state.players[owner].library;
        const at = lib.indexOf(iid);
        if (at >= 0) {
          lib.splice(at, 1);
          lib.splice(Math.min(2, lib.length), 0, iid);
        }
        log(state, `${t.name} est mis à la troisième place de la bibliothèque de ${playerName(state, owner)}.`);
      },
    },
    {
      label: "−8 : tu obtiens un emblème « chaque fois que tu pioches une carte, exile un permanent d'un adversaire »",
      cost: { loyalty: -8 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("sfTeferiExile");
        log(state, `${playerName(state, controller)} obtient l'emblème de Teferi.`);
      },
    },
  ],
});
defineChoice("sfUntapLands", (db, state, player) => {
  const lands = battlefieldOf(state, player).filter((i) => i.tapped && isLand(cardData(db, i))).map((i) => i.iid);
  choose(state, player, "Teferi : dégage jusqu'à deux terrains.", lands, 0, 2, "sfUntapPick");
});
defineChoice("sfUntapPick", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (!state.cards[i]?.tapped) continue;
    state.cards[i].tapped = false;
    state.events.push({ kind: "untapped", iid: i, player });
  }
  log(state, `${playerName(state, player)} dégage ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "aucun terrain"}.`);
});
defineEmblemTrigger("sfTeferiExile", {
  label: "Emblème de Teferi : tu pioches une carte, exile un permanent d'un adversaire",
  event: "draw",
  condition: (_db, _s, player, e) => e.player === player,
  targets: [{ kind: "permanentOpponent", label: "Cible : un permanent d'un adversaire" }],
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) moveCard(state, t.iid, "exile");
  },
});

const instantLoyalty = () => true;
defineCard("Teferi, Master of Time", {
  complete: true,
  activated: [
    {
      label: "+1 : pioche une carte, puis défausse une carte (activable à vitesse d'éphémère, pendant le tour de n'importe quel joueur)",
      cost: { loyalty: 1 },
      loyaltyInstant: instantLoyalty,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        choose(state, controller, "Teferi : défausse une carte.", [...state.players[controller].hand], 1, 1, "sfDiscardOne");
      },
    },
    {
      label: "−3 : une créature que tu ne contrôles pas passe hors phase",
      cost: { loyalty: -3 },
      loyaltyInstant: instantLoyalty,
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature que tu ne contrôles pas" }],
      resolve: ({ state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)) phaseOut(state, controller, [t]);
      },
    },
    {
      label: "−10 : prends deux tours supplémentaires après celui-ci",
      cost: { loyalty: -10 },
      loyaltyInstant: instantLoyalty,
      resolve: ({ state, controller }) => {
        (state.extraTurns ??= []).unshift(controller, controller);
        log(state, `${playerName(state, controller)} prend deux tours supplémentaires.`);
      },
    },
  ],
});

defineCard("Teferi, Time Raveler", {
  complete: true,
  activated: [
    {
      label: "+1 : jusqu'à ton prochain tour, tu peux lancer des rituels comme s'ils avaient le flash",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        state.players[controller].sorceryFlash = true;
        log(state, `${playerName(state, controller)} peut lancer ses rituels comme avec le flash jusqu'à son prochain tour.`);
      },
    },
    {
      label: "−3 : renvoie jusqu'à un artefact, une créature ou un enchantement dans la main de son propriétaire ; pioche une carte",
      cost: { loyalty: -3 },
      resolve: ({ db, state, controller }) => {
        const opts = state.battlefield.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isArtifact(c) || isCreature(c) || isEnchantment(c);
        });
        choose(state, controller, "Teferi : renvoie jusqu'à un artefact, une créature ou un enchantement en main (puis pioche).", opts, 0, 1, "sfTeferiBounce");
      },
    },
  ],
});
defineChoice("sfTeferiBounce", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "hand");
  drawCards(state, player, 1);
});

defineCard("The Eternal Wanderer", {
  complete: true,
  activated: [
    {
      label: "+1 : exile jusqu'à un artefact ou une créature ; il revient sous le contrôle de son propriétaire au début de la prochaine étape de fin de ce joueur",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        const opts = state.battlefield.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isArtifact(c) || isCreature(c);
        });
        choose(state, controller, "The Eternal Wanderer : exile jusqu'à un artefact ou une créature.", opts, 0, 1, "sfWandererExile");
      },
    },
    {
      label: "0 : crée un jeton Samouraï 2/2 blanc avec la double initiative",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, SAMURAI, 1);
        log(state, `${playerName(state, controller)} crée un jeton Samouraï 2/2 avec la double initiative.`);
      },
    },
    {
      label: "−4 : pour chaque joueur, choisis une créature qu'il contrôle ; chaque joueur sacrifie toutes les créatures qu'il contrôle non choisies",
      cost: { loyalty: -4 },
      resolve: ({ db, state, controller }) => wandererNext(db, state, controller, state.players.filter((p) => !p.lost).map((p) => p.id), []),
    },
  ],
});
defineChoice("sfWandererExile", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    const t = state.cards[i];
    if (!t || t.zone !== "battlefield") continue;
    const owner = t.owner;
    t.flickering = true;
    moveCard(state, i, "exile");
    const after = state.cards[i];
    if (!after) continue;
    delete after.flickering;
    if (after.zone === "exile") delay(state, "sfWandererReturn", player, { iid: i, owner });
  }
});
defineChoice("sfWandererReturn", (db, state, _p, _a, data) => {
  const owner = data.owner as number;
  // Au début de l'étape de fin de son propriétaire : sinon on attend la suivante.
  if (state.activePlayer !== owner) return void delay(state, "sfWandererReturn", owner, data);
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "exile") return;
  putOnto(db, state, iid, owner);
  log(state, `${state.cards[iid].name} revient sur le champ de bataille sous le contrôle de ${playerName(state, owner)}.`);
});
function wandererNext(db: CardDb, state: GameState, controller: number, left: number[], keep: string[]) {
  while (left.length) {
    const pid = left[0];
    const options = creaturesOf(db, state, pid).map((i) => i.iid);
    if (!options.length) {
      left = left.slice(1);
      continue;
    }
    choose(state, controller, `The Eternal Wanderer : choisis une créature que ${playerName(state, pid)} contrôle (les autres seront sacrifiées).`, options, 1, 1, "sfWandererKeep", { left: left.slice(1), keep });
    return;
  }
  for (const p of state.players) {
    if (p.lost) continue;
    for (const c of creaturesOf(db, state, p.id)) if (!keep.includes(c.iid)) sacrifice(state, c.iid);
  }
}
defineChoice("sfWandererKeep", (db, state, player, answer, data) => {
  wandererNext(db, state, player, data.left as number[], [...(data.keep as string[]), ...(answer.iids ?? [])]);
});

defineCard("The Theorist, Jace Beleren", {
  complete: true,
  triggered: [
    {
      label: "Début de l'étape de pioche de chaque adversaire : tu pioches une carte",
      event: "drawStep",
      condition: (_db, state, me, e) => e.player !== undefined && e.player !== me.controller && isOpponent(state, me.controller, e.player),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "+1 : crée un jeton Illusion 1/1 bleu",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, ILLUSION, 1);
        log(state, `${playerName(state, controller)} crée un jeton Illusion.`);
      },
    },
    {
      label: "−2 : pour chaque adversaire, renvoie jusqu'à un artefact ou une créature qu'il contrôle dans la main de son propriétaire",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => theoristNext(db, state, controller, opponents(state, controller)),
    },
    {
      label: "−6 : pioche trois cartes, puis mets X marqueurs +1/+1 sur chacune de tes créatures, X = nombre de cartes dans ta main",
      cost: { loyalty: -6 },
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 3);
        const x = state.players[controller].hand.length;
        for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", x);
        log(state, `${playerName(state, controller)} met ${x} marqueur(s) +1/+1 sur chacune de ses créatures.`);
      },
    },
  ],
});
function theoristNext(db: CardDb, state: GameState, controller: number, left: number[]) {
  while (left.length) {
    const pid = left[0];
    const options = battlefieldOf(state, pid).filter((i) => isArtifact(cardData(db, i)) || isCreature(cardData(db, i))).map((i) => i.iid);
    if (!options.length) {
      left = left.slice(1);
      continue;
    }
    choose(state, controller, `The Theorist : renvoie jusqu'à un artefact ou une créature que ${playerName(state, pid)} contrôle dans la main de son propriétaire.`, options, 0, 1, "sfTheoristBounce", { left: left.slice(1) });
    return;
  }
}
defineChoice("sfTheoristBounce", (db, state, player, answer, data) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "hand");
  theoristNext(db, state, player, data.left as number[]);
});

defineCard("Vraska, Betrayal's Sting", {
  complete: true,
  activated: [
    {
      label: "0 : tu pioches une carte et tu perds 1 PV ; prolifère",
      cost: { loyalty: 0 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
        proliferate(state, controller);
      },
    },
    {
      label: "−2 : une créature devient un artefact Trésor (« {T}, sacrifie : ajoute un mana de la couleur de ton choix ») et perd ses autres types et capacités",
      cost: { loyalty: -2 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.suppressed = true;
        t.typeOverride = "Artifact — Treasure";
        delete t.animated;
        log(state, `${t.name} devient un artefact Trésor.`);
      },
    },
    {
      label: "−9 : un joueur ayant moins de neuf marqueurs poison reçoit la différence",
      cost: { loyalty: -9 },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, controller, targets }) => {
        const t = targets[0];
        if (!t || t.kind !== "player") return;
        const have = state.players[t.player].poison;
        if (have < 9) addPoison(state, t.player, controller, 9 - have);
      },
    },
  ],
});

defineCard("Nicol Bolas, Dragon-God", {
  complete: true,
  activated: [
    {
      label: "+1 : tu pioches une carte ; chaque adversaire exile une carte de sa main ou un permanent qu'il contrôle",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        for (const o of opponents(state, controller)) {
          const options = [...state.players[o].hand, ...battlefieldOf(state, o).map((i) => i.iid)];
          choose(state, o, "Nicol Bolas : exile une carte de ta main ou un permanent que tu contrôles.", options, 1, 1, "sfExileOne");
        }
      },
    },
    {
      label: "−3 : détruis une créature ou un planeswalker",
      cost: { loyalty: -3 },
      targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
    {
      label: "−8 : chaque adversaire qui ne contrôle ni créature légendaire ni planeswalker légendaire perd la partie",
      cost: { loyalty: -8 },
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) {
          if (battlefieldOf(state, o).some((i) => isLegendary(cardData(db, i)) && (isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i))))) continue;
          state.players[o].lostReason = "Nicol Bolas, Dragon-God : il ne contrôle ni créature légendaire ni planeswalker légendaire";
          log(state, `${playerName(state, o)} perd la partie (Nicol Bolas, Dragon-God).`);
        }
      },
    },
  ],
});
defineChoice("sfExileOne", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) moveCard(state, i, "exile");
  log(state, `${playerName(state, player)} exile ${(answer.iids ?? []).map((i) => state.cards[i]?.name).join(", ") || "rien"}.`);
});

/** « As long as The Wandering Emperor entered this turn » : elle est arrivée ce tour-ci. */
const emperorFlash = (_db: CardDb, state: GameState, inst: CardInstance) => inst.enteredTurn === state.turn;
defineCard("The Wandering Emperor", {
  complete: true,
  activated: [
    {
      label: "+1 : un marqueur +1/+1 sur jusqu'à une créature ; elle gagne l'initiative (première frappe) jusqu'à la fin du tour",
      cost: { loyalty: 1 },
      loyaltyInstant: emperorFlash,
      resolve: ({ db, state, controller }) => {
        choose(state, controller, "The Wandering Emperor : choisis jusqu'à une créature (marqueur +1/+1 et première frappe).", state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i]))), 0, 1, "sfEmperorPlus");
      },
    },
    {
      label: "−1 : crée un jeton Samouraï 2/2 blanc avec la vigilance",
      cost: { loyalty: -1 },
      loyaltyInstant: emperorFlash,
      resolve: ({ state, controller }) => {
        createToken(state, controller, SAMURAI_VIGILANCE, 1);
        log(state, `${playerName(state, controller)} crée un jeton Samouraï 2/2 avec la vigilance.`);
      },
    },
    {
      label: "−2 : exile une créature engagée ; tu gagnes 2 PV",
      cost: { loyalty: -2 },
      loyaltyInstant: emperorFlash,
      targets: [{ kind: "creature", label: "Cible : une créature engagée", where: (state, _db, iid) => !!state.cards[iid]?.tapped }],
      resolve: ({ state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t && alive(state, t)?.tapped) {
          moveCard(state, t, "exile");
          gainLife(state, controller, 2);
        }
      },
    },
  ],
});
defineChoice("sfEmperorPlus", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    if (!alive(state, i)) continue;
    addCounters(state, i, "+1/+1", 1);
    grantUntilEndOfTurn(state, i, "First strike");
    log(state, `${state.cards[i].name} reçoit un marqueur +1/+1 et l'initiative (première frappe) jusqu'à la fin du tour.`);
  }
});

defineCard("Elspeth, Sun's Champion", {
  complete: true,
  activated: [
    {
      label: "+1 : crée trois jetons Soldat 1/1 blancs",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => {
        createToken(state, controller, SOLDIER, 3);
        log(state, `${playerName(state, controller)} crée trois jetons Soldat.`);
      },
    },
    {
      label: "−3 : détruis toutes les créatures de force 4 ou plus",
      cost: { loyalty: -3 },
      resolve: ({ db, state }) => {
        for (const i of [...state.battlefield]) {
          const c = state.cards[i];
          if (c && isCreature(cardData(db, c)) && power(db, state, c) >= 4) destroy(state, db, i);
        }
      },
    },
    {
      label: "−7 : tu obtiens un emblème « tes créatures ont +2/+2 et le vol »",
      cost: { loyalty: -7 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("sfElspeth");
        log(state, `${playerName(state, controller)} obtient l'emblème d'Elspeth.`);
      },
    },
  ],
});
defineEmblemStatic("sfElspeth", {
  appliesTo: (db, _s, _player, other) => isCreature(cardData(db, other)),
  power: 2,
  toughness: 2,
  keywords: ["Flying"],
});

defineCard("Vronos, Masked Inquisitor", {
  complete: true,
  activated: [
    {
      label: "+1 : jusqu'à deux autres planeswalkers que tu contrôles passent hors phase au début de la prochaine étape de fin",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller, source }) => {
        const opts = pwsOf(db, state, controller).filter((i) => i.iid !== source?.iid).map((i) => i.iid);
        choose(state, controller, "Vronos : choisis jusqu'à deux autres planeswalkers.", opts, 0, 2, "sfVronosPhase");
      },
    },
    {
      label: "−2 : pour chaque adversaire, renvoie jusqu'à un permanent non-terrain qu'il contrôle dans la main de son propriétaire",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => vronosNext(db, state, controller, opponents(state, controller)),
    },
    {
      label: "−7 : un artefact que tu contrôles devient une créature artefact Construction 9/9 avec la vigilance, indestructible et « ne peut pas être bloquée »",
      cost: { loyalty: -7 },
      targets: [{ kind: "artifact", label: "Cible : un artefact que tu contrôles", where: (state, _db, iid, src) => state.cards[iid]?.controller === state.cards[src ?? ""]?.controller }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        t.animated = { power: 9, toughness: 9, type: "Construct", keywords: ["Vigilance", "Indestructible", "Unblockable"], artifact: true, lasting: true };
        log(state, `${t.name} devient une créature artefact Construction 9/9.`);
      },
    },
  ],
});
defineChoice("sfVronosPhase", (_db, state, player, answer) => {
  const iids = answer.iids ?? [];
  if (iids.length) delay(state, "sfPhaseOut", player, { iids });
});
defineChoice("sfPhaseOut", (_db, state, player, _a, data) => {
  phaseOut(state, player, (data.iids as string[]) ?? []);
});
function vronosNext(db: CardDb, state: GameState, controller: number, left: number[]) {
  while (left.length) {
    const pid = left[0];
    const options = battlefieldOf(state, pid).filter((i) => !isLand(cardData(db, i))).map((i) => i.iid);
    if (!options.length) {
      left = left.slice(1);
      continue;
    }
    choose(state, controller, `Vronos : renvoie jusqu'à un permanent non-terrain que ${playerName(state, pid)} contrôle dans la main de son propriétaire.`, options, 0, 1, "sfVronosBounce", { left: left.slice(1) });
    return;
  }
}
defineChoice("sfVronosBounce", (db, state, player, answer, data) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "hand");
  vronosNext(db, state, player, data.left as number[]);
});

defineCard("Ajani Unrelenting", {
  complete: true,
  triggered: [
    {
      label: "Tu actives une capacité de loyauté : crée un jeton Sorcier Soldat 2/2 incolore nommé Cadet",
      event: "activated",
      condition: (_db, _s, me, e) => !!e.loyalty && e.player === me.controller,
      resolve: ({ state, controller }) => {
        createToken(state, controller, CADET, 1);
        log(state, `${playerName(state, controller)} crée un jeton Cadet 2/2.`);
      },
    },
  ],
  activated: [
    {
      label: "+1 : tes créatures gagnent +1/+0 et la célérité jusqu'à la fin du tour",
      cost: { loyalty: 1 },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          pump(state, c.iid, 1, 0);
          grantUntilEndOfTurn(state, c.iid, "Haste");
        }
      },
    },
    {
      label: "−2 : défausse ta main, puis pioche une carte par créature que tu contrôles",
      cost: { loyalty: -2 },
      resolve: ({ db, state, controller }) => {
        for (const i of [...state.players[controller].hand]) moveCard(state, i, "graveyard");
        drawCards(state, controller, creaturesOf(db, state, controller).length);
      },
    },
    {
      label: "−3 : 4 blessures à chaque créature, sauf tes jetons",
      cost: { loyalty: -3 },
      resolve: ({ db, state, controller, source }) => {
        for (const i of [...state.battlefield]) {
          const c = state.cards[i];
          if (!c || !isCreature(cardData(db, c)) || (c.isToken && c.controller === controller)) continue;
          dealDamage(state, db, source ?? null, { kind: "card", iid: i }, 4);
        }
      },
    },
  ],
});

// Kasmina : ses capacités sont aussi celles de tes autres planeswalkers.
const KASMINA_ABILITIES: ActivatedAbility[] = [
  {
    label: "+2 : regard 1",
    cost: { loyalty: 2 },
    resolve: ({ state, controller }) => {
      const top = state.players[controller].library.slice(0, 1);
      if (top.length) choose(state, controller, `Regard 1 : mettre ${state.cards[top[0]].name} au-dessous de ta bibliothèque ? (sinon il reste dessus)`, top, 0, 1, "sfJaceBottom", { owner: controller });
    },
  },
  {
    label: "−X : crée un jeton Fractale 0/0 vert et bleu avec X marqueurs +1/+1",
    cost: { loyalty: 0 },
    resolve: ({ state, controller, source }) => {
      if (!source) return;
      askX(state, controller, "Kasmina : combien de marqueurs de loyauté retirer (X) ?", loyaltyOf(source), "sfKasminaX", { iid: source.iid });
    },
  },
  {
    label: "−8 : cherche un éphémère ou un rituel qui partage une couleur avec ce planeswalker, exile-le, mélange ; tu peux le lancer sans payer son coût de mana",
    cost: { loyalty: -8 },
    resolve: ({ db, state, controller, source }) => {
      if (!source) return;
      const colors = cardData(db, source).colors;
      const options = state.players[controller].library.filter((i) => {
        const c = cardData(db, state.cards[i]);
        return (isInstant(c) || isSorcery(c)) && c.colors.some((x) => colors.includes(x));
      });
      if (!options.length) {
        log(state, "Kasmina : aucune carte trouvée.");
        return shuffle(state, state.players[controller].library);
      }
      choose(state, controller, "Kasmina : choisis un éphémère ou un rituel qui partage une couleur avec ce planeswalker (il sera exilé).", options, 0, 1, "sfKasminaSearch");
    },
  },
];
defineChoice("sfKasminaX", (_db, state, player, answer, data) => {
  const max = data.max as number;
  const x = max - (answer.mode ?? 0);
  const src = alive(state, data.iid as string);
  if (src) src.counters.loyalty = Math.max(0, loyaltyOf(src) - x);
  const [iid] = createToken(state, player, FRACTAL, 1);
  if (iid && x > 0) addCounters(state, iid, "+1/+1", x);
  log(state, `${playerName(state, player)} crée un jeton Fractale avec ${x} marqueur(s) +1/+1.`);
});
defineChoice("sfKasminaSearch", async (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") {
    moveCard(state, iid, "exile");
    log(state, `${playerName(state, player)} exile ${state.cards[iid].name}.`);
    shuffle(state, state.players[player].library);
    askYesNo(state, player, `Kasmina : lancer ${state.cards[iid].name} sans payer son coût de mana ?`, "sfKasminaCast", { iid });
    return;
  }
  shuffle(state, state.players[player].library);
  void db;
});
defineChoice("sfKasminaCast", async (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const { castWithoutPaying } = await import("../game.ts");
  castWithoutPaying(db, state, player, data.iid as string);
});
defineCard("Kasmina, Enigma Sage", {
  complete: true,
  activated: KASMINA_ABILITIES,
  statics: [
    {
      label: "Tes autres planeswalkers ont les capacités de loyauté de Kasmina",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && o.iid !== me.iid && isPW(db, o),
      activated: KASMINA_ABILITIES,
    },
  ],
});

// ───────────────────────── Tamiyo, Inquisitive Student // Seasoned Scholar ─────────────────────────

defineCard("Tamiyo, Inquisitive Student // Tamiyo, Seasoned Scholar", {
  complete: true,
  triggered: [
    {
      label: "Attaque : enquête (crée un indice)",
      event: "attacks",
      condition: (_db, _s, me, e) => e.iid === me.iid && !me.transformed,
      resolve: ({ state, controller }) => {
        createToken(state, controller, CLUE, 1);
        log(state, `${playerName(state, controller)} enquête : un jeton Indice.`);
      },
    },
    {
      label: "Tu pioches ta troisième carte du tour : exile Tamiyo, puis renvoie-la sur le champ de bataille transformée",
      event: "draw",
      condition: (_db, _s, me, e) => !me.transformed && e.player === me.controller && e.amount === 3,
      resolve: ({ db, state, source }) => {
        const me = alive(state, source?.iid);
        if (!me || me.transformed) return;
        moveCard(state, me.iid, "exile");
        const back = state.cards[me.iid];
        if (back?.zone !== "exile") return;
        moveCard(state, me.iid, "battlefield");
        back.transformed = true;
        back.counters.loyalty = loyaltyGain(state, back.controller, parseInt(cardData(db, back).loyalty ?? "0", 10) || 0);
        log(state, `${back.name} revient sur le champ de bataille transformée.`);
      },
    },
  ],
});
defineCard("Tamiyo, Seasoned Scholar", {
  complete: true,
  activated: [
    {
      label: "+2 : jusqu'à ton prochain tour, chaque créature qui t'attaque ou attaque un de tes planeswalkers gagne −1/−0 jusqu'à la fin du tour",
      cost: { loyalty: 2 },
      resolve: ({ state, controller }) => {
        (state.sfEffects ??= []).push({ kind: "tamiyoShrink", until: controller, owner: controller });
        log(state, `${playerName(state, controller)} : les attaquants perdent 1 de force jusqu'à son prochain tour.`);
      },
    },
    {
      label: "−3 : renvoie un éphémère ou un rituel de ton cimetière dans ta main ; si elle est verte, ajoute un mana de la couleur de ton choix",
      cost: { loyalty: -3 },
      resolve: ({ db, state, controller }) => {
        const opts = state.players[controller].graveyard.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return isInstant(c) || isSorcery(c);
        });
        choose(state, controller, "Tamiyo : reprends un éphémère ou un rituel de ton cimetière.", opts, 1, 1, "sfTamiyoReturn");
      },
    },
    {
      label: "−7 : pioche la moitié des cartes de ta bibliothèque (arrondi au supérieur) ; tu obtiens un emblème « tu n'as pas de taille de main maximale »",
      cost: { loyalty: -7 },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, Math.ceil(state.players[controller].library.length / 2));
        state.players[controller].noMaxHand = true;
        (state.players[controller].emblems ??= []).push("sfNoMaxHand");
        log(state, `${playerName(state, controller)} obtient l'emblème de Tamiyo (pas de taille de main maximale).`);
      },
    },
  ],
});
defineChoice("sfTamiyoReturn", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "graveyard") continue;
    moveCard(state, i, "hand");
    if (cardData(db, state.cards[i]).colors.includes("G")) {
      askMode(state, player, "Tamiyo : ajoute un mana de la couleur de ton choix.", ["Blanc", "Bleu", "Noir", "Rouge", "Vert"], "sfAnyMana", {});
    }
  }
});
defineChoice("sfAnyMana", (_db, state, player, answer) => {
  const color = (["W", "U", "B", "R", "G"] as const)[answer.mode ?? 0];
  state.players[player].manaPool[color]++;
  log(state, `${playerName(state, player)} ajoute un mana ${color}.`);
});
defineKeywordAbility("tamiyoShrink", {
  label: "Tamiyo, Seasoned Scholar : l'attaquant gagne −1/−0 jusqu'à la fin du tour",
  event: "attacks",
  condition: () => false,
  resolve: ({ state, event }) => {
    if (event.iid && alive(state, event.iid)) pump(state, event.iid, -1, 0);
  },
});
