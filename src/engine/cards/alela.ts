// Cartes du deck « Alela, Cunning Conqueror » (fées), ajout du 2026-12-22.
// Règles ajoutées au moteur pour ces cartes : évasion depuis le cimetière et exil facultatif au lancement (game/stack.ts),
// restriction de lancement (game/costs.ts), force/endurance de base fixées (characteristics.ts), rebond, Theoretical
// Duplication (events.ts), Mystic Reflection et Oona's Blackguard (ops.ts), Mocking Doppelganger (stateBased.ts),
// Likeness Looter (game/abilities.ts).
import type { GameEvent } from "../cardScripts.ts";
import { chosenModes } from "../events.ts";
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type AltCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isInstant, isLand, isLegendary, isPermanentCard, isPlaneswalker } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump } from "../effects.ts";
import { askYesNo, castWithoutPaying } from "../game.ts";
import { counterItem } from "../game/actions.ts";
import { copySpell } from "../game/stack.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, make, self, spell, targetCard } from "./lib/base.ts";
import { chosenTargets, legalTargets, perPlayerTargets } from "./lib/chosenTargets.ts";
import { counterUnlessPays, enterAsCopy, modalSpell, phaseOut, targetSpellItem } from "./lib/common.ts";
import { copyTokens } from "./lib/actions.ts";
import { foretell } from "./lib/zones.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const FAERIE_ROGUE = tokenDef("Faerie Rogue", "Token Creature — Faerie Rogue", 1, 1, ["B"], ["Flying"]);
const PIRATE = tokenDef("Pirate", "Token Creature — Pirate", 4, 2, ["R"], [], "This token can't block.");
const BOAR = tokenDef("Boar", "Token Creature — Boar", 2, 2, ["G"]);
const FROG_LIZARD = tokenDef("Frog Lizard", "Token Creature — Frog Lizard", 3, 3, ["G"]);
const LOOTER_X = "{X}: This creature becomes a copy of target creature card in your graveyard with mana value X, except it has flying and this ability. Activate only as a sorcery.";

const isFaerie = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Faerie");
const faeriesOf = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isFaerie(db, state, i));
const creatureIds = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
const mine = (me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield";
const living = (state: GameState) => state.players.filter((p) => !p.lost).map((p) => p.id);

/** « Votre premier sort pendant le tour de chaque adversaire ». */
const firstSpellOnFoeTurn = (_db: CardDb, state: GameState, me: CardInstance, e: { player?: number }) =>
  e.player === me.controller && isOpponent(state, me.controller, state.activePlayer) && state.players[me.controller].spellsCast === 1;

/**
 * « Chaque fois qu'un ou plusieurs … infligent des blessures de combat à un joueur » : ne se déclenche qu'une fois par joueur
 * blessé, sur le dernier événement du groupe, qui porte le total des blessures.
 */
type Tallied = { iid?: string; player?: number; amount?: number; kind?: string; tally?: Record<string, number> };
function oneOrMore(type: string) {
  return (db: CardDb, state: GameState, me: CardInstance, e: Tallied) => {
    const ok = (iid?: string) => !!iid && !!state.cards[iid] && state.cards[iid].controller === me.controller && hasCreatureType(db, state, state.cards[iid], type);
    if (!ok(e.iid)) return false;
    const later = (state.events as Tallied[]).find((x) => x.kind === "combatDamagePlayer" && x.player === e.player && ok(x.iid));
    if (!later) return true;
    (later.tally ??= {})[me.iid] = (e.tally?.[me.iid] ?? e.amount ?? 0) + (later.amount ?? 0);
    return false;
  };
}

function discardChoice(state: GameState, player: number) {
  choose(state, player, "Quelle carte défausser ?", [...state.players[player].hand], 1, 1, "alDiscard");
}
defineChoice("alDiscard", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
    moveCard(state, iid, "graveyard");
  }
});
defineChoice("alSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

// ───────────────────────── Commandant et créatures ─────────────────────────

defineCard("Alela, Cunning Conqueror", {
  complete: true,
  triggered: [
    { label: "Premier sort pendant le tour d'un adversaire : une Fée Gredin 1/1", event: "cast", condition: firstSpellOnFoeTurn, resolve: ({ state, controller }) => void make(state, controller, FAERIE_ROGUE) },
    {
      label: "Tes Fées blessent un joueur : provoquer une de ses créatures",
      event: "combatDamagePlayer",
      condition: oneOrMore("Faerie"),
      anyTargets: {
        spec: { kind: "creature", label: "Cible : une créature de ce joueur" },
        specFor: (item) => ({ kind: "creature", label: "Cible : une créature de ce joueur", where: (s, _d, iid) => s.cards[iid].controller === (item.data?.event as GameEvent | undefined)?.player }),
        prompt: "Alela : quelle créature provoquer ?",
        min: 1,
        max: 1,
      },
      resolve: viaChoice("alGoad"),
    },
  ],
});
defineChoice("alGoad", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.goadedBy = player;
  log(state, `${c.name} est provoqué.`);
});

defineCard("Anowon, the Ruin Thief", {
  complete: true,
  statics: [{ label: "Les autres Gredins +1/+1", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Rogue"), power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Tes Gredins blessent un joueur : il meule autant de cartes",
      event: "combatDamagePlayer",
      condition: oneOrMore("Rogue"),
      resolve: ({ db, state, controller, source, event }) => {
        const n = (event as Tallied).tally?.[source?.iid ?? ""] ?? event.amount ?? 0;
        const milled = mill(state, event.player!, n);
        if (milled.some((i) => state.cards[i] && isCreature(cardData(db, state.cards[i])))) drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Archmage of Echoes", {
  complete: true,
  triggered: [
    {
      label: "Sort de permanent Fée ou Sorcier : le copier",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && e.player === me.controller && isPermanentCard(cardData(db, c)) && (hasCreatureType(db, state, c, "Faerie") || hasCreatureType(db, state, c, "Wizard"));
      },
      resolve: ({ state, controller, event }) => {
        const item = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (item) copySpell(state, item, controller);
      },
    },
  ],
});

defineCard("Blightwing Bandit", {
  complete: true,
  triggered: [
    {
      label: "Premier sort pendant le tour d'un adversaire : exiler le dessus de sa bibliothèque (jouable)",
      event: "cast",
      condition: firstSpellOnFoeTurn,
      resolve: ({ state, controller }) => {
        const top = state.players[state.activePlayer].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player: controller, anyMana: true };
        log(state, `${playerName(state, controller)} exile face cachée la carte du dessus de ${playerName(state, state.activePlayer)} : il peut la jouer.`);
      },
    },
  ],
});

const petty = [{ kind: "nonlandPermanentOpponent" as const, label: "Cible : un permanent non-terrain adverse" }];
defineCard("Brazen Borrower // Petty Theft", {
  complete: true, // « ne peut bloquer que des créatures volantes » : characteristics.ts (canBlock)
  spell: {
    targets: [],
    summary: "Créature 3/1 éclair et vol ; aventure Petty Theft : renvoie un permanent adverse.",
    resolve: () => undefined,
    alt: [
      {
        key: "adventure",
        label: "Aventure — Petty Theft {1}{U} : renvoyer un permanent non-terrain adverse",
        cost: "{1}{U}",
        targets: petty,
        instant: true,
        adventure: true,
        resolve: ({ state, targets }) => {
          const t = alive(state, targetCard(targets[0]));
          if (t) moveCard(state, t.iid, "hand");
        },
      },
    ],
  },
});

defineCard("Likeness Looter", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "{T} : piocher puis défausser",
      cost: { tap: true },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        discardChoice(state, controller);
      },
    },
    {
      label: "{X} : devient une copie d'une créature de ton cimetière (valeur X), avec le vol",
      cost: { mana: "{X}" },
      sorcery: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
      checkTargets: (db, state, _inst, targets: Target[], x) => {
        const t = targetCard(targets[0]);
        return t && cardData(db, state.cards[t]).cmc === x ? null : "La carte ciblée doit avoir une valeur de mana égale à X.";
      },
      resolve: ({ db, state, source, targets }) => {
        const t = targetCard(targets[0]);
        if (source?.zone !== "battlefield" || !t || state.cards[t]?.zone !== "graveyard") return;
        const card = structuredClone(cardData(db, state.cards[t]));
        card.keywords = [...new Set([...card.keywords, "Flying"])];
        card.oracleText = `Flying\n${card.oracleText}\n${LOOTER_X}`;
        source.copied = card;
        log(state, `Likeness Looter devient une copie de ${card.name}.`);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

defineCard("Mocking Doppelganger", {
  complete: true, // provocation des créatures de même nom : game/stateBased.ts
  spell: enterAsCopy("Mocking Doppelganger", {
    filter: (_db, _s, model, me) => model.controller !== me.controller,
    prompt: "Mocking Doppelganger : quelle créature adverse copier ?",
    summary: "Peut arriver en copie d'une créature adverse ; les autres du même nom sont provoquées.",
    modify: (card) => {
      card.oracleText = `${card.oracleText}\nOther creatures with the same name as this creature are goaded.`;
    },
  }),
});

defineCard("Nettling Nuisance", {
  complete: true,
  triggered: [
    {
      label: "Tes Fées blessent un joueur : il crée un Pirate 4/2 provoqué",
      event: "combatDamagePlayer",
      condition: oneOrMore("Faerie"),
      resolve: ({ state, controller, event }) => {
        for (const iid of make(state, event.player!, PIRATE)) {
          state.cards[iid].goadedBy = controller;
          state.cards[iid].goadForever = true;
        }
      },
    },
  ],
});

defineCard("Obyra, Dreaming Duelist", {
  complete: true,
  triggered: [
    {
      label: "Une autre Fée arrive : chaque adversaire perd 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && mine(me, c) && isFaerie(db, state, c);
      },
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});

defineCard("Oona's Blackguard", {
  complete: true, // marqueur à l'arrivée des autres Gredins : ops.ts
  triggered: [
    {
      label: "Une créature avec un marqueur +1/+1 blesse un joueur : il se défausse",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.controller === me.controller && (c.counters["+1/+1"] ?? 0) > 0;
      },
      resolve: ({ state, event }) => discardChoice(state, event.player!),
    },
  ],
});

function rankle(db: CardDb, state: GameState, mask: number) {
  const players = living(state);
  if (mask & 1) for (const p of players) discardChoice(state, p);
  if (mask & 2) for (const p of players) {
    loseLife(state, p, 1);
    drawCards(state, p, 1);
  }
  if (mask & 4) for (const p of players) choose(state, p, "Rankle : quelle créature sacrifier ?", creatureIds(db, state, p), 1, 1, "alSacrifice");
}
const RANKLE_MODES = ["chaque joueur se défausse d'une carte", "chaque joueur perd 1 PV et pioche", "chaque joueur sacrifie une créature"];
defineCard("Rankle, Master of Pranks", {
  complete: true,
  triggered: [
    {
      label: "Blesse un joueur : choisir n'importe quel nombre d'effets",
      event: "combatDamagePlayer",
      condition: self,
      modes: RANKLE_MODES.map((name) => ({ name: name[0].toUpperCase() + name.slice(1) })),
      modeCount: { min: 0, max: 3 },
      resolve: ({ db, state, item }) => rankle(db, state, chosenModes(item).reduce((m, k) => m | (1 << k), 0)),
    },
  ],
});

defineCard("Scion of Oona", {
  complete: true,
  statics: [
    { label: "Les autres Fées ont le linceul", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isFaerie(db, state, o), keywords: ["Shroud"] },
  ],
});

defineCard("Spellstutter Sprite", {
  complete: true,
  triggered: [
    {
      label: "Arrive : contrecarrer un sort de valeur de mana X ou moins (X = tes Fées)",
      event: "etb",
      condition: self,
      targets: [
        {
          kind: "spell",
          label: "Cible : un sort (valeur de mana ≤ nombre de tes Fées)",
          where: (state, db, iid, src) => {
            const me = src ? state.cards[src] : undefined;
            const c = state.cards[iid];
            const item = state.stack.find((s) => s.iid === iid && !s.ability);
            return !!me && !!c && cardData(db, c).cmc + (item?.x ?? 0) <= faeriesOf(db, state, me.controller).length;
          },
        },
      ],
      resolve: ({ db, state, targets }) => {
        const item = targetSpellItem(state, targets[0]);
        if (item) counterItem(db, state, item);
      },
    },
  ],
});

defineCard("Talion, the Kindly Lord", {
  complete: true,
  triggered: [
    {
      label: "Arrive : choisir un nombre de 1 à 10",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        if (source) ask(state, { kind: "chooseMode", player: controller, prompt: "Talion : choisis un nombre.", modes: Array.from({ length: 10 }, (_, i) => String(i + 1)), key: "alTalion", data: { iid: source.iid } });
      },
    },
    {
      label: "Un adversaire lance un sort du nombre choisi : il perd 2 PV, tu pioches",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        if (!c || e.player === undefined || !isOpponent(state, me.controller, e.player) || me.chosenNumber === undefined) return false;
        const card = cardData(db, c);
        const x = state.stack.find((s) => s.iid === c.iid && !s.ability)?.x ?? 0;
        const n = me.chosenNumber;
        return card.cmc + x === n || (card.power !== undefined && (Number(card.power) === n || Number(card.toughness) === n));
      },
      resolve: ({ state, controller, event }) => {
        loseLife(state, event.player!, 2);
        drawCards(state, controller, 1);
      },
    },
  ],
});
defineChoice("alTalion", (_db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!c) return;
  c.chosenNumber = (answer.mode ?? 0) + 1;
  log(state, `${playerName(state, player)} choisit le nombre ${c.chosenNumber} (Talion).`);
});

const otherFaerieDies = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string; snapshot?: CardInstance }) =>
  !!e.snapshot && e.iid !== me.iid && e.snapshot.controller === me.controller && isFaerie(db, state, e.snapshot);
defineCard("Tegwyll, Duke of Splendor", {
  complete: true,
  statics: [{ label: "Les autres Fées +1/+1", appliesTo: (db, state, me, o) => mine(me, o) && o.iid !== me.iid && isCreature(cardData(db, o)) && isFaerie(db, state, o), power: 1, toughness: 1 }],
  triggered: [
    {
      label: "Une autre Fée à toi meurt : piocher et perdre 1 PV",
      event: "dies",
      condition: otherFaerieDies,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});

defineCard("Wavebreak Hippocamp", {
  complete: true,
  triggered: [{ label: "Premier sort pendant le tour d'un adversaire : piocher", event: "cast", condition: firstSpellOnFoeTurn, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

// ───────────────────────── Terrain, enchantements, artefacts ─────────────────────────

defineCard("Secluded Glen", { complete: true, etb: { reveal: ["Faerie"] } });

defineCard("Faerie Tauntings", {
  complete: true,
  triggered: [
    {
      label: "Sort pendant le tour d'un adversaire : chaque adversaire peut perdre 1 PV",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && isOpponent(state, me.controller, state.activePlayer),
      resolve: ({ state, controller }) => askYesNo(state, controller, "Faerie Tauntings : faire perdre 1 PV à chaque adversaire ?", "alTauntings", {}),
    },
  ],
});
defineChoice("alTauntings", (_db, state, player, answer) => {
  if (answer.yes) for (const o of opponents(state, player)) loseLife(state, o, 1);
});

const addHour: TriggeredAbility = {
  label: "Entretien : un marqueur d'heure",
  event: "upkeep",
  condition: () => true,
  resolve: ({ state, source }) => {
    if (source?.zone === "battlefield") addCounters(state, source.iid, "hour", 1);
  },
};
defineCard("Midnight Clock", {
  complete: true,
  activated: [{ label: "{2}{U} : un marqueur d'heure", cost: { mana: "{2}{U}" }, resolve: ({ state, source }) => { if (source?.zone === "battlefield") addCounters(state, source.iid, "hour", 1); } }],
  triggered: [
    addHour,
    {
      label: "Douzième heure : mélanger main et cimetière, piocher sept cartes, exiler l'horloge",
      event: "counters",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.from === "hour" && (me.counters.hour ?? 0) >= 12 && (me.counters.hour ?? 0) - (e.amount ?? 0) < 12,
      resolve: ({ state, controller, source }) => {
        const p = state.players[controller];
        for (const iid of [...p.hand, ...p.graveyard]) moveCard(state, iid, "library");
        shuffle(state, p.library);
        drawCards(state, controller, 7);
        if (source?.zone === "battlefield") moveCard(state, source.iid, "exile");
      },
    },
  ],
});

defineCard("Misleading Signpost", {
  complete: true,
  triggered: [
    {
      label: "Arrive pendant la déclaration des attaquants : rediriger un attaquant",
      event: "etb",
      condition: (_db, state, me, e) => e.iid === me.iid && state.step === "declareAttackers",
      targets: [{ kind: "creature", label: "Cible : une créature attaquante", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ db, state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        const options: { label: string; defender: number; planeswalker?: string }[] = [];
        for (const p of living(state)) {
          if (!isOpponent(state, c.controller, p)) continue;
          options.push({ label: playerName(state, p), defender: p });
          for (const pw of battlefieldOf(state, p).filter((i) => isPlaneswalker(cardData(db, i)))) options.push({ label: `${pw.name} (${playerName(state, p)})`, defender: p, planeswalker: pw.iid });
        }
        ask(state, { kind: "chooseMode", player: controller, prompt: `Qui ${c.name} attaque-t-il ?`, modes: options.map((o) => o.label), key: "alRedirect", data: { iid: c.iid, options } });
      },
    },
  ],
});
defineChoice("alRedirect", (_db, state, _p, answer, data) => {
  const o = (data.options as { label: string; defender: number; planeswalker?: string }[])[answer.mode ?? 0];
  const a = state.combat?.attacks.find((x) => x.attacker === data.iid);
  if (!a || !o) return;
  a.defender = o.defender;
  if (o.planeswalker) a.planeswalker = o.planeswalker;
  else delete a.planeswalker;
  log(state, `${state.cards[a.attacker].name} attaque désormais ${o.label}.`);
});

defineCard("Bident of Thassa", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "{1}{U}, {T} : les créatures adverses attaquent ce tour-ci",
      cost: { mana: "{1}{U}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const o of opponents(state, controller)) for (const iid of creatureIds(db, state, o)) grantUntilEndOfTurn(state, iid, "Attacks each combat if able");
      },
    },
  ],
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur : tu peux piocher",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Bident of Thassa : piocher une carte ?", "alBident", {}),
    },
  ],
} as Parameters<typeof defineCard>[1]);
defineChoice("alBident", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});

defineCard("Eaten by Piranhas", {
  complete: true,
  hostEffect: { loseAbilities: true, animated: { power: 1, toughness: 1, type: "Skeleton", keywords: [], colors: ["B"], onlyCreature: true, lasting: true } },
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const counterSpellTarget = [{ kind: "spell" as const, label: "Cible : un sort" }];

spell("Wail of the Nim", modalSpell({
  cost: "{2}{B}",
  pick: "any",
  instant: true,
  summary: "Régénère tes créatures ou 1 blessure à tout le monde ; enchevêtrement {B} pour les deux.",
  costOf: (combo) => (combo.length === 2 ? "{2}{B}{B}" : null),
  modes: [
    {
      name: "Régénérer tes créatures",
      targets: [],
      run: ({ db, state, controller }) => {
        for (const iid of creatureIds(db, state, controller)) state.cards[iid].regen = (state.cards[iid].regen ?? 0) + 1;
      },
    },
    {
      name: "1 blessure à chaque créature et joueur",
      targets: [],
      run: ({ db, state, source }) => {
        for (const p of living(state)) {
          for (const iid of creatureIds(db, state, p)) dealDamage(state, db, source ?? null, { kind: "card", iid }, 1);
          dealDamage(state, db, source ?? null, { kind: "player", player: p }, 1);
        }
      },
    },
  ],
}));

spell("Peek", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Regarde la main d'un joueur, pioche une carte.",
  resolve: ({ state, controller, targets }) => {
    const t = targets[0];
    if (t?.kind === "player" && state.players[t.player].hand.length) ask(state, { kind: "choosePermanents", player: controller, prompt: `Main de ${playerName(state, t.player)} (Peek) : valide quand tu as vu.`, options: [...state.players[t.player].hand], min: 0, max: 0, key: "alSeen", data: {} });
    drawCards(state, controller, 1);
  },
});
defineChoice("alSeen", () => undefined);

spell("Peppersmoke", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "-1/-1 ; si tu contrôles une Fée, pioche.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) pump(state, t.iid, -1, -1);
    if (faeriesOf(db, state, controller).length) drawCards(state, controller, 1);
  },
});

spell("Sapphire Charm", modalSpell({
  cost: "{U}",
  pick: 1,
  instant: true,
  summary: "Pioche à l'entretien, vol, ou mise hors phase.",
  modes: [
    { name: "Un joueur pioche au prochain entretien", targets: [{ kind: "player", label: "Cible : un joueur" }], run: ({ state }, t) => { if (t[0]?.kind === "player") (state.upkeepDraws ??= []).push(t[0].player); } },
    { name: "Une créature gagne le vol", targets: [{ kind: "creature", label: "Cible : une créature" }], run: ({ state }, t) => { const c = alive(state, targetCard(t[0])); if (c) grantUntilEndOfTurn(state, c.iid, "Flying"); } },
    { name: "Une créature adverse passe hors phase", targets: [{ kind: "creatureOpponent", label: "Cible : une créature adverse" }], run: ({ state }, t) => { const c = alive(state, targetCard(t[0])); if (c) phaseOut(state, c.controller, [c.iid]); } },
  ],
}));

spell("Silundi Vision // Silundi Isle", {
  targets: [],
  summary: "Regarde six cartes, prends un éphémère ou un rituel, le reste dessous au hasard.",
  resolve: ({ db, state, controller }) => {
    const top = state.players[controller].library.slice(0, 6);
    const options = top.filter((i) => { const c = cardData(db, state.cards[i]); return isInstant(c) || /\bSorcery\b/.test(c.typeLine); });
    if (options.length) choose(state, controller, "Silundi Vision : révéler un éphémère ou un rituel ? (aucun = non)", options, 0, 1, "alSilundi", { top });
    else bottomRandom(state, controller, top);
  },
});
function bottomRandom(state: GameState, player: number, iids: string[]) {
  const rest = iids.filter((i) => state.players[player].library.includes(i));
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
}
defineChoice("alSilundi", (_db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  if (pick) {
    log(state, `${playerName(state, player)} révèle ${state.cards[pick].name} et la prend en main.`);
    moveCard(state, pick, "hand");
  }
  bottomRandom(state, player, data.top as string[]);
});

const cling = ({ db, state, controller, targets }: Parameters<NonNullable<AltCost["resolve"]>>[0]) => {
  const t = targetCard(targets[0]);
  if (!t || state.cards[t]?.zone !== "graveyard") return;
  const creature = isCreature(cardData(db, state.cards[t]));
  moveCard(state, t, "exile");
  if (creature) gainLife(state, controller, 3);
  else drawCards(state, controller, 1);
};
const anyGraveyardCard = [{ kind: "graveyardCard" as const, label: "Cible : une carte dans un cimetière" }];
spell("Cling to Dust", {
  targets: anyGraveyardCard,
  summary: "Exile une carte d'un cimetière : 3 PV si c'était une créature, sinon une carte. Évasion.",
  resolve: cling,
  alt: [{ key: "escape", label: "Évasion {3}{B}, exiler cinq autres cartes de ton cimetière", cost: "{3}{B}", targets: anyGraveyardCard, fromGraveyard: true, instant: true, escape: 5, available: (_db, state, player, inst) => state.players[player].graveyard.filter((i) => i !== inst.iid).length >= 5, resolve: cling }],
});

const SWINE = chosenTargets({ key: "alSwine", name: "Curse of the Swine", spec: { kind: "creature", label: "Cible : une créature" }, count: (x) => ({ min: x, max: x }), label: (x) => `${x} créature(s) à exiler` });
spell("Curse of the Swine", {
  targets: [],
  ...SWINE,
  summary: "Exile X créatures ciblées ; leurs contrôleurs reçoivent des Sangliers 2/2.",
  resolve: ({ db, state, controller, item }) => {
    for (const iid of legalTargets(db, state, controller, item, SWINE.anyTargets)) {
      const c = alive(state, iid);
      if (!c) continue;
      const who = c.controller;
      moveCard(state, iid, "exile");
      make(state, who, BOAR);
    }
  },
});

spell("Force of Despair", {
  targets: [],
  summary: "Détruit toutes les créatures arrivées ce tour-ci.",
  resolve: ({ db, state }) => {
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c?.enteredTurn === state.turn && isCreature(cardData(db, c))) destroy(state, db, iid);
    }
  },
  alt: [
    {
      key: "despair",
      label: "Exiler une carte noire de ta main (pas pendant ton tour)",
      cost: "",
      targets: [],
      instant: true,
      available: (_db, state, player) => state.activePlayer !== player,
      additional: { label: "une carte noire à exiler de ta main", zone: "hand", filter: (db, _s, i) => cardData(db, i).colors.includes("B" as never) },
    },
  ],
});

spell("Mystic Reflection", {
  targets: [{ kind: "creature", label: "Cible : une créature non légendaire", where: (state: GameState, db: CardDb, iid: string) => !isLegendary(cardData(db, state.cards[iid])) }],
  summary: "Les prochaines créatures qui arrivent ce tour-ci sont des copies de la cible. Présage {U}.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) state.reflection = { turn: state.turn, card: structuredClone(cardData(db, { ...t, animated: undefined })) };
  },
}, { activated: [foretell] });

spell("Rapid Hybridization", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Détruit une créature (sans régénération) ; son contrôleur reçoit un Grenouille-lézard 3/3.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const who = t.controller;
    destroy(state, db, t.iid, true);
    make(state, who, FROG_LIZARD);
  },
});

spell("You Are Already Dead", {
  targets: [{ kind: "creature", label: "Cible : une créature blessée ce tour-ci", where: (state, _db, iid) => state.cards[iid].damage > 0 || state.cards[iid].deathtouched }],
  summary: "Détruit une créature blessée ce tour-ci, pioche une carte.",
  resolve: ({ db, state, controller, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) destroy(state, db, t.iid);
    drawCards(state, controller, 1);
  },
});

const throng = (prowl: boolean) => ({ state, controller }: { state: GameState; controller: number }) => {
  const x = opponents(state, controller).reduce((n, o) => n + (state.players[o].damageTaken?.turn === state.turn ? state.players[o].damageTaken!.n : 0), 0);
  make(state, controller, FAERIE_ROGUE, x);
  if (prowl) {
    (state.extraTurns ??= []).unshift(controller);
    log(state, `${playerName(state, controller)} jouera un tour supplémentaire.`);
  }
};
spell("Notorious Throng", {
  targets: [],
  summary: "Autant de Fées Gredins que les blessures infligées aux adversaires ; par rôde : un tour de plus.",
  resolve: throng(false),
  alt: [{ key: "prowl", label: "Rôde {5}{U} (et tour supplémentaire)", cost: "{5}{U}", targets: [], available: (_db, state, player) => state.players[player].rogueHit === state.turn, resolve: throng(true) }],
});

spell("Theoretical Duplication", {
  targets: [],
  summary: "Ce tour-ci, chaque créature non-jeton adverse qui arrive est copiée.",
  resolve: ({ state, controller }) => void (state.dupWatch ??= []).push({ turn: state.turn, controller }),
});
defineKeywordAbility("alDuplicate", {
  label: "Theoretical Duplication",
  event: "etb",
  condition: () => false,
  resolve: ({ db, state, controller, event }) => {
    const c = event.iid ? state.cards[event.iid] : undefined;
    if (c) copyTokens(db, state, controller, c, 1);
  },
});

spell("Beyeen Veil // Beyeen Coast", {
  targets: [],
  summary: "Les créatures adverses ont -2/-0.",
  resolve: ({ db, state, controller }) => {
    for (const o of opponents(state, controller)) for (const iid of creatureIds(db, state, o)) pump(state, iid, -2, 0);
  },
});

spell(
  "Hagra Mauling // Hagra Broodpit",
  {
    targets: [{ kind: "creature", label: "Cible : une créature" }],
    summary: "Détruit une créature ({1} de moins si un adversaire n'a pas de terrain de base).",
    resolve: ({ db, state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t) destroy(state, db, t.iid);
    },
  },
  { selfReduction: (db, state, player) => (opponents(state, player).some((o) => !battlefieldOf(state, o).some((i) => isLand(cardData(db, i)) && /\bBasic\b/.test(cardData(db, i).typeLine))) ? 1 : 0) },
);

spell("Leadership Vacuum", {
  targets: [{ kind: "player", label: "Cible : un joueur" }],
  summary: "Ses commandants retournent dans la zone de commandement ; pioche.",
  resolve: ({ state, controller, targets }) => {
    const t = targets[0];
    if (t?.kind === "player") for (const c of battlefieldOf(state, t.player).filter((i) => i.isCommander)) {
      moveCard(state, c.iid, "command");
      log(state, `${c.name} retourne dans la zone de commandement.`);
    }
    drawCards(state, controller, 1);
  },
});

spell("Jwari Disruption // Jwari Ruins", {
  targets: counterSpellTarget,
  summary: "Contrecarre un sort à moins que son contrôleur paie {1}.",
  resolve: ({ state, targets }) => counterUnlessPays(state, targetSpellItem(state, targets[0]), "{1}", "Jwari Disruption"),
});

const MARCH = chosenTargets({ key: "alMarch", name: "March of Swirling Mist", spec: { kind: "creature", label: "Cible : une créature" }, count: (x) => ({ min: 0, max: x }), label: (x) => `jusqu'à ${x} créature(s) à mettre hors phase` });
spell("March of Swirling Mist", {
  targets: [],
  ...MARCH,
  summary: "Jusqu'à X créatures ciblées passent hors phase ({2} de moins par carte bleue exilée de la main).",
  exileHand: { each: 2, label: "cartes bleues à exiler de ta main", filter: (db, _s, i) => cardData(db, i).colors.includes("U" as never) },
  resolve: ({ db, state, controller, item }) => {
    for (const iid of legalTargets(db, state, controller, item, MARCH.anyTargets)) {
      const c = alive(state, iid);
      if (c) phaseOut(state, c.controller, [iid]);
    }
  },
});

spell("Soul Shatter", {
  targets: [],
  summary: "Chaque adversaire sacrifie sa créature ou son planeswalker de plus haute valeur de mana.",
  resolve: ({ db, state, controller }) => {
    for (const o of opponents(state, controller)) {
      const list = battlefieldOf(state, o).filter((i) => isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i)));
      const top = Math.max(...list.map((i) => cardData(db, i).cmc));
      choose(state, o, "Soul Shatter : lequel sacrifier ?", list.filter((i) => cardData(db, i).cmc === top).map((i) => i.iid), 1, 1, "alSacrifice");
    }
  },
});

spell("Reins of Power", {
  targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
  summary: "Dégage et échange les créatures avec un adversaire jusqu'à la fin du tour ; célérité.",
  resolve: ({ db, state, controller, targets }) => {
    const t = targets[0];
    if (t?.kind !== "player") return;
    const ours = creatureIds(db, state, controller);
    const theirs = creatureIds(db, state, t.player);
    for (const iid of [...ours, ...theirs]) {
      const c = state.cards[iid];
      c.tapped = false;
      c.eotControl ??= c.controller;
      c.controller = ours.includes(iid) ? t.player : controller;
      grantUntilEndOfTurn(state, iid, "Haste");
    }
  },
});

const counter = ({ db, state, targets }: Parameters<NonNullable<AltCost["resolve"]>>[0]) => {
  const item = targetSpellItem(state, targets[0]);
  if (item) counterItem(db, state, item);
};
spell("Forbid", {
  targets: counterSpellTarget,
  summary: "Contrecarre un sort. Rachat : défausse deux cartes pour le reprendre en main.",
  resolve: counter,
  alt: [
    {
      key: "buyback",
      label: "Rachat — défausser deux cartes (Forbid revient en main)",
      cost: "{1}{U}{U}",
      targets: counterSpellTarget,
      instant: true,
      additional: { label: "deux cartes à défausser", zone: "hand", discard: true, count: 2, filter: () => true },
      resolve: (ctx) => {
        counter(ctx);
        if (ctx.item.iid && ctx.state.cards[ctx.item.iid]?.zone === "stack") moveCard(ctx.state, ctx.item.iid, "hand");
      },
    },
  ],
});

spell("Flatline", {
  targets: [],
  summary: "Les créatures adverses ont une force et une endurance de base de 0/1.",
  resolve: ({ db, state, controller }) => {
    for (const o of opponents(state, controller)) for (const iid of creatureIds(db, state, o)) state.cards[iid].basePT = [0, 1];
  },
});

spell("Illusionist's Gambit", {
  targets: [],
  summary: "Retire les attaquants du combat ; ils attaquent à nouveau dans un combat supplémentaire, mais pas toi.",
  castable: (_db, state, player) => state.step === "declareBlockers" && isOpponent(state, player, state.activePlayer),
  resolve: ({ state, controller }) => {
    const attackers = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i) => !!alive(state, i));
    if (state.combat) {
      state.combat.attacks = [];
      state.combat.blocks = [];
    }
    for (const iid of attackers) {
      const c = state.cards[iid];
      c.tapped = false;
      grantUntilEndOfTurn(state, iid, "Attacks each combat if able");
      c.cantAttack = [...(c.cantAttack ?? []), controller];
    }
    state.extraCombat = (state.extraCombat ?? 0) + 1;
  },
});

const DECOY = perPlayerTargets({ key: "alDecoyTargets", name: "Decoy Gambit", spec: { kind: "creature", label: "Cible : une créature" }, players: (state, me) => opponents(state, me), optional: true, label: "une créature" });
spell("Decoy Gambit", {
  targets: [],
  ...DECOY,
  summary: "Pour chaque adversaire, jusqu'à une créature ciblée qu'il contrôle retourne en main, à moins que son contrôleur te laisse piocher.",
  resolve: ({ db, state, controller, item }) => {
    for (const iid of legalTargets(db, state, controller, item, DECOY.anyTargets)) {
      const c = alive(state, iid);
      if (c) askYesNo(state, c.controller, `Decoy Gambit : laisser l'adversaire piocher une carte pour garder ${c.name} ? (Non : elle retourne dans ta main)`, "alDecoyAnswer", { iid: c.iid, caster: controller });
    }
  },
});
defineChoice("alDecoyAnswer", (_db, state, _p, answer, data) => {
  if (answer.yes) drawCards(state, data.caster as number, 1);
  else if (alive(state, data.iid as string)) moveCard(state, data.iid as string, "hand");
});

// ───────────────────────── Ojer Pakpatiq ─────────────────────────

defineCard("Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time", {
  complete: true,
  triggered: [
    {
      label: "Éphémère lancé de ta main : il acquiert le rebond",
      event: "cast",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && e.player === me.controller && c.castFrom === "hand" && isInstant(cardData(db, c));
      },
      resolve: ({ state, controller, event }) => {
        const c = event.iid ? state.cards[event.iid] : undefined;
        if (c?.zone !== "stack") return;
        c.exileInstead = true;
        c.rebound = controller;
      },
    },
    {
      label: "Meurt : revient engagé, transformé, avec trois marqueurs de temps",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        const c = source ? state.cards[source.iid] : undefined;
        if (c?.zone !== "graveyard" && c?.zone !== "command") return;
        moveCard(state, c.iid, "battlefield");
        c.transformed = true;
        c.tapped = true;
        c.counters.time = 3;
      },
    },
  ],
});

defineCard("Temple of Cyclical Time", {
  complete: true,
  replaceActivated: true,
  activated: [
    {
      label: "{T} : {U}, retirer un marqueur de temps",
      cost: { tap: true },
      isMana: true,
      resolve: ({ state, controller, source }) => {
        state.players[controller].manaPool.U++;
        if (source && (source.counters.time ?? 0) > 0) source.counters.time--;
      },
    },
    {
      label: "{2}{U}, {T} : transformer (sans marqueur de temps)",
      cost: { mana: "{2}{U}", tap: true },
      sorcery: true,
      restriction: (_db, _s, inst) => ((inst.counters.time ?? 0) > 0 ? "Il reste des marqueurs de temps." : null),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.transformed = false;
        log(state, `${source.name} se transforme.`);
      },
    },
  ],
} as Parameters<typeof defineCard>[1]);

defineKeywordAbility("alRebound", {
  label: "Rebond",
  event: "upkeep",
  condition: () => false,
  resolve: ({ state, controller, source }) => {
    if (source && state.cards[source.iid]?.zone === "exile") askYesNo(state, controller, `Rebond : lancer ${source.name} sans payer son coût de mana ?`, "alReboundCast", { iid: source.iid });
  },
});
defineChoice("alReboundCast", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (!c) return;
  delete c.rebound;
  if (answer.yes && c.zone === "exile") castWithoutPaying(db, state, player, c.iid);
});
