// Batailles (Sièges) : règles communes et scripts des 36 batailles (ajout du 2026-12-23).
// Le moteur gère le type lui-même (battles.ts, game/stateBased.ts, game/combat.ts, ops.ts) :
// - marqueurs défense à l'arrivée, blessures qui en retirent, cible « n'importe quelle cible » ;
// - protecteur choisi à l'arrivée (un adversaire), le seul à pouvoir la défendre ; il ne peut pas l'attaquer ;
// - vaincue (plus de défense) : la capacité « @siegeDefeated » ci-dessous l'exile, puis son contrôleur peut la lancer
//   transformée sans payer son coût (castMode « transformed » : la carte est sa face arrière de l'exil jusqu'au champ de bataille).
import { chosenModes } from "../events.ts";
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineEmblemStatic, defineKeywordAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isBattle, isCreature, isEnchantment, isLand, isPermanentCard, isPlaneswalker, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { askYesNo, castWithoutPaying, copySpell } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isValidTarget } from "../targets.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { choose, createTreasures, self } from "./lib/base.ts";
import { convoke, equip, putOnto } from "./lib/keywords.ts";
import { copyTokens } from "./lib/actions.ts";
import { scry } from "./lib/library.ts";
import { reanimate } from "./lib/zones.ts";
import { defineDistribution, distribute, fight, targetSpellItem } from "./lib/common.ts";
import "./urdragon.ts"; // choix « sacrificeChosen »
import { emitReflexive, liveIids, reflexiveTrigger, viaChoice } from "./lib/abilityTargets.ts";

/** Lance la carte exilée transformée, sans payer son coût ; si c'est impossible, elle reste en exil. */
function castBack(db: Parameters<typeof castWithoutPaying>[0], state: GameState, player: number, iid: string) {
  const c = state.cards[iid];
  if (c?.zone !== "exile") return;
  c.castMode = "transformed";
  if (!castWithoutPaying(db, state, player, iid, "transformed") && state.cards[iid]?.zone === "exile") delete state.cards[iid].castMode;
}

defineKeywordAbility("siegeDefeated", {
  label: "Siège vaincu : exilez-le, puis vous pouvez le lancer transformé sans payer son coût",
  event: "leaves",
  condition: () => false,
  resolve: ({ db, state, controller, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "battlefield" || !c.defeated) return;
    const name = c.name;
    moveCard(state, c.iid, "exile");
    if (state.cards[c.iid]?.zone !== "exile") return;
    log(state, `${name} est exilée.`);
    const back = c.name.split(" // ")[1] ?? c.name;
    if (state.ai?.includes(controller)) return castBack(db, state, controller, c.iid);
    askYesNo(state, controller, `${name} est vaincue : lancer ${back} (sa face arrière) sans payer son coût ?`, "siegeCast", { iid: c.iid });
  },
});

defineChoice("siegeCast", (db, state, player, answer, data) => {
  const iid = data.iid as string;
  if (!answer.yes) {
    log(state, `${playerName(state, player)} ne lance pas ${state.cards[iid]?.name ?? "la face arrière"} : la carte reste en exil.`);
    return;
  }
  castBack(db, state, player, iid);
});

/** Le joueur humain choisit le protecteur de son Siège (le choix par défaut est déjà appliqué). */
defineChoice("siegeProtector", (_db, state, _player, answer, data) => {
  const c = state.cards[data.iid as string];
  const pick = (data.options as number[])[answer.mode ?? 0];
  if (!c || c.zone !== "battlefield" || pick === undefined || state.players[pick]?.lost || c.protector === pick) return;
  c.protector = pick;
  log(state, `${playerName(state, pick)} protège ${c.name}.`);
});

// ───────────────────────── Aides ─────────────────────────

/** Capacité « When this Siege enters, … » (pas quand la face arrière arrive). */
function onSiegeEnters(label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility {
  return { label, event: "etb", condition: (_db, _s, me, e) => e.iid === me.iid && !me.transformed && me.castMode !== "transformed", targets, resolve };
}

/** Siège écrit à la main : seul son texte de face avant (la face arrière a son propre script, sous son nom). */
function siege(name: string, abilities: TriggeredAbility[]) {
  defineCard(name, { complete: true, triggered: abilities });
}

// ───────────────────────── Sièges ─────────────────────────

siege("Invasion of Dominaria // Serra Faithkeeper", [
  onSiegeEnters("Arrivée : tu gagnes 4 PV et tu pioches une carte", ({ state, controller }) => {
    gainLife(state, controller, 4);
    drawCards(state, controller, 1);
    log(state, `${playerName(state, controller)} gagne 4 PV et pioche une carte (Invasion of Dominaria).`);
  }),
]);

const KNIGHT = tokenDef("Knight", "Token Creature — Knight", 2, 2, ["W", "U"], ["Vigilance"], "Vigilance");
const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"], "Flying");
const KRAKEN = tokenDef("Kraken", "Token Creature — Kraken", 1, 1, ["U"], ["Trample"], "Trample");
const ELEMENTAL_UR = tokenDef("Elemental", "Token Creature — Elemental", 1, 1, ["U", "R"]);
const SPIRIT_WB = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W", "B"], ["Flying"], "Flying");

const mine = (db: CardDb, me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o));
const myEndStep = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;
const landsOf = (db: CardDb, state: GameState, p: number) => battlefieldOf(state, p).filter((i) => isLand(cardData(db, i))).length;
/** Rien à cibler : la capacité ne fait rien. */
const cardTarget = (t: Target | undefined) => (t?.kind === "card" ? t.iid : null);

/** « Vous pouvez vous défausser d'une carte. Si vous le faites, piochez N cartes. » */
function mayLoot(state: GameState, player: number, draw: number, label: string) {
  const hand = [...state.players[player].hand];
  if (!hand.length) return;
  choose(state, player, `${label} : défausser une carte pour piocher ${draw} carte${draw > 1 ? "s" : ""} ? (aucune = non)`, hand, 0, 1, "siegeLoot", { draw });
}
defineChoice("siegeLoot", (_db, state, player, answer, data) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of chosen) moveCard(state, i, "graveyard");
  if (chosen.length) drawCards(state, player, Number(data.draw ?? 1));
});

/** Regarder les N cartes du dessus, en prendre une qui convient (révélée, en main), le reste dessous dans un ordre aléatoire. */
function digOne(db: CardDb, state: GameState, player: number, n: number, fits: (c: ReturnType<typeof cardData>) => boolean, prompt: string) {
  const top = state.players[player].library.slice(0, n);
  if (!top.length) return;
  const ok = top.filter((i) => fits(cardData(db, state.cards[i])));
  if (!ok.length) return siegeBottom(state, player, top, []);
  choose(state, player, prompt, ok, 0, 1, "siegeDig", { top });
}
function siegeBottom(state: GameState, player: number, top: string[], taken: string[]) {
  const lib = state.players[player].library;
  const rest = top.filter((i) => !taken.includes(i) && lib.includes(i));
  for (const i of rest) lib.splice(lib.indexOf(i), 1);
  shuffle(state, rest);
  lib.push(...rest);
}
defineChoice("siegeDig", (_db, state, player, answer, data) => {
  const taken = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "library");
  for (const i of taken) {
    moveCard(state, i, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[i].name} et la prend en main.`);
  }
  siegeBottom(state, player, data.top as string[], taken);
});

// ─── Invasion of Belenon ───
siege("Invasion of Belenon // Belenon War Anthem", [onSiegeEnters("Arrivée : un jeton Chevalier 2/2 blanc et bleu avec la vigilance", ({ state, controller }) => void createToken(state, controller, KNIGHT, 1))]);
defineCard("Belenon War Anthem", { complete: true, statics: [{ label: "Les créatures que tu contrôles ont +1/+1", appliesTo: (db, _s, me, o) => mine(db, me, o), power: 1, toughness: 1 }] });

// ─── Invasion of Innistrad ───
defineCard("Deluge of the Dead", {
  complete: true,
  triggered: [{ label: "Arrive : deux jetons Zombie 2/2", event: "etb", condition: self, resolve: ({ state, controller }) => void createToken(state, controller, ZOMBIE, 2) }],
  activated: [
    {
      label: "{2}{B} : exiler une carte d'un cimetière (créature : un jeton Zombie 2/2)",
      cost: { mana: "{2}{B}" },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte dans un cimetière" }],
      resolve: ({ db, state, controller, targets }) => {
        const iid = cardTarget(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        const creature = isCreature(cardData(db, state.cards[iid]));
        moveCard(state, iid, "exile");
        if (creature) createToken(state, controller, ZOMBIE, 1);
      },
    },
  ],
});

// ─── Invasion of Kaladesh ───
siege("Invasion of Kaladesh // Aetherwing, Golden-Scale Flagship", [onSiegeEnters("Arrivée : un jeton Thopter 1/1 volant", ({ state, controller }) => void createToken(state, controller, THOPTER, 1))]);
defineCard("Aetherwing, Golden-Scale Flagship", {
  complete: true,
  activated: [
    {
      label: "Équipage 1 : devient une créature artefact (force = nombre d'artefacts que tu contrôles, endurance 4) jusqu'à la fin du tour",
      cost: { tapCreatures: { n: 1, label: "une créature de force 1 ou plus", filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= 1 } },
      resolve: ({ db, state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.animated = { power: 0, toughness: 4, type: "Vehicle", keywords: ["Flying"], artifact: true };
        log(state, `${source.name} est piloté jusqu'à la fin du tour.`);
        void db;
      },
    },
  ],
  statics: [
    {
      label: "Force égale au nombre d'artefacts que tu contrôles (piloté)",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid && !!me.animated,
      power: (db, s, me) => battlefieldOf(s, me.controller).filter((i) => isArtifact(cardData(db, i))).length,
    },
  ],
});

// ─── Invasion of Segovia ───
siege("Invasion of Segovia // Caetus, Sea Tyrant of Segovia", [onSiegeEnters("Arrivée : deux jetons Kraken 1/1 avec le piétinement", ({ state, controller }) => void createToken(state, controller, KRAKEN, 2))]);

// ─── Invasion of Azgol ───
siege("Invasion of Azgol // Ashen Reaper", [
  onSiegeEnters(
    "Arrivée : le joueur ciblé sacrifie une créature ou un planeswalker et perd 1 PV",
    ({ db, state, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player" || state.players[t.player]?.lost) return;
      const opts = battlefieldOf(state, t.player).filter((i) => isCreature(cardData(db, i)) || isPlaneswalker(cardData(db, i))).map((i) => i.iid);
      choose(state, t.player, "Invasion of Azgol : choisis une créature ou un planeswalker à sacrifier.", opts, 1, 1, "sacrificeChosen");
      loseLife(state, t.player, 1);
    },
    [{ kind: "player", label: "Cible : un joueur" }],
  ),
]);
defineCard("Ashen Reaper", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : un marqueur +1/+1 si un permanent est allé au cimetière depuis le champ de bataille ce tour-ci",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && permanentDiedThisTurn(state),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
});
/** Un permanent est-il allé au cimetière depuis le champ de bataille ce tour-ci (les jetons comptent par l'événement « dies » du tour) ? */
function permanentDiedThisTurn(state: GameState): boolean {
  return state.creatureDiedTurn === state.turn || Object.values(state.cards).some((c) => c.diedTurn === state.turn);
}

// ─── Invasion of Eldraine ───
siege("Invasion of Eldraine // Prickle Faeries", [
  onSiegeEnters(
    "Arrivée : l'adversaire ciblé se défausse de deux cartes",
    ({ state, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player") return;
      const n = Math.min(2, state.players[t.player].hand.length);
      if (n) ask(state, { kind: "discard", player: t.player, count: n });
    },
    [{ kind: "opponent", label: "Cible : un adversaire" }],
  ),
]);
defineCard("Prickle Faeries", {
  complete: true,
  triggered: [
    {
      label: "Entretien d'un adversaire : s'il a deux cartes en main ou moins, 2 blessures",
      event: "upkeep",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && state.players[e.player].hand.length <= 2,
      resolve: ({ db, state, source, event }) => {
        const p = event.player!;
        if (state.players[p].hand.length <= 2) dealDamage(state, db, source ?? null, { kind: "player", player: p }, 2);
      },
    },
  ],
});

// ─── Invasion of Ergamon ───
siege("Invasion of Ergamon // Truga Cliffcharger", [
  onSiegeEnters("Arrivée : un Trésor, puis tu peux te défausser d'une carte pour en piocher une", ({ state, controller }) => {
    createTreasures(state, controller, 1);
    mayLoot(state, controller, 1, "Invasion of Ergamon");
  }),
]);
defineCard("Truga Cliffcharger", {
  complete: true,
  triggered: [
    {
      label: "Arrive : tu peux te défausser d'une carte pour chercher une carte de terrain ou de bataille",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const hand = [...state.players[controller].hand];
        if (hand.length) choose(state, controller, "Truga Cliffcharger : défausser une carte pour chercher un terrain ou une bataille ? (aucune = non)", hand, 0, 1, "siegeTruga");
      },
    },
  ],
});
defineChoice("siegeTruga", (db, state, player, answer) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  if (!chosen.length) return;
  for (const i of chosen) moveCard(state, i, "graveyard");
  searchLibrary(db, state, player, (c) => isLand(c) || isBattle(c), { to: "hand", reveal: true, max: 1, prompt: "Truga Cliffcharger : une carte de terrain ou de bataille" });
});

// ─── Invasion of Ixalan ───
siege("Invasion of Ixalan // Belligerent Regisaur", [
  onSiegeEnters("Arrivée : regarder les cinq cartes du dessus, en prendre une de permanent", ({ db, state, controller }) =>
    digOne(db, state, controller, 5, (c) => isPermanentCard(c), "Invasion of Ixalan : révéler une carte de permanent pour la prendre en main ? (le reste va dessous)"),
  ),
]);
defineCard("Belligerent Regisaur", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort : il gagne l'indestructible jusqu'à la fin du tour",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") grantUntilEndOfTurn(state, source.iid, "Indestructible");
      },
    },
  ],
});

// ─── Invasion of Karsus ───
siege("Invasion of Karsus // Refraction Elemental", [
  onSiegeEnters("Arrivée : 3 blessures à chaque créature et chaque planeswalker", ({ db, state, source }) => {
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && (isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c)))) dealDamage(state, db, source ?? null, { kind: "card", iid }, 3);
    }
  }),
]);
defineCard("Refraction Elemental", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort : 2 blessures à chaque adversaire",
      event: "cast",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 2);
      },
    },
  ],
});

// ─── Invasion of Lorwyn ───
siege("Invasion of Lorwyn // Winnowing Forces", [
  onSiegeEnters(
    "Arrivée : détruire une créature non-Elfe d'un adversaire de force X ou moins (X = tes terrains)",
    ({ db, state, targets }) => {
      const iid = cardTarget(targets[0]);
      if (iid && state.cards[iid]?.zone === "battlefield") destroy(state, db, iid);
    },
    [
      {
        kind: "creatureOpponent",
        label: "Cible : une créature non-Elfe d'un adversaire de force au plus égale à tes terrains",
        where: (state, db, iid, src) => {
          const c = state.cards[iid];
          const me = src ? state.cards[src]?.controller : undefined;
          return !!c && me !== undefined && !hasCreatureType(db, state, c, "Elf") && power(db, state, c) <= landsOf(db, state, me);
        },
      },
    ],
  ),
]);
defineCard("Winnowing Forces", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de terrains que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, s, me) => landsOf(db, s, me.controller),
      toughness: (db, s, me) => landsOf(db, s, me.controller),
    },
  ],
});

// ─── Invasion of Mercadia ───
siege("Invasion of Mercadia // Kyren Flamewright", [onSiegeEnters("Arrivée : tu peux te défausser d'une carte pour en piocher deux", ({ state, controller }) => mayLoot(state, controller, 2, "Invasion of Mercadia"))]);
defineCard("Kyren Flamewright", {
  complete: true,
  activated: [
    {
      label: "{2}{R}, {T}, défausser une carte : deux Élémentaux 1/1, tes créatures ont +1/+0 et la célérité jusqu'à la fin du tour",
      cost: { mana: "{2}{R}", tap: true, discard: 1 },
      resolve: ({ db, state, controller }) => {
        createToken(state, controller, ELEMENTAL_UR, 2);
        for (const i of battlefieldOf(state, controller)) {
          if (!isCreature(cardData(db, i))) continue;
          pump(state, i.iid, 1, 0);
          grantUntilEndOfTurn(state, i.iid, "Haste");
        }
      },
    },
  ],
});

// ─── Invasion of Moag ───
siege("Invasion of Moag // Bloomwielder Dryads", [
  onSiegeEnters("Arrivée : un marqueur +1/+1 sur chaque créature que tu contrôles", ({ db, state, controller }) => {
    for (const i of battlefieldOf(state, controller)) if (isCreature(cardData(db, i))) addCounters(state, i.iid, "+1/+1", 1);
  }),
]);
defineCard("Bloomwielder Dryads", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : un marqueur +1/+1 sur une créature que tu contrôles",
      event: "endStep",
      condition: myEndStep,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const iid = cardTarget(targets[0]);
        if (iid && state.cards[iid]?.zone === "battlefield") addCounters(state, iid, "+1/+1", 1);
      },
    },
  ],
});

// ─── Invasion of New Phyrexia ───
siege("Invasion of New Phyrexia // Teferi Akosa of Zhalfir", [
  onSiegeEnters("Arrivée : X jetons Chevalier 2/2 blanc et bleu avec la vigilance", ({ state, controller, source }) => {
    const x = source?.castX ?? 0;
    if (x > 0) createToken(state, controller, KNIGHT, x);
  }),
]);

// ─── Invasion of Pyrulea ───
siege("Invasion of Pyrulea // Gargantuan Slabhorn", [onSiegeEnters("Arrivée : regard 3, puis révéler la carte du dessus : terrain ou carte double face → piocher", ({ db, state, controller }) => {
  pyruleaDb = db;
  scry(state, controller, 3, { after: "siegePyrulea" });
})]);
/** La suite d'un regard ne reçoit pas les données des cartes : on garde celles du déclenchement. */
let pyruleaDb: CardDb | null = null;
defineChoice("siegePyrulea", (_db, state, player) => {
  const db = pyruleaDb;
  if (!db) return;
  const top = state.players[player].library[0];
  if (!top) return;
  const c = cardData(db, state.cards[top]);
  log(state, `${playerName(state, player)} révèle ${c.name}.`);
  if (isLand(c) || (c.faces?.length ?? 0) > 1) drawCards(state, player, 1);
});
defineCard("Gargantuan Slabhorn", {
  complete: true,
  statics: [
    {
      label: "Tes autres permanents transformés ont le piétinement et la protection {2}",
      appliesTo: (_db, _s, me, o) => o.iid !== me.iid && o.zone === "battlefield" && o.controller === me.controller && !!o.transformed,
      keywords: ["Trample"],
      ward: 2,
    },
  ],
});

// ─── Invasion of Ravnica ───
const exactlyTwoColors = (c: ReturnType<typeof cardData>) => new Set(c.colors).size === 2;
siege("Invasion of Ravnica // Guildpact Paragon", [
  onSiegeEnters(
    "Arrivée : exiler un permanent non-terrain d'un adversaire qui n'est pas exactement bicolore",
    ({ state, targets }) => {
      const iid = cardTarget(targets[0]);
      if (iid && state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "exile");
    },
    [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain d'un adversaire, pas exactement bicolore", where: (state, db, iid) => !exactlyTwoColors(cardData(db, state.cards[iid])) }],
  ),
]);
defineCard("Guildpact Paragon", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort exactement bicolore : regarder six cartes, en prendre une exactement bicolore",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && exactlyTwoColors(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller }) => digOne(db, state, controller, 6, exactlyTwoColors, "Guildpact Paragon : révéler une carte exactement bicolore pour la prendre en main ?"),
    },
  ],
});

// ─── Invasion of Theros ───
siege("Invasion of Theros // Ephara, Ever-Sheltering", [
  onSiegeEnters("Arrivée : chercher une carte d'Aura, de Dieu ou de Demi-dieu (révélée, en main)", ({ db, state, controller }) =>
    searchLibrary(db, state, controller, (c) => /\b(Aura|God|Demigod)\b/.test(c.typeLine.split(" // ")[0]), { to: "hand", reveal: true, max: 1, prompt: "Invasion of Theros : une carte d'Aura, de Dieu ou de Demi-dieu" }),
  ),
]);
const otherEnchantments = (db: CardDb, s: GameState, me: CardInstance) => battlefieldOf(s, me.controller).filter((i) => i.iid !== me.iid && isEnchantment(cardData(db, i))).length;
defineCard("Ephara, Ever-Sheltering", {
  complete: true,
  statics: [{ label: "Lien de vie et indestructible avec au moins trois autres enchantements", appliesTo: (db, s, me, o) => o.iid === me.iid && otherEnchantments(db, s, me) >= 3, keywords: ["Lifelink", "Indestructible"] }],
  triggered: [
    {
      label: "Un autre enchantement arrive sous ton contrôle : piocher une carte",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && state.cards[e.iid]?.controller === me.controller && isEnchantment(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ─── Invasion of Tolvada ───
siege("Invasion of Tolvada // The Broken Sky", [
  onSiegeEnters(
    "Arrivée : renvoyer une carte de permanent non-bataille de ton cimetière sur le champ de bataille",
    ({ db, state, controller, targets }) => void reanimate(db, state, cardTarget(targets[0]), controller),
    [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent non-bataille de ton cimetière", where: (state, db, iid) => isPermanentCard(cardData(db, state.cards[iid])) && !isBattle(cardData(db, state.cards[iid])) }],
  ),
]);
defineCard("The Broken Sky", {
  complete: true,
  statics: [{ label: "Tes jetons de créature ont +1/+0 et le lien de vie", appliesTo: (db, _s, me, o) => mine(db, me, o) && !!o.isToken, power: 1, keywords: ["Lifelink"] }],
  triggered: [{ label: "Étape de fin : un jeton Esprit 1/1 blanc et noir volant", event: "endStep", condition: myEndStep, resolve: ({ state, controller }) => void createToken(state, controller, SPIRIT_WB, 1) }],
});

// ─── Invasion of Ulgrotha ───
siege("Invasion of Ulgrotha // Grandmother Ravi Sengir", [
  onSiegeEnters(
    "Arrivée : 3 blessures à n'importe quelle autre cible, tu gagnes 3 PV",
    ({ db, state, controller, source, targets }) => {
      if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 3);
      gainLife(state, controller, 3);
    },
    [{ kind: "any", label: "Cible : n'importe quelle autre cible", where: (_s, _db, iid, src) => iid !== src }],
  ),
]);
defineCard("Grandmother Ravi Sengir", {
  complete: true,
  triggered: [
    {
      label: "Une créature d'un adversaire meurt : un marqueur +1/+1 et 1 PV",
      event: "dies",
      condition: (db, state, me, e) => !!e.snapshot && isOpponent(state, me.controller, e.snapshot.controller) && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
        gainLife(state, controller, 1);
      },
    },
  ],
});

// ─── Invasion of Vryn ───
siege("Invasion of Vryn // Overloaded Mage-Ring", [
  onSiegeEnters("Arrivée : piocher trois cartes, puis se défausser d'une carte", ({ state, controller }) => {
    drawCards(state, controller, 3);
    if (state.players[controller].hand.length) ask(state, { kind: "discard", player: controller, count: 1 });
  }),
]);
defineCard("Overloaded Mage-Ring", {
  complete: true,
  activated: [
    {
      label: "{1}, {T}, sacrifier : copier un sort que tu contrôles",
      cost: { mana: "{1}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "spell", label: "Cible : un sort que tu contrôles", where: (state, _db, iid, src) => state.stack.some((x) => x.iid === iid && !x.ability && x.controller === (src ? state.cards[src]?.controller : -1)) }],
      resolve: ({ state, controller, targets }) => {
        const item = targetSpellItem(state, targets[0]);
        if (item) copySpell(state, item, controller);
      },
    },
  ],
});

// ─── Invasion of Xerex ───
siege("Invasion of Xerex // Vertex Paladin", [
  {
    ...onSiegeEnters("Arrivée : renvoyer jusqu'à une créature dans la main de son propriétaire", viaChoice("siegeBounce")),
    anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Invasion of Xerex : renvoyer quelle créature dans la main de son propriétaire ? (aucune = non)", max: 1 },
  },
]);
defineChoice("siegeBounce", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "hand");
});
const creaturesCount = (db: CardDb, s: GameState, p: number) => battlefieldOf(s, p).filter((i) => isCreature(cardData(db, i))).length;
defineCard("Vertex Paladin", {
  complete: true,
  statics: [
    {
      label: "Force et endurance égales au nombre de créatures que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, s, me) => creaturesCount(db, s, me.controller),
      toughness: (db, s, me) => creaturesCount(db, s, me.controller),
    },
  ],
});

// ─── Invasion of Zendikar ───
siege("Invasion of Zendikar // Awakened Skyclave", [
  onSiegeEnters("Arrivée : chercher jusqu'à deux cartes de terrain de base, sur le champ de bataille engagées", ({ db, state, controller }) =>
    searchLibrary(db, state, controller, (c) => isLand(c) && c.typeLine.includes("Basic"), { to: "battlefield", tapped: true, max: 2, prompt: "Invasion of Zendikar : jusqu'à deux terrains de base (engagés)" }),
  ),
]);

// ─── Invasion of Zendikar (face arrière) ───
// « C'est aussi un terrain » : son mana « {T} : un mana de n'importe quelle couleur » est lu par le moteur (mana.ts), comme pour un terrain.
defineCard("Awakened Skyclave", { complete: true });

// ─── Invasion of Segovia (face arrière) ───
defineCard("Caetus, Sea Tyrant of Segovia", {
  complete: true,
  statics: [
    {
      label: "Tes sorts non-créatures ont la convocation",
      appliesTo: (db, _s, me, o) => o.zone === "hand" && o.owner === me.controller && !isCreature(cardData(db, o)) && !isLand(cardData(db, o)),
      activated: [convoke],
    },
  ],
  triggered: [
    {
      label: "Étape de fin : dégager jusqu'à quatre créatures",
      event: "endStep",
      condition: myEndStep,
      resolve: ({ db, state, controller }) => {
        const opts = state.battlefield.filter((i) => state.cards[i].tapped && isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Caetus : dégager jusqu'à quatre créatures", opts, 0, 4, "siegeUntap");
      },
    },
  ],
});
defineChoice("siegeUntap", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    const c = state.cards[i];
    if (c?.zone === "battlefield" && c.tapped) {
      c.tapped = false;
      state.events.push({ kind: "untapped", iid: i, player: c.controller });
    }
  }
});

// ─── Invasion of New Phyrexia (face arrière) ───
defineEmblemStatic("siegeTeferi", {
  appliesTo: (db, state, player, o) => o.zone === "battlefield" && o.controller === player && isCreature(cardData(db, o)) && hasCreatureType(db, state, o, "Knight"),
  power: 1,
  ward: 1,
});
defineCard("Teferi Akosa of Zhalfir", {
  complete: true,
  activated: [
    {
      label: "+1 : piocher deux cartes, puis se défausser de deux cartes (ou d'une seule carte de créature)",
      cost: { loyalty: 1 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 2);
        const hand = state.players[controller].hand;
        if (!hand.length) return;
        const creatures = hand.filter((i) => isCreature(cardData(db, state.cards[i])));
        if (!creatures.length) return ask(state, { kind: "discard", player: controller, count: Math.min(2, hand.length) });
        ask(state, { kind: "chooseMode", player: controller, prompt: "Teferi : que défausser ?", modes: ["Une carte de créature", "Deux cartes"], key: "siegeTeferiDiscard", data: {} });
      },
    },
    {
      label: "−2 : emblème « Les Chevaliers que tu contrôles ont +1/+0 et la protection {1} »",
      cost: { loyalty: -2 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("siegeTeferi");
        log(state, `${playerName(state, controller)} obtient l'emblème de Teferi : ses Chevaliers ont +1/+0 et la protection {1}.`);
      },
    },
    {
      label: "−3 : engager des créatures ; mélanger dans sa bibliothèque un permanent non-terrain adverse de valeur de mana au plus égale à leur nombre",
      cost: { loyalty: -3 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const opts = battlefieldOf(state, controller).filter((i) => !i.tapped && isCreature(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Teferi : quelles créatures engager ? (X = leur nombre)", opts, 0, opts.length, "siegeTeferiTap");
      },
    },
  ],
});
defineChoice("siegeTeferiDiscard", (db, state, player, answer) => {
  const hand = state.players[player].hand;
  if ((answer.mode ?? 0) === 1) return ask(state, { kind: "discard", player, count: Math.min(2, hand.length) });
  const creatures = hand.filter((i) => isCreature(cardData(db, state.cards[i])));
  choose(state, player, "Teferi : défausser quelle carte de créature ?", creatures, 1, 1, "siegeDiscardChosen");
});
defineChoice("siegeDiscardChosen", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "hand") moveCard(state, i, "graveyard");
  if (answer.iids?.length) log(state, `${playerName(state, player)} se défausse de ${answer.iids.map((i) => state.cards[i].name).join(", ")}.`);
});
defineChoice("siegeTeferiTap", (db, state, player, answer) => {
  const tapped = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield" && !state.cards[i].tapped);
  for (const i of tapped) {
    state.cards[i].tapped = true;
    state.events.push({ kind: "tapped", iid: i, player });
  }
  if (!tapped.length) return;
  const x = tapped.length;
  const opts = state.battlefield.filter((i) => {
    const c = state.cards[i];
    return isOpponent(state, player, c.controller) && !isLand(cardData(db, c)) && cardData(db, c).cmc <= x && isValidTarget(state, db, { kind: "nonlandPermanentOpponent", label: "" }, { kind: "card", iid: i }, player);
  });
  choose(state, player, `Teferi : mélanger quel permanent non-terrain adverse (valeur de mana ${x} ou moins) dans la bibliothèque de son propriétaire ?`, opts, 1, 1, "siegeShuffleIn");
});
defineChoice("siegeShuffleIn", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    const c = state.cards[i];
    if (c?.zone !== "battlefield") continue;
    const owner = c.owner;
    moveCard(state, i, "library");
    shuffle(state, state.players[owner].library);
    log(state, `${c.name} est mélangé dans la bibliothèque de ${playerName(state, owner)}.`);
  }
});

// ─── Invasion of Alara ───
siege("Invasion of Alara // Awaken the Maelstrom", [
  onSiegeEnters("Arrivée : exiler jusqu'à deux cartes non-terrain de valeur de mana 4 ou moins ; en lancer une gratuitement, l'autre en main", ({ db, state, controller }) => {
    const lib = state.players[controller].library;
    const exiled: string[] = [];
    const hits: string[] = [];
    while (lib.length && hits.length < 2) {
      const i = lib[0];
      moveCard(state, i, "exile");
      exiled.push(i);
      const c = cardData(db, state.cards[i]);
      if (!isLand(c) && c.cmc <= 4) hits.push(i);
    }
    log(state, `Invasion of Alara exile ${exiled.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
    if (!hits.length) return alaraBottom(state, controller, exiled, []);
    const name = (i: string) => state.cards[i].name;
    const modes = hits.length === 2 ? [`Lancer ${name(hits[0])}, ${name(hits[1])} en main`, `Lancer ${name(hits[1])}, ${name(hits[0])} en main`, `Ne rien lancer, ${name(hits[0])} en main`, `Ne rien lancer, ${name(hits[1])} en main`] : [`Lancer ${name(hits[0])}`, `Ne rien lancer, ${name(hits[0])} en main`];
    ask(state, { kind: "chooseMode", player: controller, prompt: "Invasion of Alara : que faire des cartes exilées ?", modes, key: "siegeAlara", data: { hits, exiled } });
  }),
]);
function alaraBottom(state: GameState, player: number, exiled: string[], keep: string[]) {
  const rest = exiled.filter((i) => !keep.includes(i) && state.cards[i]?.zone === "exile");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom" as never);
}
defineChoice("siegeAlara", (db, state, player, answer, data) => {
  const hits = data.hits as string[];
  const exiled = data.exiled as string[];
  const m = answer.mode ?? 0;
  let cast: string | undefined;
  let hand: string | undefined;
  if (hits.length === 2) [cast, hand] = m === 0 ? [hits[0], hits[1]] : m === 1 ? [hits[1], hits[0]] : [undefined, m === 2 ? hits[0] : hits[1]];
  else [cast, hand] = m === 0 ? [hits[0], undefined] : [undefined, hits[0]];
  if (hand && state.cards[hand]?.zone === "exile") moveCard(state, hand, "hand");
  alaraBottom(state, player, exiled, [cast, hand].filter((x): x is string => !!x));
  if (cast && state.cards[cast]?.zone === "exile" && !castWithoutPaying(db, state, player, cast)) moveCard(state, cast, "hand");
});
defineCard("Awaken the Maelstrom", {
  complete: true,
  spell: {
    targets: [
      { kind: "player", label: "Cible : un joueur (il pioche deux cartes)" },
      { kind: "permanentOpponent", label: "Cible : un permanent d'un adversaire (détruit)" },
    ],
    summary: "Un joueur pioche deux cartes ; un artefact de ta main en jeu ; un jeton copie d'un de tes permanents ; trois marqueurs +1/+1 répartis ; détruire un permanent adverse.",
    resolve: ({ db, state, controller, targets }) => {
      if (targets[0]?.kind === "player") drawCards(state, targets[0].player, 2);
      const artifacts = state.players[controller].hand.filter((i) => isArtifact(cardData(db, state.cards[i])));
      choose(state, controller, "Awaken the Maelstrom : mettre un artefact de ta main sur le champ de bataille ? (aucun = non)", artifacts, 0, 1, "siegeMaelstromArtifact");
      const mineP = battlefieldOf(state, controller).map((i) => i.iid);
      choose(state, controller, "Awaken the Maelstrom : créer un jeton copie de quel permanent que tu contrôles ?", mineP, 1, 1, "siegeMaelstromCopy");
      const creatures = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
      choose(state, controller, "Awaken the Maelstrom : répartir trois marqueurs +1/+1 entre une, deux ou trois de tes créatures", creatures, 1, 3, "siegeMaelstromCounters");
      const t = cardTarget(targets[1]);
      if (t && state.cards[t]?.zone === "battlefield") destroy(state, db, t);
    },
  },
});
defineChoice("siegeMaelstromArtifact", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "hand") putOnto(db, state, i, player);
});
defineChoice("siegeMaelstromCopy", (db, state, player, answer) => {
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (model?.zone === "battlefield") copyTokens(db, state, player, model, 1);
});
defineDistribution("siegeMaelstrom", (_db, state, _p, iids, amounts) => iids.forEach((i, k) => state.cards[i]?.zone === "battlefield" && addCounters(state, i, "+1/+1", amounts[k])));
defineChoice("siegeMaelstromCounters", (db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield");
  if (iids.length) distribute(db, state, player, 3, iids, "Awaken the Maelstrom", "siegeMaelstrom");
});

// ─── Invasion of Amonkhet ───
siege("Invasion of Amonkhet // Lazotep Convert", [
  onSiegeEnters("Arrivée : chaque joueur meule trois cartes, chaque adversaire se défausse d'une carte, tu pioches une carte", ({ state, controller }) => {
    for (const p of state.players) if (!p.lost) mill(state, p.id, 3);
    for (const o of opponents(state, controller)) if (state.players[o].hand.length) ask(state, { kind: "discard", player: o, count: 1 });
    drawCards(state, controller, 1);
  }),
]);
defineCard("Lazotep Convert", {
  complete: true,
  spell: {
    targets: [],
    summary: "Peut arriver en tant que copie d'une carte de créature d'un cimetière, en Zombie noir 4/4.",
    resolve: ({ db, state, controller, item }) => {
      const me = item.iid ? state.cards[item.iid] : undefined;
      if (me?.zone !== "battlefield") return;
      const opts = state.players.flatMap((p) => p.graveyard).filter((i) => isCreature(cardData(db, state.cards[i])));
      if (!opts.length) return;
      me.copyPending = true;
      choose(state, controller, "Lazotep Convert : arriver en tant que copie de quelle carte de créature d'un cimetière ? (aucune = non)", opts, 0, 1, "siegeLazotep", { iid: me.iid });
    },
  },
});
defineChoice("siegeLazotep", (db, state, player, answer, data) => {
  const me = state.cards[data.iid as string];
  if (!me) return;
  delete me.copyPending;
  const model = answer.iids?.[0] ? state.cards[answer.iids[0]] : undefined;
  if (!model || me.zone !== "battlefield") return;
  const card = structuredClone(cardData(db, model));
  const [head, sub] = card.typeLine.split(" — ");
  card.typeLine = `${head} — ${[...new Set([...(sub ?? "").split(" ").filter(Boolean), "Zombie"])].join(" ")}`;
  card.power = "4";
  card.toughness = "4";
  card.colors = [...new Set([...card.colors, "B" as const])];
  card.faces = undefined;
  me.copied = card;
  log(state, `${playerName(state, player)} : Lazotep Convert arrive en tant que copie de ${card.name} (Zombie noir 4/4).`);
  state.events.push({ kind: "etb", iid: me.iid, player: me.controller, from: "stack" });
});

// ─── Invasion of Arcavios ───
// « … et/ou en dehors de la partie » : il n'y a pas de réserve hors partie dans le logiciel ; on cherche dans la bibliothèque et le cimetière.
siege("Invasion of Arcavios // Invocation of the Founders", [
  onSiegeEnters("Arrivée : chercher une carte d'éphémère ou de rituel (bibliothèque ou cimetière), en main", ({ db, state, controller }) => {
    const p = state.players[controller];
    const opts = [...p.library, ...p.graveyard].filter((i) => /Instant|Sorcery/.test(cardData(db, state.cards[i]).typeLine.split(" // ")[0]));
    state.events.push({ kind: "search", player: controller });
    choose(state, controller, "Invasion of Arcavios : une carte d'éphémère ou de rituel (bibliothèque ou cimetière)", opts, 0, 1, "siegeArcavios");
  }),
]);
defineChoice("siegeArcavios", (_db, state, player, answer) => {
  const lib = state.players[player].library;
  const fromLib = (answer.iids ?? []).some((i) => lib.includes(i));
  for (const i of answer.iids ?? []) {
    moveCard(state, i, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[i].name} et la prend en main.`);
  }
  if (fromLib || !(answer.iids ?? []).length) shuffle(state, lib);
});
defineCard("Invocation of the Founders", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un éphémère ou un rituel depuis ta main : tu peux le copier",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && state.cards[e.iid]?.castFrom === "hand" && /Instant|Sorcery/.test(cardData(db, state.cards[e.iid]).typeLine),
      resolve: ({ state, controller, event }) => {
        const item = state.stack.find((x) => x.iid === event.iid && !x.ability);
        if (!item) return;
        if (state.ai?.includes(controller)) return void copySpell(state, item, controller);
        askYesNo(state, controller, `Invocation of the Founders : copier ${item.name} ?`, "siegeCopySpell", { item: item.id });
      },
    },
  ],
});
defineChoice("siegeCopySpell", (_db, state, player, answer, data) => {
  const item = state.stack.find((x) => x.id === data.item);
  if (answer.yes && item) copySpell(state, item, player);
});

// ─── Invasion of Fiora ───
siege("Invasion of Fiora // Marchesa, Resolute Monarch", [
  {
    ...onSiegeEnters("Arrivée : détruire toutes les créatures légendaires et/ou toutes les créatures non-légendaires", ({ db, state, item }) => {
      const modes = chosenModes(item);
      for (const i of [...state.battlefield]) {
        const c = state.cards[i];
        if (!c || !isCreature(cardData(db, c))) continue;
        const legendary = cardData(db, c).typeLine.includes("Legendary");
        if (modes.includes(legendary ? 0 : 1)) destroy(state, db, i);
      }
    }),
    modes: [{ name: "Détruire toutes les créatures légendaires" }, { name: "Détruire toutes les créatures non-légendaires" }],
    modeCount: { min: 1, max: 2 },
  },
]);
defineCard("Marchesa, Resolute Monarch", {
  complete: true,
  triggered: [
    {
      label: "Attaque : retirer tous les marqueurs de jusqu'à un permanent",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => {
        const opts = state.battlefield.filter((i) => Object.values(state.cards[i].counters).some((n) => n > 0));
        choose(state, controller, "Marchesa : retirer tous les marqueurs de quel permanent ? (aucun = non)", opts, 0, 1, "siegeClearCounters");
      },
    },
    {
      label: "Blessée en combat : retenu jusqu'à ton prochain tour",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ source }) => {
        if (source) source.activations.marchesaHit = 1;
      },
    },
    {
      label: "Entretien : si tu n'as pas reçu de blessures de combat depuis ton dernier tour, tu pioches une carte et perds 1 PV",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const hit = !!source?.activations.marchesaHit;
        if (source) delete source.activations.marchesaHit;
        if (hit) return;
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});
defineChoice("siegeClearCounters", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    const c = state.cards[i];
    if (c?.zone !== "battlefield") continue;
    c.counters = c.counters.defense !== undefined ? { defense: 0 } : {};
    log(state, `${c.name} perd tous ses marqueurs.`);
  }
});

// ─── Invasion of Gobakhan ───
siege("Invasion of Gobakhan // Lightshield Array", [
  onSiegeEnters(
    "Arrivée : regarder la main de l'adversaire ciblé, exiler une carte non-terrain (il pourra la jouer pour {2} de plus)",
    ({ db, state, controller, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player") return;
      const hand = state.players[t.player].hand;
      log(state, `${playerName(state, controller)} regarde la main de ${playerName(state, t.player)} : ${hand.map((i) => state.cards[i].name).join(", ") || "vide"}.`);
      const opts = hand.filter((i) => !isLand(cardData(db, state.cards[i])));
      choose(state, controller, `Invasion of Gobakhan : exiler une carte non-terrain de la main de ${playerName(state, t.player)} ? (aucune = non)`, opts, 0, 1, "siegeGobakhan");
    },
    [{ kind: "opponent", label: "Cible : un adversaire" }],
  ),
]);
defineChoice("siegeGobakhan", (db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    const c = state.cards[i];
    if (c?.zone !== "hand") continue;
    moveCard(state, i, "exile");
    c.playable = { player: c.owner, cost: `{2}${cardData(db, c).manaCost}` };
    log(state, `${c.name} est exilée : ${playerName(state, c.owner)} pourra la lancer pour {2} de plus.`);
  }
});
defineCard("Lightshield Array", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : un marqueur +1/+1 sur chaque créature qui a attaqué ce tour-ci",
      event: "endStep",
      condition: myEndStep,
      resolve: ({ db, state, controller }) => {
        for (const i of battlefieldOf(state, controller)) if (i.attackedTurn === state.turn && isCreature(cardData(db, i))) addCounters(state, i.iid, "+1/+1", 1);
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier : tes créatures gagnent la défense talismanique et l'indestructible jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const i of battlefieldOf(state, controller)) if (isCreature(cardData(db, i))) grantUntilEndOfTurn(state, i.iid, "Hexproof", "Indestructible");
      },
    },
  ],
});

// ─── Invasion of Ikoria ───
siege("Invasion of Ikoria // Zilortha, Apex of Ikoria", [
  onSiegeEnters("Arrivée : chercher (bibliothèque et/ou cimetière) une créature non-Humain de valeur de mana X ou moins, sur le champ de bataille", ({ db, state, controller, source }) => {
    const x = source?.castX ?? 0;
    const p = state.players[controller];
    const fits = (i: string) => {
      const c = cardData(db, state.cards[i]);
      return isCreature(c) && !c.typeLine.includes("Human") && c.cmc <= x;
    };
    state.events.push({ kind: "search", player: controller });
    choose(state, controller, `Invasion of Ikoria : une créature non-Humain de valeur de mana ${x} ou moins (bibliothèque ou cimetière)`, [...p.library, ...p.graveyard].filter(fits), 0, 1, "siegeIkoria");
  }),
]);
defineChoice("siegeIkoria", (db, state, player, answer) => {
  const lib = state.players[player].library;
  const fromLib = (answer.iids ?? []).some((i) => lib.includes(i));
  for (const i of answer.iids ?? []) putOnto(db, state, i, player);
  if (fromLib || !(answer.iids ?? []).length) shuffle(state, lib);
});
defineCard("Zilortha, Apex of Ikoria", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures non-Humain est bloquée : elle peut infliger ses blessures comme si elle n'était pas bloquée",
      event: "blocks",
      condition: (db, state, me, e) => {
        const a = e.target ? state.cards[e.target] : undefined;
        return !!a && a.controller === me.controller && !hasCreatureType(db, state, a, "Human") && !a.grants.includes("AsUnblocked") && !state.combat?.blocks.some((b) => b.attacker === a.iid && b.blocker !== e.iid && state.cards[b.blocker] && (state.cards[b.blocker].activations.zilorthaSeen ?? 0) > 0);
      },
      resolve: ({ state, controller, event }) => {
        const a = event.target ? state.cards[event.target] : undefined;
        if (!a || a.grants.includes("AsUnblocked") || a.grants.includes("ZilorthaAsked")) return;
        a.grants.push("ZilorthaAsked");
        if (state.ai?.includes(controller)) return void a.grants.push("AsUnblocked");
        askYesNo(state, controller, `Zilortha : ${a.name} inflige ses blessures de combat comme si elle n'était pas bloquée ?`, "siegeZilortha", { iid: a.iid });
      },
    },
  ],
});
defineChoice("siegeZilortha", (_db, state, _p, answer, data) => {
  const a = state.cards[data.iid as string];
  if (answer.yes && a?.zone === "battlefield") a.grants.push("AsUnblocked");
});

// ─── Invasion of Kaldheim ───
siege("Invasion of Kaldheim // Pyre of the World Tree", [
  onSiegeEnters("Arrivée : exiler ta main, piocher autant de cartes ; tu peux jouer les cartes exilées jusqu'à la fin de ton prochain tour", ({ state, controller }) => {
    const p = state.players[controller];
    const hand = [...p.hand];
    const until = state.turn + state.players.filter((q) => !q.lost).length;
    for (const i of hand) {
      moveCard(state, i, "exile");
      if (state.cards[i]?.zone === "exile") state.cards[i].playable = { player: controller, until };
    }
    drawCards(state, controller, hand.length);
  }),
]);
defineCard("Pyre of the World Tree", {
  complete: true,
  activated: [
    {
      label: "Se défausser d'une carte de terrain : 2 blessures à n'importe quelle cible",
      cost: { discard: 1, discardFilter: (db, _s, c) => isLand(cardData(db, c)) },
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 2);
      },
    },
  ],
  triggered: [
    {
      label: "Tu te défausses d'une carte de terrain : exiler la carte du dessus, tu peux la jouer ce tour-ci",
      event: "toGraveyard",
      condition: (db, state, me, e) => e.player === me.controller && e.from === "hand" && !!e.iid && !!state.cards[e.iid] && isLand(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        if (state.cards[top]?.zone === "exile") state.cards[top].playable = { player: controller, until: state.turn };
        log(state, `${playerName(state, controller)} exile ${state.cards[top].name} : il peut la jouer ce tour-ci.`);
      },
    },
  ],
});

// ─── Invasion of Kamigawa ───
siege("Invasion of Kamigawa // Rooftop Saboteurs", [
  onSiegeEnters(
    "Arrivée : engager un artefact ou une créature d'un adversaire et y mettre un marqueur d'étourdissement",
    ({ state, targets }) => {
      const iid = cardTarget(targets[0]);
      const c = iid ? state.cards[iid] : undefined;
      if (c?.zone !== "battlefield") return;
      if (!c.tapped) {
        c.tapped = true;
        state.events.push({ kind: "tapped", iid: c.iid, player: c.controller });
      }
      addCounters(state, c.iid, "stun", 1);
    },
    [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature d'un adversaire", where: (state, _db, iid, src) => !!src && isOpponent(state, state.cards[src]?.controller ?? -1, state.cards[iid].controller) }],
  ),
]);
defineCard("Rooftop Saboteurs", {
  complete: true,
  triggered: [
    {
      label: "Blesse en combat un joueur ou une bataille : piocher une carte",
      event: "damage",
      condition: (db, state, me, e) => e.iid === me.iid && !!e.combat && (e.player !== undefined || (!!e.target && !!state.cards[e.target] && isBattle(cardData(db, state.cards[e.target])))),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// ─── Invasion of Kylem ───
const WARRIOR_TEXT = "Whenever this token and at least one other creature token attack, put a +1/+1 counter on this token.";
const WARRIOR = tokenDef("Warrior", "Token Creature — Warrior", 3, 2, ["R", "W"], [], WARRIOR_TEXT);
siege("Invasion of Kylem // Valor's Reach Tag Team", [
  {
    ...onSiegeEnters("Arrivée : jusqu'à deux créatures ont +2/+0, la vigilance et la célérité jusqu'à la fin du tour", viaChoice("siegeKylem")),
    anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Invasion of Kylem : jusqu'à deux créatures (+2/+0, vigilance, célérité)", max: 2 },
  },
]);
defineChoice("siegeKylem", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) {
    if (state.cards[i]?.zone !== "battlefield") continue;
    pump(state, i, 2, 0);
    grantUntilEndOfTurn(state, i, "Vigilance", "Haste");
  }
});
defineCard("Valor's Reach Tag Team", {
  complete: true,
  spell: { targets: [], summary: "Deux jetons Guerrier 3/2 rouge et blanc.", resolve: ({ state, controller }) => void createToken(state, controller, WARRIOR, 2) },
});
defineCard("Warrior", {
  triggered: [
    {
      label: "Ce jeton et au moins un autre jeton de créature attaquent : un marqueur +1/+1",
      event: "attackersDeclared",
      condition: (db, state, me, e) => !!me.isToken && cardData(db, me).oracleText === WARRIOR_TEXT && !!e.iids?.includes(me.iid) && e.iids.some((i) => i !== me.iid && !!state.cards[i]?.isToken && isCreature(cardData(db, state.cards[i]))),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
  ],
});

// ─── Invasion of Muraganda ───
siege("Invasion of Muraganda // Primordial Plasm", [
  {
    ...onSiegeEnters(
      "Arrivée : un marqueur +1/+1 sur une de tes créatures, puis elle se bat contre jusqu'à une créature que tu ne contrôles pas",
      (ctx) => {
        const { state, controller } = ctx;
        const [mine, foe] = liveIids(ctx).sort((a, b) => Number(state.cards[b]?.controller === controller) - Number(state.cards[a]?.controller === controller));
        if (!mine || state.cards[mine]?.zone !== "battlefield" || state.cards[mine].controller !== controller) return;
        addCounters(state, mine, "+1/+1", 1);
        if (foe && state.cards[foe]?.zone === "battlefield" && state.cards[foe].controller !== controller) fight(ctx.db, state, mine, foe);
      },
    ),
    // Deux cibles : d'abord une de tes créatures (obligatoire), puis jusqu'à une créature que tu ne contrôles pas.
    anyTargets: {
      spec: { kind: "creature", label: "Cible : une de tes créatures, puis jusqu'à une créature que tu ne contrôles pas" },
      prompt: "Invasion of Muraganda : choisis une de tes créatures (marqueur +1/+1), puis jusqu'à une créature que tu ne contrôles pas (combat).",
      min: 1,
      max: 2,
      // Une de tes créatures est obligatoire : sans elle, la capacité est retirée.
      precondition: (d, s, controller) => s.battlefield.some((i) => s.cards[i]?.controller === controller && isCreature(cardData(d, s.cards[i]))),
      check: (_d, s, iids, controller) => {
        const mine = iids.filter((i) => s.cards[i]?.controller === controller).length;
        return mine === 1 && iids.length - mine <= 1 ? null : "Une de tes créatures, puis au plus une créature que tu ne contrôles pas.";
      },
    },
  },
]);
defineChoice("siegeMuraganda", (db, state, _p, answer, data) => {
  const other = answer.iids?.[0];
  if (other) fight(db, state, data.iid as string, other);
});
defineCard("Primordial Plasm", {
  complete: true,
  triggered: [
    {
      label: "Début du combat de ton tour : une autre créature a +2/+2 et perd toutes ses capacités jusqu'à la fin du tour",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "creature", label: "Cible : une autre créature", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => {
        const iid = cardTarget(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "battlefield") return;
        pump(state, iid, 2, 2);
        state.cards[iid].grants.push("NoAbilities");
      },
    },
  ],
});

// ─── Invasion of New Capenna ───
siege("Invasion of New Capenna // Holy Frazzle-Cannon", [
  onSiegeEnters("Arrivée : tu peux sacrifier un artefact ou une créature ; si tu le fais, exiler un artefact ou une créature d'un adversaire", ({ db, state, controller, source }) => {
    const opts = battlefieldOf(state, controller).filter((i) => i.iid !== undefined && (isArtifact(cardData(db, i)) || isCreature(cardData(db, i))) && !isBattle(cardData(db, i))).map((i) => i.iid);
    choose(state, controller, "Invasion of New Capenna : sacrifier un artefact ou une créature ? (aucun = non)", opts, 0, 1, "siegeCapennaSac", { source: source?.iid });
  }),
  reflexiveTrigger("siegeCapenna", "Quand tu le fais : exile un artefact ou une créature d'un adversaire", {
    targets: [{ kind: "artifactOrCreature", label: "Cible : un artefact ou une créature d'un adversaire", where: (s, _d, iid, src) => isOpponent(s, s.cards[src ?? ""]?.controller ?? 0, s.cards[iid].controller) }],
    resolve: viaChoice("siegeExile"),
  }),
]);
defineChoice("siegeCapennaSac", (_db, state, _player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "battlefield") return;
  sacrifice(state, iid);
  emitReflexive(state, data.source as string, "siegeCapenna");
});
defineChoice("siegeExile", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "battlefield") moveCard(state, i, "exile");
});
defineCard("Holy Frazzle-Cannon", {
  complete: true,
  activated: [equip("{1}")],
  triggered: [
    {
      label: "La créature équipée attaque : un marqueur +1/+1 sur elle et sur chacune de tes créatures qui partage un type de créature avec elle",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller, source }) => {
        const host = source?.attachedTo ? state.cards[source.attachedTo] : undefined;
        if (host?.zone !== "battlefield") return;
        const types = (cardData(db, host).typeLine.split(" — ")[1] ?? "").split(" ").filter(Boolean);
        addCounters(state, host.iid, "+1/+1", 1);
        for (const o of battlefieldOf(state, controller)) {
          if (o.iid === host.iid || !isCreature(cardData(db, o))) continue;
          if (types.some((t) => hasCreatureType(db, state, o, t))) addCounters(state, o.iid, "+1/+1", 1);
        }
      },
    },
  ],
});

// ─── Invasion of Regatha ───
siege("Invasion of Regatha // Disciples of the Inferno", [
  onSiegeEnters(
    "Arrivée : 4 blessures à une autre bataille ou à un adversaire, et 1 blessure à jusqu'à une créature",
    ({ db, state, controller, source, targets }) => {
      if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 4);
      const opts = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && isValidTarget(state, db, { kind: "creature", label: "" }, { kind: "card", iid: i }, controller, source?.iid));
      choose(state, controller, "Invasion of Regatha : 1 blessure à quelle créature ? (aucune = non)", opts, 0, 1, "siegeRegatha", { source: source?.iid });
    },
    [{ kind: "opponentOrBattle", label: "Cible : une autre bataille ou un adversaire", where: (_s, _db, iid, src) => iid !== src }],
  ),
]);
defineChoice("siegeRegatha", (db, state, _p, answer, data) => {
  const src = data.source ? (state.cards[data.source as string] ?? null) : null;
  for (const i of answer.iids ?? []) dealDamage(state, db, src, { kind: "card", iid: i }, 1);
});
// Disciples of the Inferno : prouesse (mot-clé) ; « +2 blessures » dans ops.ts (modifyDamage).
defineCard("Disciples of the Inferno", { complete: true });

// ─── Invasion of Shandalar ───
siege("Invasion of Shandalar // Leyline Surge", [
  {
    ...onSiegeEnters("Arrivée : renvoyer jusqu'à trois cartes de permanent de ton cimetière dans ta main", viaChoice("siegeToHand")),
    anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte de permanent de ton cimetière", where: (s, d, iid) => isPermanentCard(cardData(d, s.cards[iid])) }, prompt: "Invasion of Shandalar : jusqu'à trois cartes de permanent à reprendre en main", max: 3 },
  },
]);
defineChoice("siegeToHand", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
});
defineCard("Leyline Surge", {
  complete: true,
  triggered: [
    {
      label: "Entretien : tu peux mettre une carte de permanent de ta main sur le champ de bataille",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const opts = state.players[controller].hand.filter((i) => isPermanentCard(cardData(db, state.cards[i])));
        choose(state, controller, "Leyline Surge : mettre une carte de permanent de ta main sur le champ de bataille ? (aucune = non)", opts, 0, 1, "siegeLeyline");
      },
    },
  ],
});
defineChoice("siegeLeyline", (db, state, player, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "hand") putOnto(db, state, i, player);
});

// ─── Invasion of Tarkir ───
siege("Invasion of Tarkir // Defiant Thundermaw", [
  onSiegeEnters(
    "Arrivée : révéler des cartes de Dragon de ta main ; X plus 2 blessures à n'importe quelle autre cible (X = cartes révélées)",
    ({ db, state, controller, source, targets }) => {
      const dragons = state.players[controller].hand.filter((i) => cardData(db, state.cards[i]).typeLine.includes("Dragon"));
      const data = { source: source?.iid, target: targets[0] };
      if (!dragons.length) return tarkirDamage(db, state, 0, data);
      choose(state, controller, "Invasion of Tarkir : révéler combien de cartes de Dragon ? (chacune ajoute 1 blessure)", dragons, 0, dragons.length, "siegeTarkir", data);
    },
    [{ kind: "any", label: "Cible : n'importe quelle autre cible", where: (_s, _db, iid, src) => iid !== src }],
  ),
]);
function tarkirDamage(db: CardDb, state: GameState, x: number, data: Record<string, unknown>) {
  const target = data.target as Target | undefined;
  if (!target) return;
  const src = data.source ? (state.cards[data.source as string] ?? null) : null;
  dealDamage(state, db, src, target, x + 2);
}
defineChoice("siegeTarkir", (db, state, player, answer, data) => {
  const shown = answer.iids ?? [];
  if (shown.length) log(state, `${playerName(state, player)} révèle ${shown.map((i) => state.cards[i].name).join(", ")}.`);
  tarkirDamage(db, state, shown.length, data);
});
defineCard("Defiant Thundermaw", {
  complete: true,
  triggered: [
    {
      label: "Un Dragon que tu contrôles attaque : il inflige 2 blessures à n'importe quelle cible",
      event: "attacks",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && hasCreatureType(db, state, state.cards[e.iid], "Dragon"),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, targets, event }) => {
        const dragon = event.iid ? (state.cards[event.iid] ?? null) : null;
        if (targets[0]) dealDamage(state, db, dragon, targets[0], 2);
      },
    },
  ],
});
