// Cartes du deck « Prosper, Tome-Bound » (bracket 3, Archidekt) : exil jouable, Trésors, sacrifices.
// Règles ajoutées au moteur : landPlayed avec la zone d'origine, coût en énergie, Uba Mask et Urabrask (ops.ts),
// mana réservé aux sorts lancés depuis l'exil (lands.ts), Trésors dépensés pour Kalain (stack.ts).
import { defineCard, defineChoice, type AltCost, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isLand, isPlaneswalker } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { castWithoutPaying, counterItem } from "../game.ts";
import { addCounters, dealDamage, destroy, drawCards, log, loseLife, mill, moveCard, playerName, random, shuffle, tokenDef } from "../ops.ts";
import { isActive, isOpponent, nextTurnNumberOf } from "../teams.ts";
import type { TargetSpec } from "../targets.ts";
import type { GameState, ManaColor } from "../types.ts";
import { alive, choose, createTreasures, foretell, make, modalSpell, self, spell, suspend, targetCard, targetSpellItem } from "./lib/index.ts";

const PHYREXIAN_GOBLIN = tokenDef("Phyrexian Goblin", "Token Creature — Phyrexian Goblin", 1, 1, ["R"]);
const ANY: TargetSpec = { kind: "any", label: "Cible : n'importe laquelle" };
const WARP: TargetSpec = { kind: "creature", label: "Cible : une créature" };

// ───────────────────────── Aides ─────────────────────────

const foes = (state: GameState, me: number) => state.players.filter((p) => !p.lost && isOpponent(state, me, p.id)).map((p) => p.id);

/** Exile les n cartes du dessus : elles sont jouables par `player` jusqu'au tour `until` (sans limite si absent). */
function impulse(state: GameState, player: number, n: number, until: number | undefined, source: string, free = false): string[] {
  const top = state.players[player].library.slice(0, n);
  for (const iid of top) {
    moveCard(state, iid, "exile");
    state.cards[iid].playable = { player, ...(until !== undefined ? { until } : {}), ...(free ? { free: true } : {}) };
  }
  if (top.length) log(state, `${source} : ${playerName(state, player)} exile ${top.map((i) => state.cards[i].name).join(", ")}.`);
  return top;
}
const untilNextTurn = (state: GameState, player: number) => nextTurnNumberOf(state, player);
/** « Jusqu'à votre prochaine étape de fin ». */
const untilNextEndStep = (state: GameState, player: number) => (isActive(state, player) && state.step !== "end" && state.step !== "cleanup" ? state.turn : nextTurnNumberOf(state, player));

function addMana(state: GameState, player: number, color: ManaColor, n: number) {
  state.players[player].manaPool[color] += n;
}

/** « Une ou plusieurs » : pas de second déclenchement de la même carte tant que le premier attend, pour ce joueur. */
const notQueued = (state: GameState, iid: string, player: number | undefined) =>
  !state.triggers.some((t) => t.source === iid && (t.data?.event as { player?: number } | undefined)?.player === player);

const damageEachFoe: (label: string) => TriggeredAbility["resolve"] = (label) => ({ db, state, controller, source }) => {
  for (const p of foes(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: p }, 1);
  log(state, `${label} : 1 blessure à chaque adversaire.`);
};

// ───────────────────────── Commandant et créatures ─────────────────────────

const pactBoon: TriggeredAbility["resolve"] = ({ state, controller }) => createTreasures(state, controller, 1);
defineCard("Prosper, Tome-Bound", {
  complete: true,
  triggered: [
    {
      label: "Arcane mystique : exiler la carte du dessus, jouable jusqu'à la fin de ton prochain tour",
      event: "endStep",
      condition: (_db, _state, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => void impulse(state, controller, 1, untilNextTurn(state, controller), "Prosper"),
    },
    { label: "Pacte : tu lances un sort depuis l'exil, crée un Trésor", event: "cast", condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && state.cards[e.iid]?.castFrom === "exile", resolve: pactBoon },
    { label: "Pacte : tu joues un terrain depuis l'exil, crée un Trésor", event: "landPlayed", condition: (_db, _state, me, e) => e.player === me.controller && e.from === "exile", resolve: pactBoon },
  ],
});

defineCard("Atsushi, the Blazing Sky", {
  complete: true,
  triggered: [
    {
      label: "Meurt : exiler deux cartes jouables, ou créer trois Trésors",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) =>
        ask(state, { kind: "chooseMode", player: controller, prompt: "Atsushi : choisis un effet.", modes: ["Exiler les deux cartes du dessus (jouables jusqu'à la fin de ton prochain tour)", "Créer trois Trésors"], key: "prAtsushi", data: {} }),
    },
  ],
});
defineChoice("prAtsushi", (_db, state, player, answer) => {
  if (answer.mode === 1) createTreasures(state, player, 3);
  else impulse(state, player, 2, untilNextTurn(state, player), "Atsushi");
});

defineCard("Charforger", {
  complete: true,
  triggered: [
    { label: "Arrive : un Gobelin phyrexian 1/1", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, PHYREXIAN_GOBLIN) },
    {
      label: "Une autre créature ou un artefact à toi va au cimetière : un marqueur huile",
      event: "dies",
      condition: (db, _state, me, e) => e.iid !== me.iid && !!e.snapshot && e.snapshot.controller === me.controller && (isCreature(cardData(db, e.snapshot)) || isArtifact(cardData(db, e.snapshot))),
      resolve: ({ state, source }) => void (source && alive(state, source.iid) && addCounters(state, source.iid, "oil", 1)),
    },
  ],
  activated: [
    {
      label: "Retirer trois marqueurs huile : exiler la carte du dessus, jouable ce tour-ci",
      cost: { removeCounters: { kind: "oil", n: 3 } },
      resolve: ({ state, controller }) => void impulse(state, controller, 1, state.turn, "Charforger"),
    },
  ],
});

defineCard("Crime Novelist", {
  complete: true,
  triggered: [
    {
      label: "Tu sacrifies un artefact : un marqueur +1/+1 et {R}",
      event: "sacrificed",
      condition: (db, _state, me, e) => e.player === me.controller && !!e.snapshot && isArtifact(cardData(db, e.snapshot)),
      resolve: ({ state, controller, source }) => {
        if (source && alive(state, source.iid)) addCounters(state, source.iid, "+1/+1", 1);
        addMana(state, controller, "R", 1);
      },
    },
  ],
});

defineCard("Grim Hireling", {
  complete: true,
  triggered: [
    {
      label: "Tes créatures blessent un joueur en combat : deux Trésors",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && notQueued(state, me.iid, e.player),
      resolve: ({ state, controller }) => createTreasures(state, controller, 2),
    },
  ],
  activated: [
    {
      label: "{B}, sacrifier X Trésors : la créature ciblée gagne -X/-X",
      cost: { mana: "{B}", sacrifice: { n: 1, any: true, label: "un ou plusieurs Trésors (X)", filter: (db, _s, i) => cardData(db, i).typeLine.includes("Treasure") } },
      targets: [WARP],
      sorcery: true,
      resolve: ({ state, targets, item }) => {
        const t = alive(state, targetCard(targets[0]));
        const x = ((item.data?.costChoices as string[] | undefined) ?? []).length;
        if (!t) return;
        t.boost[0] -= x;
        t.boost[1] -= x;
      },
    },
  ],
});

defineCard("Kalain, Reclusive Painter", {
  complete: true, // les marqueurs des créatures payées avec des Trésors : stack.ts
  triggered: [{ label: "Arrive : créer un Trésor", event: "etb", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
});

defineCard("Magda, Brazen Outlaw", {
  complete: true,
  statics: [{ label: "Les autres Nains ont +1/+0", appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Dwarf"), power: 1 }],
  triggered: [
    {
      label: "Un Nain à toi devient engagé : un Trésor",
      event: "tapped",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && hasCreatureType(db, state, state.cards[e.iid], "Dwarf"),
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "Sacrifier cinq Trésors : chercher un artefact ou un Dragon et le mettre sur le champ de bataille",
      cost: { sacrifice: { n: 5, label: "cinq Trésors", filter: (db, _s, i) => cardData(db, i).typeLine.includes("Treasure") } },
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => isArtifact(c) || /—.*\bDragon\b/.test(c.typeLine) || c.keywords.includes("Changeling"), { to: "battlefield", prompt: "Magda : un artefact ou un Dragon" }),
    },
  ],
});

defineCard("Mastermind Plum", {
  complete: true,
  triggered: [
    {
      label: "Attaque : exiler jusqu'à une carte d'un cimetière (un artefact : un Trésor)",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => {
        const yards = [...state.players].sort((a, b) => Number(a.id === controller) - Number(b.id === controller)).flatMap((p) => p.graveyard);
        choose(state, controller, "Mastermind Plum : exiler quelle carte d'un cimetière (jusqu'à une) ?", yards, 0, 1, "prPlum");
      },
    },
    {
      label: "Sort lancé avec du mana de Trésor : pioche une carte, perds 1 PV",
      event: "cast",
      condition: (_db, _state, me, e) => e.player === me.controller && !!e.treasure,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});
defineChoice("prPlum", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "graveyard") return;
  const artifact = isArtifact(cardData(db, state.cards[iid]));
  log(state, `Mastermind Plum exile ${state.cards[iid].name}.`);
  moveCard(state, iid, "exile");
  if (artifact) createTreasures(state, player, 1);
});

defineCard("Mayhem Devil", {
  complete: true,
  triggered: [
    {
      label: "Un joueur sacrifie un permanent : 1 blessure à n'importe quelle cible",
      event: "sacrificed",
      condition: () => true,
      targets: [ANY],
      resolve: ({ db, state, source, targets }) => void (targets[0] && dealDamage(state, db, source ?? null, targets[0], 1)),
    },
  ],
});

spell(
  "Murderous Rider // Swift End",
  {
    targets: [],
    summary: "Créature 2/3 lien de vie (à sa mort : au fond de la bibliothèque) ; Swift End détruit une créature ou un planeswalker, tu perds 2 PV.",
    alt: [
      {
        key: "adventure",
        adventure: true,
        label: "Aventure : Swift End {1}{B}{B}",
        cost: "{1}{B}{B}",
        instant: true,
        targets: [{ kind: "permanent", label: "Cible : une créature ou un planeswalker", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) || isPlaneswalker(cardData(db, state.cards[iid])) }],
        resolve: ({ db, state, controller, targets }) => {
          const iid = targetCard(targets[0]);
          if (iid) destroy(state, db, iid);
          loseLife(state, controller, 2);
        },
      },
    ],
    resolve: () => {},
  },
  {
    triggered: [
      {
        label: "Meurt : au fond de la bibliothèque",
        event: "dies",
        fromGraveyard: true,
        condition: self,
        resolve: ({ state, source }) => {
          if (source && state.cards[source.iid]?.zone === "graveyard") moveCard(state, source.iid, "library", "bottom");
        },
      },
    ],
  },
);

defineCard("Ob Nixilis, Captive Kingpin", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire perd exactement 1 PV : un marqueur +1/+1, exiler la carte du dessus (jouable jusqu'à ta prochaine étape de fin)",
      event: "lifeLost",
      condition: (_db, state, me, e) => e.amount === 1 && e.player !== undefined && isOpponent(state, me.controller, e.player) && !state.triggers.some((t) => t.source === me.iid),
      resolve: ({ state, controller, source }) => {
        if (source && alive(state, source.iid)) addCounters(state, source.iid, "+1/+1", 1);
        impulse(state, controller, 1, untilNextEndStep(state, controller), "Ob Nixilis");
      },
    },
  ],
});

defineCard("Urabrask, Heretic Praetor", {
  complete: true, // le remplacement de la pioche adverse : ops.ts (drawCards)
  triggered: [
    {
      label: "Ton entretien : exiler la carte du dessus, jouable ce tour-ci",
      event: "upkeep",
      condition: (_db, _state, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => void impulse(state, controller, 1, state.turn, "Urabrask"),
    },
    {
      label: "Entretien adverse : sa prochaine pioche ce tour-ci devient un exil jouable",
      event: "upkeep",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player),
      resolve: ({ state, event }) => void (event.player !== undefined && (state.players[event.player].urabraskDraw = state.turn)),
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Beseech the Mirror", {
  targets: [],
  summary: "Cherche une carte. Avec Marchandage et une valeur de mana de 4 ou moins : lance-la sans payer son coût ; sinon elle va dans ta main.",
  alt: [
    {
      key: "bargain",
      label: "Marchandage : sacrifier un artefact, un enchantement ou un jeton",
      cost: "{1}{B}{B}{B}",
      targets: [],
      additional: { label: "un artefact, un enchantement ou un jeton à sacrifier", zone: "battlefield", filter: (db, _s, i) => isArtifact(cardData(db, i)) || isEnchantment(cardData(db, i)) || !!i.isToken },
    } satisfies AltCost,
  ],
  resolve: ({ db, state, controller, item }) => {
    const bargained = !!item.iid && state.cards[item.iid]?.castMode === "bargain";
    searchLibrary(db, state, controller, () => true, { to: "hand", prompt: "Beseech the Mirror : quelle carte ?", then: { key: "prBeseech", data: { bargained } } });
  },
});
defineChoice("prBeseech", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || !data.bargained || state.cards[iid]?.zone !== "hand") return;
  const card = cardData(db, state.cards[iid]);
  if (isLand(card) || card.cmc > 4) return;
  ask(state, { kind: "yesNo", player, prompt: `Lancer ${card.name} sans payer son coût de mana ?`, key: "prBeseechCast", data: { iid } });
});
defineChoice("prBeseechCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "exile");
  if (!castWithoutPaying(db, state, player, iid)) moveCard(state, iid, "hand");
});

spell("Burnt Offering", {
  targets: [],
  summary: "Coût : sacrifier une créature. Ajoute X manas {B} et/ou {R} (X = sa valeur de mana).",
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, i) => isCreature(cardData(db, i)) },
  resolve: ({ state, controller, item }) => {
    const x = (item.data?.costMv as number[] | undefined)?.[0] ?? 0;
    if (x <= 0) return;
    ask(state, { kind: "chooseMode", player: controller, prompt: `Burnt Offering : répartis ${x} mana.`, modes: Array.from({ length: x + 1 }, (_, b) => `${b} noir, ${x - b} rouge`), key: "prOffering", data: { x } });
  },
});
defineChoice("prOffering", (_db, state, player, answer, data) => {
  const b = answer.mode ?? 0;
  addMana(state, player, "B", b);
  addMana(state, player, "R", (data.x as number) - b);
});

spell(
  "Delayed Blast Fireball",
  {
    targets: [],
    summary: "2 blessures à chaque adversaire et à leurs créatures (5 si lancée depuis l'exil). Présage {4}{R}{R}.",
    resolve: ({ db, state, controller, item }) => {
      const src = item.iid ? state.cards[item.iid] : null;
      const n = src?.castFrom === "exile" ? 5 : 2;
      for (const p of foes(state, controller)) {
        const creatures = battlefieldOf(state, p).filter((i) => isCreature(cardData(db, i)));
        dealDamage(state, db, src, { kind: "player", player: p }, n);
        for (const c of creatures) dealDamage(state, db, src, { kind: "card", iid: c.iid }, n);
      }
    },
  },
  { activated: [foretell] },
);

const embrace: SpellScript["resolve"] = ({ state, controller }) => void impulse(state, controller, 2, untilNextTurn(state, controller), "Embrace the Unknown");
spell("Embrace the Unknown", {
  targets: [],
  summary: "Exile les deux cartes du dessus, jouables jusqu'à la fin de ton prochain tour. Rappel.",
  alt: [
    {
      key: "retrace",
      label: "Rappel : depuis le cimetière, en défaussant un terrain",
      cost: "{2}{R}",
      targets: [],
      fromGraveyard: true,
      retrace: true,
      additional: { label: "une carte de terrain", zone: "hand", discard: true, filter: (db, _s, i) => isLand(cardData(db, i)) },
    } satisfies AltCost,
  ],
  resolve: embrace,
});

spell("Hex Magic", {
  targets: [],
  summary: "Exile ta main, pioche autant ; les cartes exilées sont jouables jusqu'à la fin de ton prochain tour.",
  resolve: ({ state, controller }) => {
    const hand = [...state.players[controller].hand];
    for (const iid of hand) {
      moveCard(state, iid, "exile");
      state.cards[iid].playable = { player: controller, until: untilNextTurn(state, controller) };
    }
    drawCards(state, controller, hand.length);
  },
});

const ignite = (free: boolean): SpellScript["resolve"] => ({ state, controller }) => void impulse(state, controller, 3, untilNextTurn(state, controller), "Ignite the Future", free);
spell("Ignite the Future", {
  targets: [],
  summary: "Exile trois cartes, jouables jusqu'à la fin de ton prochain tour (gratuites si lancé depuis le cimetière). Flashback {7}{R}.",
  alt: [{ key: "flashback", label: "Flashback {7}{R} (les cartes se jouent sans payer leur coût)", cost: "{7}{R}", targets: [], fromGraveyard: true, resolve: ignite(true) }],
  resolve: ignite(false),
});

spell("Inspired Tinkering", {
  targets: [],
  summary: "Exile trois cartes jouables jusqu'à la fin de ton prochain tour, crée trois Trésors.",
  resolve: ({ state, controller }) => {
    impulse(state, controller, 3, untilNextTurn(state, controller), "Inspired Tinkering");
    createTreasures(state, controller, 3);
  },
});

const lightUp: SpellScript["resolve"] = ({ state, controller }) => void impulse(state, controller, 2, untilNextTurn(state, controller), "Light Up the Stage");
spell("Light Up the Stage", {
  targets: [],
  summary: "Exile deux cartes jouables jusqu'à la fin de ton prochain tour. Spectacle {R}.",
  alt: [
    {
      key: "spectacle",
      label: "Spectacle {R} (un adversaire a perdu des PV ce tour-ci)",
      cost: "{R}",
      targets: [],
      available: (_db, state, player) => foes(state, player).some((p) => state.players[p].lifeLost?.turn === state.turn),
    },
  ],
  resolve: lightUp,
});

spell(
  "Pyroblast",
  modalSpell({
    cost: "{R}",
    pick: 1,
    instant: true,
    summary: "Contrecarre un sort s'il est bleu, ou détruit un permanent s'il est bleu.",
    modes: [
      {
        name: "Contrecarrer un sort s'il est bleu",
        targets: [{ kind: "spell", label: "Cible : un sort" }],
        run: ({ db, state }, t) => {
          const item = targetSpellItem(state, t[0]);
          if (item?.iid && cardData(db, state.cards[item.iid]).colors.includes("U")) counterItem(db, state, item);
        },
      },
      {
        name: "Détruire un permanent s'il est bleu",
        targets: [{ kind: "permanent", label: "Cible : un permanent" }],
        run: ({ db, state }, t) => {
          const c = alive(state, targetCard(t[0]));
          if (c && cardData(db, c).colors.includes("U")) destroy(state, db, c.iid);
        },
      },
    ],
  }),
);

spell(
  "Red Elemental Blast",
  modalSpell({
    cost: "{R}",
    pick: 1,
    instant: true,
    summary: "Contrecarre un sort bleu, ou détruit un permanent bleu.",
    modes: [
      {
        name: "Contrecarrer un sort bleu",
        targets: [{ kind: "spell", label: "Cible : un sort bleu", where: (state, db, iid) => cardData(db, state.cards[iid]).colors.includes("U") }],
        run: ({ db, state }, t) => {
          const item = targetSpellItem(state, t[0]);
          if (item) counterItem(db, state, item);
        },
      },
      {
        name: "Détruire un permanent bleu",
        targets: [{ kind: "permanent", label: "Cible : un permanent bleu", where: (state, db, iid) => cardData(db, state.cards[iid]).colors.includes("U") }],
        run: ({ db, state }, t) => {
          const iid = targetCard(t[0]);
          if (iid) destroy(state, db, iid);
        },
      },
    ],
  }),
);

spell("Rite of Flame", {
  targets: [],
  summary: "Ajoute {R}{R}, plus {R} par Rite of Flame dans chaque cimetière.",
  resolve: ({ state, controller }) => addMana(state, controller, "R", 2 + state.players.flatMap((p) => p.graveyard).filter((i) => state.cards[i].name === "Rite of Flame").length),
});

spell("Tibalt's Trickery", {
  targets: [{ kind: "spell", label: "Cible : un sort" }],
  summary: "Contrecarre un sort ; son contrôleur meule 1 à 3 cartes au hasard, puis exile jusqu'à une autre carte non-terrain qu'il peut lancer gratuitement.",
  resolve: ({ db, state, targets }) => {
    const item = targetSpellItem(state, targets[0]);
    if (!item) return;
    const who = item.controller;
    const name = item.iid ? state.cards[item.iid].name : item.name;
    counterItem(db, state, item);
    mill(state, who, 1 + Math.floor(random(state) * 3));
    const rest: string[] = [];
    let found: string | undefined;
    while (state.players[who].library.length) {
      const top = state.players[who].library[0];
      moveCard(state, top, "exile");
      const c = state.cards[top];
      if (!isLand(cardData(db, c)) && c.name !== name) {
        found = top;
        break;
      }
      rest.push(top);
    }
    log(state, `Tibalt's Trickery : ${playerName(state, who)} exile ${found ? `jusqu'à ${state.cards[found].name}` : "toute sa bibliothèque"}.`);
    if (found) ask(state, { kind: "yesNo", player: who, prompt: `Lancer ${state.cards[found].name} sans payer son coût de mana ?`, key: "prTrickery", data: { found, rest } });
    else bottomRandom(state, who, rest);
  },
});
function bottomRandom(state: GameState, player: number, cards: string[]) {
  const list = cards.filter((i) => state.cards[i]?.zone === "exile");
  shuffle(state, list);
  for (const iid of list) moveCard(state, iid, "library", "bottom");
}
defineChoice("prTrickery", (db, state, player, answer, data) => {
  const found = data.found as string;
  const cast = !!answer.yes && state.cards[found]?.zone === "exile" && castWithoutPaying(db, state, player, found);
  bottomRandom(state, player, [...(data.rest as string[]), ...(cast ? [] : [found])]);
});

// ───────────────────────── Terrains et artefacts ─────────────────────────

defineCard("Emergence Zone", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifier : tes sorts ont le flash ce tour-ci",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => void (state.players[controller].flashTurn = state.turn),
    },
  ],
});

defineCard("Interdimensional Web Watch", {
  complete: true, // le mana réservé aux sorts lancés depuis l'exil : lands.ts
  triggered: [
    { label: "Arrive : exiler deux cartes jouables jusqu'à la fin de ton prochain tour", event: "etb", condition: self, resolve: ({ state, controller }) => void impulse(state, controller, 2, untilNextTurn(state, controller), "Interdimensional Web Watch") },
  ],
});

defineCard("Mox Tantalite", { complete: true, activated: [suspend(3, "{0}")] });
defineCard("Sol Talisman", { complete: true, activated: [suspend(3, "{1}")] });

defineCard("Uba Mask", { complete: true }); // remplacement des pioches : ops.ts (drawCards)

defineCard("Unstable Amulet", {
  complete: true,
  triggered: [
    { label: "Arrive : {E}{E}", event: "etb", condition: self, resolve: ({ state, controller }) => void (state.players[controller].energy = (state.players[controller].energy ?? 0) + 2) },
    {
      label: "Sort lancé d'ailleurs que de ta main : 1 blessure à chaque adversaire",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid]?.castFrom && state.cards[e.iid].castFrom !== "hand",
      resolve: damageEachFoe("Unstable Amulet"),
    },
  ],
  activated: [
    {
      label: "{T}, {E}{E} : exiler la carte du dessus, jouable jusqu'à la prochaine exilée",
      cost: { tap: true, energy: 2 },
      resolve: ({ state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        for (const old of me?.linked ?? []) if (state.cards[old]?.zone === "exile") delete state.cards[old].playable;
        const got = impulse(state, controller, 1, undefined, "Unstable Amulet");
        if (me) me.linked = got;
      },
    },
  ],
});

defineCard("Shadow of the Goblin", {
  complete: true,
  triggered: [
    {
      label: "Ta première phase principale : défausser une carte, puis piocher",
      event: "mainPhase",
      condition: (_db, _state, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => choose(state, controller, "Shadow of the Goblin : défausse une carte, puis pioche.", state.players[controller].hand, 1, 1, "prShadow"),
    },
    {
      label: "Sort lancé d'ailleurs que de ta main : 1 blessure à chaque adversaire",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid]?.castFrom && state.cards[e.iid].castFrom !== "hand",
      resolve: damageEachFoe("Shadow of the Goblin"),
    },
    { label: "Terrain joué d'ailleurs que de ta main : 1 blessure à chaque adversaire", event: "landPlayed", condition: (_db, _state, me, e) => e.player === me.controller && !!e.from && e.from !== "hand", resolve: damageEachFoe("Shadow of the Goblin") },
  ],
});
defineChoice("prShadow", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "graveyard");
  log(state, `${playerName(state, player)} se défausse de ${state.cards[iid].name}.`);
  drawCards(state, player, 1);
});
