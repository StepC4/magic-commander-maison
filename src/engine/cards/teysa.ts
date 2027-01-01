// Cartes du deck « Teysa Karlov » (bracket 3, Archidekt) : morts de créatures, drain, sacrifices, jetons.
// Règles ajoutées au moteur pour ces cartes :
// - events.ts : Teysa Karlov et Drivnod (une créature qui meurt déclenche une fois de plus les capacités des permanents de leur contrôleur) ;
// - game/actions.ts : Athreos n'est pas une créature tant que la dévotion au blanc et au noir est inférieure à sept ;
// - game/costs.ts (playableBy) : Gravecrawler se lance depuis le cimetière tant qu'on contrôle un Zombie ;
// - ai/quick.ts : choix de l'adversaire d'Athreos (payer 3 PV ou non).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type AdditionalCost, type GameEvent } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isLand, isPlaneswalker, power } from "../characteristics.ts";
import { pump, searchLibrary } from "../effects.ts";
import { askYesNo } from "../game.ts";
import { addCounters, dealDamage, drawCards, gainLife, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, tokenDef } from "../ops.ts";
import { isActive } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, make, self, spell, targetCard } from "./lib/base.ts";
import { morphSpell } from "./lib/facedown.ts";
import { surveil } from "./lib/library.ts";
import { reanimate } from "./lib/zones.ts";

const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, ["W"], ["Flying"]);
const VAMPIRE = tokenDef("Vampire", "Token Creature — Vampire", 1, 1, ["W"], ["Lifelink"]);
const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const SNAKE = tokenDef("Snake", "Token Creature — Snake", 1, 1, ["B"], ["Deathtouch"]);
const HUMAN = tokenDef("Human", "Token Creature — Human", 1, 1, ["W"]);
const HUMAN_CLERIC = tokenDef("Human Cleric", "Token Creature — Human Cleric", 1, 1, ["W", "B"]);
const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this token: Add {C}.");
const SCION = tokenDef("Eldrazi Scion", "Token Creature — Eldrazi Scion", 1, 1, [], [], "Sacrifice this token: Add {C}.");
const SPAWN_ARTIFACT = tokenDef("Spawn", "Token Artifact Creature — Spawn", 2, 2, []);

// ───────────────────────── Aides ─────────────────────────

/** La carte qui vient de mourir est une créature (jeton compris). */
const diedCreature = (db: CardDb, e: GameEvent) => !!e.snapshot && isCreature(cardData(db, e.snapshot));
/** « Une créature que tu contrôles meurt » (pour un permanent qui n'est pas elle-même la créature). */
const myCreatureDied = (db: CardDb, me: CardInstance, e: GameEvent) => diedCreature(db, e) && e.snapshot!.controller === me.controller;
/** « Une autre créature que tu contrôles meurt » (non-jeton si `nontoken`). */
const otherOfMine = (db: CardDb, me: CardInstance, e: GameEvent, nontoken = false) => myCreatureDied(db, me, e) && e.iid !== me.iid && me.zone === "battlefield" && (!nontoken || !e.snapshot!.isToken);
/** « Cette créature ou une autre créature que tu contrôles meurt » (capacités de la carte dans le cimetière comprises). */
const selfOrMine = (db: CardDb, me: CardInstance, e: GameEvent, nontoken = false) => myCreatureDied(db, me, e) && (e.iid === me.iid || (me.zone === "battlefield" && (!nontoken || !e.snapshot!.isToken)));

const isWhite = (db: CardDb, inst: CardInstance) => cardData(db, inst).colors.includes("W");
const creatureFilter = (db: CardDb, _s: GameState, inst: CardInstance) => isCreature(cardData(db, inst));

/** Chaque adversaire perd 1 PV (Elas il-Kor, Meathook Massacre). */
function loseEachOpponent(state: GameState, player: number, n: number) {
  for (const o of opponents(state, player)) loseLife(state, o, n);
}

/** Chaque adversaire perd 1 PV et le joueur en gagne 1 (Cruel Celebrant). */
function drain(state: GameState, player: number) {
  for (const o of opponents(state, player)) loseLife(state, o, 1);
  gainLife(state, player, 1);
}

/** Les joueurs encore en jeu qui ne sont pas `player`. */
const otherPlayers = (state: GameState, player: number) => state.players.filter((p) => p.id !== player && !p.lost).map((p) => p.id);

/** Chacun de ces joueurs sacrifie une créature de son choix (sans choix s'il n'en a qu'une). */
function edict(db: CardDb, state: GameState, players: number[], label: string) {
  for (const o of players) {
    const options = battlefieldOf(state, o).filter((i) => isCreature(cardData(db, i))).map((i) => i.iid);
    if (options.length === 1) sacrifice(state, options[0]);
    else if (options.length > 1) choose(state, o, `${label} : choisis une créature à sacrifier.`, options, 1, 1, "teysaSacrifice");
  }
}
defineChoice("teysaSacrifice", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

const controlsType = (type: string) => (db: CardDb, state: GameState, ctrl: number) => battlefieldOf(state, ctrl).some((i) => cardData(db, i).typeLine.includes(type));

// ───────────────────────── Créatures légendaires ─────────────────────────

defineCard("Teysa Karlov", {
  complete: true, // le déclenchement en plus : events.ts
  statics: [
    {
      label: "Tes jetons de créature ont la vigilance et le lien de vie",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && o.isToken && isCreature(cardData(db, o)),
      keywords: ["Vigilance", "Lifelink"],
    },
  ],
});

defineCard("Drivnod, Carnage Dominus", {
  complete: true, // le déclenchement en plus : events.ts
  activated: [
    {
      label: "{B/P}{B/P}, exiler trois cartes de créature de ton cimetière : un marqueur d'indestructibilité sur Drivnod",
      cost: { mana: "{B/P}{B/P}", exileFromGraveyard: 3, exileFromGraveyardFilter: (db, _s, inst) => isCreature(cardData(db, inst)) },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "indestructible", 1);
      },
    },
  ],
});

defineCard("Elas il-Kor, Sadistic Pilgrim", {
  complete: true, // contact mortel : mot-clé
  triggered: [
    {
      label: "Une autre créature arrive sous ton contrôle : tu gagnes 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.iid !== me.iid && c.zone === "battlefield" && c.controller === me.controller && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
    {
      label: "Une autre créature que tu contrôles meurt : chaque adversaire perd 1 PV",
      event: "dies",
      condition: (db, _s, me, e) => otherOfMine(db, me, e),
      resolve: ({ state, controller }) => loseEachOpponent(state, controller, 1),
    },
  ],
});

defineCard("Elenda, the Dusk Rose", {
  complete: true, // lien de vie : mot-clé
  triggered: [
    {
      label: "Une autre créature meurt : un marqueur +1/+1 sur Elenda",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && e.iid !== me.iid && me.zone === "battlefield",
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "+1/+1", 1);
      },
    },
    {
      label: "Elenda meurt : X Vampires 1/1 blancs avec lien de vie, X = sa force",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => e.iid === me.iid && diedCreature(db, e),
      resolve: ({ db, state, controller, event }) => make(state, controller, VAMPIRE, Math.max(0, event.snapshot ? power(db, state, event.snapshot) : 0)),
    },
  ],
});

defineCard("Syr Konrad, the Grim", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature meurt : 1 blessure à chaque adversaire",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && e.iid !== me.iid && me.zone === "battlefield",
      resolve: ({ db, state, controller, source }) => konradHits(db, state, controller, source),
    },
    {
      label: "Une carte de créature est mise dans un cimetière hors du champ de bataille : 1 blessure à chaque adversaire",
      event: "toGraveyard",
      condition: (db, state, _me, e) => e.from !== "battlefield" && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) => konradHits(db, state, controller, source),
    },
    {
      label: "Une carte de créature quitte ton cimetière : 1 blessure à chaque adversaire",
      event: "graveyardLeft",
      condition: (db, _s, me, e) => e.player === me.controller && !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ db, state, controller, source }) => konradHits(db, state, controller, source),
    },
  ],
  activated: [
    {
      label: "{1}{B} : chaque joueur met la carte du dessus de sa bibliothèque dans son cimetière",
      cost: { mana: "{1}{B}" },
      resolve: ({ state }) => {
        for (const p of state.players) if (!p.lost) mill(state, p.id, 1);
      },
    },
  ],
});
function konradHits(db: CardDb, state: GameState, controller: number, source: CardInstance | undefined) {
  for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
}

defineCard("Teysa, Orzhov Scion", {
  complete: true,
  activated: [
    {
      label: "Sacrifier trois créatures blanches : exiler la créature ciblée",
      cost: { sacrifice: { n: 3, label: "trois créatures blanches", filter: (db, _s, inst) => isCreature(cardData(db, inst)) && isWhite(db, inst) } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) moveCard(state, t.iid, "exile");
      },
    },
  ],
  triggered: [
    {
      label: "Une autre créature noire que tu contrôles meurt : un Esprit 1/1 blanc volant",
      event: "dies",
      condition: (db, _s, me, e) => otherOfMine(db, me, e) && cardData(db, e.snapshot!).colors.includes("B"),
      resolve: ({ state, controller }) => make(state, controller, SPIRIT),
    },
  ],
});

defineCard("Zahur, Glory's Past", {
  complete: true, // vitesse : ops.ts (recordLoss)
  triggered: [
    {
      label: "Démarrez vos moteurs ! (vitesse 1 si tu n'en as pas)",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const p = state.players[controller];
        if (!p.speed) {
          p.speed = 1;
          log(state, `${playerName(state, controller)} démarre ses moteurs : vitesse 1.`);
        }
      },
    },
    {
      label: "Vitesse maximale — une créature non-jeton que tu contrôles meurt : un Zombie 2/2 noir engagé",
      event: "dies",
      condition: (db, state, me, e) => selfOrMine(db, me, e, true) && (state.players[me.controller].speed ?? 0) >= 4,
      fromGraveyard: true,
      resolve: ({ state, controller }) => {
        for (const iid of make(state, controller, ZOMBIE)) state.cards[iid].tapped = true;
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier une autre créature : surveillance 1 (une fois par tour)",
      cost: { sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, inst, src) => inst.iid !== src?.iid && isCreature(cardData(db, inst)) } },
      oncePerTurn: true,
      resolve: ({ state, controller }) => surveil(state, controller, 1),
    },
  ],
});

defineCard("Athreos, God of Passage", {
  complete: true, // pas une créature sous sept de dévotion : game/actions.ts ; indestructible : mot-clé
  triggered: [
    {
      label: "Une autre créature dont tu es le propriétaire meurt : elle retourne en main, sauf si l'adversaire ciblé paie 3 PV",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && e.iid !== me.iid && me.zone === "battlefield" && e.snapshot!.owner === me.controller,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, controller, targets, event }) => {
        const t = targets[0];
        if (t?.kind !== "player" || !event.iid) return;
        askYesNo(state, t.player, `Athreos : payer 3 PV pour que ${event.snapshot?.name ?? "la créature"} reste au cimetière ?`, "athreosPay", { iid: event.iid, owner: controller });
      },
    },
  ],
});
defineChoice("athreosPay", (_db, state, player, answer, data) => {
  if (answer.yes) {
    loseLife(state, player, 3);
    return;
  }
  const iid = data.iid as string;
  const c = state.cards[iid];
  if (c && c.zone === "graveyard" && c.owner === (data.owner as number)) {
    moveCard(state, iid, "hand");
    log(state, `${c.name} retourne dans la main de ${playerName(state, c.owner)}.`);
  }
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Cruel Celebrant", {
  complete: true,
  triggered: [
    {
      label: "Elle, ou une autre créature ou un planeswalker que tu contrôles meurt : chaque adversaire perd 1 PV et tu gagnes 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => {
        if (!e.snapshot || e.snapshot.controller !== me.controller) return false;
        const c = cardData(db, e.snapshot);
        return (isCreature(c) || isPlaneswalker(c)) && (e.iid === me.iid || me.zone === "battlefield");
      },
      resolve: ({ state, controller }) => drain(state, controller),
    },
  ],
});

defineCard("Gravecrawler", {
  complete: true, // « ne peut pas bloquer » : characteristics.ts ; lancement depuis le cimetière : game/costs.ts (playableBy)
});

defineCard("Grim Haruspex", {
  complete: true,
  spell: morphSpell("{B}", "Métamorphose {B} : face cachée pour {3} ; retournée quand tu veux pour {B}."),
  triggered: [
    {
      label: "Une autre créature non-jeton que tu contrôles meurt : pioche une carte",
      event: "dies",
      condition: (db, _s, me, e) => otherOfMine(db, me, e, true),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

defineCard("Hallowed Spiritkeeper", {
  complete: true, // vigilance : mot-clé
  triggered: [
    {
      label: "Meurt : X Esprits 1/1 blancs volants, X = cartes de créature dans ton cimetière",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller }) => {
        const n = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i]))).length;
        make(state, controller, SPIRIT, n);
      },
    },
  ],
});

defineCard("Ophiomancer", {
  complete: true,
  triggered: [
    {
      label: "Au début de chaque entretien, si tu ne contrôles aucun Serpent : un Serpent 1/1 noir avec contact mortel",
      event: "upkeep",
      condition: (db, state, me) => me.zone === "battlefield" && !noSnake(db, state, me.controller),
      resolve: ({ db, state, controller }) => {
        if (!noSnake(db, state, controller)) return;
        make(state, controller, SNAKE);
      },
    },
  ],
});
const noSnake = (db: CardDb, state: GameState, player: number) => !battlefieldOf(state, player).some((i) => hasCreatureType(db, state, i, "Snake"));

defineCard("Pawn of Ulamog", {
  complete: true,
  triggered: [
    {
      label: "Elle, ou une autre créature non-jeton que tu contrôles meurt : tu peux créer une Engeance d'Eldrazi 0/1",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => selfOrMine(db, me, e, true),
      resolve: ({ state, controller }) => askYesNo(state, controller, "Pawn of Ulamog : créer une Engeance d'Eldrazi 0/1 ?", "teysaSpawn", {}),
    },
  ],
});
defineChoice("teysaSpawn", (_db, state, player, answer) => {
  if (answer.yes) make(state, player, SPAWN);
});

defineCard("Sifter of Skulls", {
  complete: true, // vide (devoid) : mot-clé
  triggered: [
    {
      label: "Une autre créature non-jeton que tu contrôles meurt : un Rejeton d'Eldrazi 1/1",
      event: "dies",
      condition: (db, _s, me, e) => otherOfMine(db, me, e, true),
      resolve: ({ state, controller }) => make(state, controller, SCION),
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Black Market", {
  complete: true,
  triggered: [
    {
      label: "Une créature meurt : un marqueur de charge",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && me.zone === "battlefield",
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "charge", 1);
      },
    },
    {
      label: "Début de ta première phase principale : {B} par marqueur de charge",
      event: "mainPhase",
      condition: (_db, state, me, e) => e.player === me.controller && isActive(state, me.controller) && (me.counters.charge ?? 0) > 0,
      resolve: ({ state, controller, source }) => {
        const n = alive(state, source?.iid)?.counters.charge ?? 0;
        if (n <= 0) return;
        state.players[controller].manaPool.B += n;
        log(state, `Black Market : ${playerName(state, controller)} ajoute ${n} {B}.`);
      },
    },
  ],
});

defineCard("Dictate of Erebos", {
  complete: true, // flash : mot-clé
  triggered: [
    {
      label: "Une créature que tu contrôles meurt : chaque adversaire sacrifie une créature de son choix",
      event: "dies",
      condition: (db, _s, me, e) => myCreatureDied(db, me, e),
      resolve: ({ db, state, controller }) => edict(db, state, opponents(state, controller), "Dictate of Erebos"),
    },
  ],
});

defineCard("Grave Pact", {
  complete: true,
  triggered: [
    {
      label: "Une créature que tu contrôles meurt : chaque autre joueur sacrifie une créature de son choix",
      event: "dies",
      condition: (db, _s, me, e) => myCreatureDied(db, me, e),
      resolve: ({ db, state, controller }) => edict(db, state, otherPlayers(state, controller), "Grave Pact"),
    },
  ],
});

defineCard("Field of Souls", {
  complete: true,
  triggered: [
    {
      label: "Une créature non-jeton est mise dans ton cimetière depuis le champ de bataille : un Esprit 1/1 blanc volant",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && !e.snapshot!.isToken && e.snapshot!.owner === me.controller,
      resolve: ({ state, controller }) => make(state, controller, SPIRIT),
    },
  ],
});

defineCard("Life Insurance", {
  complete: true,
  triggered: [
    {
      label: "Extorsion : tu lances un sort : tu peux payer {W/B} ; chaque adversaire perd alors 1 PV et tu gagnes autant de PV",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && state.cards[e.iid]?.zone === "stack",
      resolve: ({ state, controller }) => askYesNo(state, controller, "Life Insurance (extorsion) : payer {W/B} ?", "extortPay", {}),
    },
    {
      label: "Une créature non-jeton meurt : tu perds 1 PV et tu crées un Trésor",
      event: "dies",
      condition: (db, _s, me, e) => diedCreature(db, e) && !e.snapshot!.isToken && me.zone === "battlefield",
      resolve: ({ state, controller }) => {
        loseLife(state, controller, 1);
        createTreasures(state, controller, 1);
      },
    },
  ],
});

defineCard("Open the Graves", {
  complete: true,
  triggered: [
    {
      label: "Une créature non-jeton que tu contrôles meurt : un Zombie 2/2 noir",
      event: "dies",
      condition: (db, _s, me, e) => myCreatureDied(db, me, e) && !e.snapshot!.isToken,
      resolve: ({ state, controller }) => make(state, controller, ZOMBIE),
    },
  ],
});

defineCard("The Meathook Massacre", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque créature reçoit -X/-X jusqu'à la fin du tour",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source }) => {
        const x = source?.castX ?? 0;
        if (x <= 0) return;
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && isCreature(cardData(db, c))) pump(state, iid, -x, -x);
        }
        log(state, `The Meathook Massacre : chaque créature reçoit -${x}/-${x}.`);
      },
    },
    {
      label: "Une créature que tu contrôles meurt : chaque adversaire perd 1 PV",
      event: "dies",
      condition: (db, _s, me, e) => myCreatureDied(db, me, e),
      resolve: ({ state, controller }) => loseEachOpponent(state, controller, 1),
    },
    {
      label: "Une créature d'un adversaire meurt : tu gagnes 1 PV",
      event: "dies",
      condition: (db, state, me, e) => diedCreature(db, e) && e.snapshot!.controller !== me.controller && opponents(state, me.controller).includes(e.snapshot!.controller),
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});

defineCard("Spawning Pit", {
  complete: true,
  activated: [
    {
      label: "Sacrifier une créature : un marqueur de charge",
      cost: { sacrifice: { n: 1, label: "une créature", filter: creatureFilter } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "charge", 1);
      },
    },
    {
      label: "{1}, retirer deux marqueurs de charge : un jeton Rejeton 2/2 (artefact, créature)",
      cost: { mana: "{1}", removeCounters: { kind: "charge", n: 2 } },
      resolve: ({ state, controller }) => void make(state, controller, SPAWN_ARTIFACT),
    },
  ],
});

// ───────────────────────── Sorts ─────────────────────────

const sacrificeNonland: AdditionalCost = {
  label: "un permanent non-terrain à sacrifier",
  zone: "battlefield",
  filter: (db, _s, inst) => !isLand(cardData(db, inst)),
};

spell("Dread Return", {
  targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
  summary: "Met sur le champ de bataille la carte de créature ciblée de ton cimetière. Flashback : sacrifier trois créatures.",
  alt: [
    {
      key: "flashback",
      label: "Flashback — sacrifier trois créatures (depuis le cimetière)",
      cost: "",
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) }],
      fromGraveyard: true,
      additional: { label: "trois créatures à sacrifier", zone: "battlefield", count: 3, filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
      resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
  ],
  resolve: ({ db, state, controller, targets }) => void reanimate(db, state, targetCard(targets[0]), controller),
});

spell("Mausoleum Secrets", {
  targets: [],
  summary: "Recherche : une carte noire de valeur de mana inférieure ou égale au nombre de cartes de créature de ton cimetière (fouille).",
  resolve: ({ db, state, controller }) => {
    const n = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i]))).length;
    searchLibrary(db, state, controller, (c) => c.colors.includes("B") && c.cmc <= n, { to: "hand", reveal: true, prompt: `Mausoleum Secrets : choisis une carte noire de valeur de mana ${n} ou moins.` });
  },
});

const exileNonland = (state: GameState, iid: string | null) => {
  const t = alive(state, iid);
  if (t) moveCard(state, t.iid, "exile");
};
const nonlandTarget = [{ kind: "nonlandPermanent" as const, label: "Cible : un permanent non-terrain" }];
spell("Rite of Oblivion", {
  targets: nonlandTarget,
  additional: sacrificeNonland,
  summary: "Exile le permanent non-terrain ciblé. Coût supplémentaire : sacrifier un permanent non-terrain. Flashback {2}{W}{B}.",
  alt: [
    {
      key: "flashback",
      label: "Flashback {2}{W}{B} (depuis le cimetière)",
      cost: "{2}{W}{B}",
      targets: nonlandTarget,
      fromGraveyard: true,
      additional: sacrificeNonland,
      resolve: ({ state, targets }) => exileNonland(state, targetCard(targets[0])),
    },
  ],
  resolve: ({ state, targets }) => exileNonland(state, targetCard(targets[0])),
});

spell("Tragic Slip", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "-1/-1 jusqu'à la fin du tour ; morbide : -13/-13 si une créature est morte ce tour-ci.",
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const morbid = state.players.some((p) => p.creaturesDied?.turn === state.turn && p.creaturesDied.n > 0);
    const v = morbid ? -13 : -1;
    pump(state, t.iid, v, v);
  },
});

spell("Village Rites", {
  targets: [],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier une créature. Pioche deux cartes.",
  resolve: ({ state, controller }) => void drawCards(state, controller, 2),
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Castle Ardenvale", {
  complete: true, // « {T} : {W} » : game/lands.ts
  etb: { tapped: true, untappedIf: controlsType("Plains") },
  activated: [
    {
      label: "{2}{W}{W}, {T} : un Humain 1/1 blanc",
      cost: { mana: "{2}{W}{W}", tap: true },
      resolve: ({ state, controller }) => void make(state, controller, HUMAN),
    },
  ],
});

defineCard("Westvale Abbey // Ormendahl, Profane Prince", {
  complete: true, // « {T} : {C} » : game/lands.ts ; vol, lien de vie, indestructible, célérité de la face arrière : mots-clés
  activated: [
    {
      label: "{5}, {T}, payer 1 PV : un Humain Clerc 1/1 blanc et noir",
      cost: { mana: "{5}", tap: true, life: 1 },
      restriction: (_db, _s, inst) => (inst.transformed ? "Ormendahl n'a plus cette capacité." : null),
      resolve: ({ state, controller }) => void make(state, controller, HUMAN_CLERIC),
    },
    {
      label: "{5}, {T}, sacrifier cinq créatures : transformer ce terrain, puis le dégager",
      cost: { mana: "{5}", tap: true, sacrifice: { n: 5, label: "cinq créatures", filter: creatureFilter } },
      restriction: (_db, _s, inst) => (inst.transformed ? "Ormendahl n'a plus cette capacité." : null),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.transformed = true;
        me.tapped = false;
        log(state, `${me.name} se transforme en Ormendahl, Profane Prince et se dégage.`);
      },
    },
  ],
});

