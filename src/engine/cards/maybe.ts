// Cartes des maybeboards des listes Pashalik Mons et Ashling de Stéphane (2026-12-22), disponibles dans le deck building.
// Règles ajoutées au moteur pour ces cartes : persistance donnée et rebond (events.ts), Vigor et Ojer Axonil (ops.ts),
// Alpha Authority (combat.ts), Fastbond et Muldrotha (lands.ts, costs.ts, queries.ts), jeton de Voice of Resurgence (characteristics.ts).
import type { Card, CardDb } from "../../shared/cards.ts";
import { choiceHandler, defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type AltCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isInstant, isLand, isPermanentCard, isPlaneswalker, power, subtypes } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { keywordTrigger } from "../events.ts";
import { applyEtbRules, askCreatureType, askYesNo, autoPay } from "../game.ts";
import { cleanupDiscards } from "../game/turns.ts";
import { addCounters, dealDamage, destroy, drawCards, gainLife, log, loseLife, moveCard, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import { isActive, isOpponent } from "../teams.ts";
import type { CardInstance, GameState, ManaColor, Target } from "../types.ts";
import { alive, choose, creaturesOf, delay, make, self, spell, targetCard } from "./lib/base.ts";
import { modalSpell } from "./lib/common.ts";
import { copyTokens } from "./lib/actions.ts";
import { convoke, putOnto } from "./lib/keywords.ts";
import { exileUntilEnd, flicker, reanimate, takeControl } from "./lib/zones.ts";
import { viaChoice } from "./lib/abilityTargets.ts";

const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const GERM = tokenDef("Phyrexian Germ", "Token Creature — Phyrexian Germ", 0, 0, ["B"]);
const PILOT = tokenDef("Pilot", "Token Creature — Pilot", 1, 1, [], [], "This token saddles Mounts and crews Vehicles as though its power were 2 greater.");
const SPAWN = tokenDef("Eldrazi Spawn", "Token Creature — Eldrazi Spawn", 0, 1, [], [], "Sacrifice this creature: Add {C}.");
const DRAGON_SPIRIT = tokenDef("Dragon Spirit", "Token Creature — Dragon Spirit", 5, 5, ["R"], ["Flying"]);
const VOICE = tokenDef("Elemental", "Token Creature — Elemental", 0, 0, ["G", "W"], [], "This token's power and toughness are each equal to the number of creatures you control.");

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

/** Les capacités activées écrites ici remplacent celles reconnues automatiquement. */
const ownCard = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { complete: true, ...s, replaceActivated: true } as Parameters<typeof defineCard>[1]);
const card = (name: string, s: Parameters<typeof defineCard>[1]) => defineCard(name, { complete: true, ...s });
const mine = (me: CardInstance, o: CardInstance | undefined) => !!o && o.controller === me.controller && o.zone === "battlefield";
const creature = (db: CardDb, o: CardInstance) => isCreature(cardData(db, o));
const chosenTypeOf = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => !!me.chosenType && hasCreatureType(db, state, o, me.chosenType);
const haveHaste = { label: "Célérité", keywords: ["Haste"], appliesTo: (db: CardDb, _s: GameState, me: CardInstance, o: CardInstance) => mine(me, o) && creature(db, o) };
const allCreatures = (db: CardDb, state: GameState) => state.battlefield.map((i) => state.cards[i]).filter((c) => creature(db, c));
const manaOfColors = (label: string, cost: ActivatedAbility["cost"]): ActivatedAbility[] =>
  COLORS.map((c, i) => ({ label: `${label} : ${COLOR_NAMES[i].toLowerCase()}`, cost, isMana: true, resolve: ({ state, controller }) => void state.players[controller].manaPool[c]++ }));
const sacLand = { n: 1, label: "un artefact ou un terrain", filter: (db: CardDb, _s: GameState, i: CardInstance) => isArtifact(cardData(db, i)) || isLand(cardData(db, i)) };

// ───────────────────────── Persistance ─────────────────────────

defineKeywordAbility("maybePersist", {
  label: "Persistance",
  event: "dies",
  condition: () => false,
  resolve: ({ db, state, source }) => {
    const c = source && state.cards[source.iid];
    if (!c || c.zone !== "graveyard") return;
    putOnto(db, state, c.iid, c.owner);
    addCounters(state, c.iid, "-1/-1", 1);
    log(state, `${c.name} revient avec un marqueur -1/-1 (persistance).`);
  },
});

// ───────────────────────── Équipements, auras ─────────────────────────

card("Alpha Authority", {
  statics: [{ label: "Défense talismanique, pas plus d'un bloqueur", appliesTo: (_db, _s, me, o) => me.attachedTo === o.iid, keywords: ["Hexproof", "CantBeDoubleBlocked"] }],
});

card("Bitterthorn, Nissa's Animus", {
  triggered: [
    {
      label: "Arme vivante : un Germe 0/0, puis s'y attache",
      event: "etb",
      condition: self,
      resolve: ({ state, source, controller }) => {
        const id = make(state, controller, GERM)[0];
        if (id && source?.zone === "battlefield") source.attachedTo = id;
      },
    },
    {
      label: "Attaque : chercher un terrain de base (arrive engagé)",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, prompt: "Bitterthorn : un terrain de base ? (aucun = non)" }),
    },
  ],
});
// « Equip {3} » et +1/+1 : reconnus par le compilateur

// ───────────────────────── Créatures simples ─────────────────────────

ownCard("Akki Scrapchomper", {
  activated: [{ label: "{1}{R}, {T}, sacrifier un artefact ou un terrain : piocher", cost: { mana: "{1}{R}", tap: true, sacrifice: sacLand }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

card("Boggart Shenanigans", {
  triggered: [
    {
      label: "Un autre Gobelin à toi va au cimetière : 1 blessure à un joueur ou planeswalker",
      event: "dies",
      condition: (db, state, me, e) => e.iid !== me.iid && !!e.snapshot && e.snapshot.controller === me.controller && hasCreatureType(db, state, e.snapshot, "Goblin"),
      targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" }],
      resolve: ({ state, source, targets, controller }) => {
        if (targets[0]) askYesNo(state, controller, "Boggart Shenanigans : infliger 1 blessure ?", "maybeShen", { target: targets[0], source: source?.iid });
      },
    },
  ],
});
defineChoice("maybeShen", (db, state, _p, answer, data) => {
  if (answer.yes) dealDamage(state, db, state.cards[data.source as string] ?? null, data.target as Target, 1);
});

ownCard("Cauldron of Souls", {
  activated: [
    {
      label: "{T} : les créatures choisies gagnent la persistance",
      cost: { tap: true },
      resolve: ({ db, state, controller }) => {
        const ids = allCreatures(db, state).map((c) => c.iid);
        choose(state, controller, "Cauldron of Souls : quelles créatures gagnent la persistance ?", ids, 0, ids.length, "maybeSouls");
      },
    },
  ],
});
defineChoice("maybeSouls", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) grantUntilEndOfTurn(state, iid, "PersistGranted");
});

ownCard("Cavalier of Flame", {
  triggered: [
    {
      label: "Arrive : défausse autant de cartes que tu veux, puis pioche autant",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        const hand = [...state.players[controller].hand];
        choose(state, controller, "Cavalier of Flame : défausse autant de cartes que tu veux.", hand, 0, hand.length, "maybeLoot");
      },
    },
    {
      label: "Meurt : X blessures à chaque adversaire et ses planeswalkers (X = terrains dans ton cimetière)",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        const x = state.players[controller].graveyard.filter((i) => isLand(cardData(db, state.cards[i]))).length;
        for (const p of state.players) {
          if (p.lost || !isOpponent(state, controller, p.id)) continue;
          dealDamage(state, db, source ?? null, { kind: "player", player: p.id }, x);
          for (const c of battlefieldOf(state, p.id).filter((i) => isPlaneswalker(cardData(db, i)))) dealDamage(state, db, source ?? null, { kind: "card", iid: c.iid }, x);
        }
      },
    },
  ],
  activated: [
    {
      label: "{1}{R} : tes créatures +1/+0 et célérité",
      cost: { mana: "{1}{R}" },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          pump(state, c.iid, 1, 0);
          grantUntilEndOfTurn(state, c.iid, "Haste");
        }
      },
    },
  ],
});
defineChoice("maybeLoot", (_db, state, player, answer) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of chosen) moveCard(state, i, "graveyard");
  if (chosen.length) drawCards(state, player, chosen.length);
});

card("Cavalier of Night", {
  triggered: [
    {
      label: "Arrive : tu peux sacrifier une autre créature ; puis détruis une créature adverse",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source, controller }) => {
        const ids = creaturesOf(db, state, controller).filter((c) => c.iid !== source?.iid).map((c) => c.iid);
        choose(state, controller, "Cavalier of Night : sacrifier une autre créature ? (aucune = non)", ids, 0, 1, "maybeNightSac", { src: source?.iid });
      },
    },
    {
      label: "Meurt : ramener une créature de valeur 3 ou moins de ton cimetière",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature de valeur 3 ou moins", where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) && cardData(db, state.cards[iid]).cmc <= 3 }],
      resolve: ({ db, state, targets, controller }) => void reanimate(db, state, targetCard(targets[0]), controller),
    },
  ],
});
defineChoice("maybeNightSac", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || !alive(state, iid)) return;
  sacrifice(state, iid);
  state.triggers.push(keywordTrigger(state, "maybeNight", player, "Cavalier of Night : détruire une créature adverse", { kind: "etb" }, data.src as string));
});
defineKeywordAbility("maybeNight", {
  label: "Cavalier of Night",
  event: "etb",
  condition: () => false,
  targets: [{ kind: "creatureOpponent", label: "Cible : une créature adverse" }],
  resolve: ({ db, state, targets }) => {
    const t = targetCard(targets[0]);
    if (t) destroy(state, db, t);
  },
});

ownCard("Eirdu, Carrier of Dawn // Isilu, Carrier of Twilight", {
  statics: [
    {
      label: "Tes sorts de créature ont la convocation",
      appliesTo: (db, _s, me, o) => o.zone === "hand" && o.owner === me.controller && isCreature(cardData(db, o)),
      activated: [convoke],
    },
  ],
  triggered: [
    {
      label: "Première phase principale : payer {B} pour transformer",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source, controller }) => {
        if (source?.zone === "battlefield") askYesNo(state, controller, "Payer {B} pour transformer Eirdu ?", "maybeFlip", { iid: source.iid, cost: "{B}" });
      },
    },
  ],
});
card("Isilu, Carrier of Twilight", {
  statics: [{ label: "Tes autres créatures non-jeton ont la persistance", appliesTo: (db, _s, me, o) => mine(me, o) && o.iid !== me.iid && !o.isToken && creature(db, o), keywords: ["PersistGranted"] }],
  triggered: [
    {
      label: "Première phase principale : payer {W} pour transformer",
      event: "mainPhase",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source, controller }) => {
        if (source?.zone === "battlefield") askYesNo(state, controller, "Payer {W} pour transformer Isilu ?", "maybeFlip", { iid: source.iid, cost: "{W}" });
      },
    },
  ],
});
defineChoice("maybeFlip", (db, state, player, answer, data) => {
  const inst = alive(state, data.iid as string);
  if (!inst || !answer.yes || !autoPay(db, state, player, data.cost as string)) return;
  inst.transformed = !inst.transformed;
  log(state, `${playerName(state, player)} transforme ${inst.name}.`);
});

card("Evercoat Ursine", {
  triggered: [
    {
      label: "Arrive : repaire 3, puis repaire 3",
      event: "etb",
      condition: self,
      resolve: ({ state, source, controller }) => mayHide(state, controller, source?.iid, 2),
    },
    {
      label: "Blessures de combat à un joueur : jouer une carte exilée sans payer",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, source, controller }) => {
        const ids = (source?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile");
        choose(state, controller, "Evercoat Ursine : quelle carte exilée jouer sans payer ? (aucune = non)", ids, 0, 1, "maybeHidden");
      },
    },
  ],
});
function mayHide(state: GameState, player: number, src: string | undefined, times: number) {
  const top = state.players[player].library.slice(0, 3);
  if (top.length && times > 0) choose(state, player, "Repaire 3 : quelle carte exiler face cachée ? (les autres vont au-dessous au hasard)", top, 1, 1, "maybeHide", { top, src, times });
}
defineChoice("maybeHide", (_db, state, player, answer, data) => {
  const top = data.top as string[];
  const chosen = answer.iids?.[0];
  if (chosen && state.cards[chosen]?.zone === "library") {
    moveCard(state, chosen, "exile");
    const src = state.cards[data.src as string];
    if (src) (src.linked ??= []).push(chosen);
  }
  const rest = top.filter((i) => i !== chosen && state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
  mayHide(state, player, data.src as string, (data.times as number) - 1);
});
defineChoice("maybeHidden", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) choiceHandler("hideawayPlay")?.(db, state, player, { yes: true }, { iid });
});

card("Faces of the Past", {
  triggered: [
    {
      label: "Une créature meurt : engager ou dégager les créatures de même type",
      event: "dies",
      condition: (db, _s, _me, e) => !!e.snapshot && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller, event }) => {
        if (event.snapshot) ask(state, { kind: "chooseMode", player: controller, prompt: `Faces of the Past (${event.snapshot.name}) : quel effet ?`, modes: ["Engager les créatures dégagées du même type", "Dégager les créatures engagées du même type"], key: "maybeFaces", data: { dead: event.snapshot } });
      },
    },
  ],
});
defineChoice("maybeFaces", (db, state, _p, answer, data) => {
  const dead = data.dead as CardInstance;
  const types = subtypes(cardData(db, dead));
  const all = hasKeyword(db, state, dead, "Changeling");
  const tap = (answer.mode ?? 0) === 0;
  for (const c of allCreatures(db, state)) if ((all && subtypes(cardData(db, c)).length > 0) || types.some((t) => hasCreatureType(db, state, c, t))) c.tapped = tap;
});

card("Fastbond", {
  triggered: [
    {
      label: "Terrain joué (pas le premier du tour) : 1 blessure",
      event: "landPlayed",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].landsPlayed > 1,
      resolve: ({ db, state, source, controller }) => dealDamage(state, db, source ?? null, { kind: "player", player: controller }, 1),
    },
  ],
}); // « autant de terrains que tu veux » : game/lands.ts (landLimit)

card("Fervor", { statics: [haveHaste] });

ownCard("Fulminator Mage", {
  activated: [
    {
      label: "Sacrifier : détruire un terrain non-base",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "land", label: "Cible : un terrain non-base", where: (state, db, iid) => !cardData(db, state.cards[iid]).typeLine.includes("Basic") }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

card("Glarewielder", {
  spell: { targets: [], summary: "Évocation {1}{R}.", alt: [{ key: "evoke", label: "Évocation {1}{R}", cost: "{1}{R}", targets: [] }], resolve: () => undefined },
  triggered: [
    { label: "Évoquée : sacrifiée", event: "etb", condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "evoke", resolve: ({ state, source }) => { if (source?.zone === "battlefield") sacrifice(state, source.iid); } },
    {
      label: "Arrive : jusqu'à deux créatures ne peuvent pas bloquer ce tour-ci",
      event: "etb",
      condition: self,
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Glarewielder : quelles créatures ne peuvent pas bloquer ? (jusqu'à deux)", max: 2 },
      resolve: viaChoice("maybeNoBlock"),
    },
  ],
});
defineChoice("maybeNoBlock", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (alive(state, i)) grantUntilEndOfTurn(state, i, "CantBlock");
});

ownCard("Goro-Goro, Disciple of Ryusei", {
  activated: [
    { label: "{R} : tes créatures ont la célérité", cost: { mana: "{R}" }, resolve: ({ db, state, controller }) => { for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Haste"); } },
    {
      label: "{3}{R}{R} : un Esprit Dragon 5/5 volant (si une créature modifiée attaque)",
      cost: { mana: "{3}{R}{R}" },
      restriction: (_db, state, inst) => {
        const modified = (c: CardInstance) => Object.values(c.counters).some((n) => n > 0) || state.battlefield.some((i) => state.cards[i].attachedTo === c.iid && state.cards[i].controller === c.controller);
        return state.combat?.attacks.some((a) => state.cards[a.attacker]?.controller === inst.controller && modified(state.cards[a.attacker])) ? null : "Il faut contrôler une créature modifiée qui attaque.";
      },
      resolve: ({ state, controller }) => void make(state, controller, DRAGON_SPIRIT),
    },
  ],
});

card("Grave Sifter", {
  triggered: [{ label: "Arrive : chaque joueur choisit un type et reprend ces cartes en main", event: "etb", condition: self, resolve: ({ db, state, controller }) => mayWake(db, state, state.players.filter((p) => !p.lost).map((p) => (controller + p.id) % state.players.length).sort((a, b) => a - b)) }],
});
function mayWake(db: CardDb, state: GameState, players: number[]) {
  const [player, ...rest] = players;
  if (player === undefined) return;
  const types = [...new Set(state.players[player].graveyard.flatMap((i) => (/Creature|Kindred/.test(cardData(db, state.cards[i]).typeLine) ? subtypes(cardData(db, state.cards[i])) : [])))];
  if (!types.length) return mayWake(db, state, rest);
  ask(state, { kind: "chooseMode", player, prompt: "Grave Sifter : choisis un type de créature.", modes: types, key: "maybeSifterType", data: { types, rest } });
}
defineChoice("maybeSifterType", (db, state, player, answer, data) => {
  const type = (data.types as string[])[answer.mode ?? 0];
  const ids = state.players[player].graveyard.filter((i) => hasCreatureType(db, state, state.cards[i], type));
  choose(state, player, `Grave Sifter : quelles cartes ${type} reprendre en main ?`, ids, 0, ids.length, "maybeSifter", { rest: data.rest });
});
defineChoice("maybeSifter", (db, state, _p, answer, data) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
  mayWake(db, state, data.rest as number[]);
});

card("Havoc Eater", {
  triggered: [
    {
      label: "Arrive : provoquer une créature par adversaire, marqueurs égaux à leur force totale",
      event: "etb",
      condition: self,
      resolve: ({ db, state, source, controller }) => mayHavoc(db, state, controller, source?.iid, state.players.filter((p) => !p.lost && isOpponent(state, controller, p.id)).map((p) => p.id), 0),
    },
  ],
});
function mayHavoc(db: CardDb, state: GameState, player: number, src: string | undefined, foes: number[], total: number) {
  const [foe, ...rest] = foes;
  if (foe === undefined) {
    if (alive(state, src) && total > 0) addCounters(state, src!, "+1/+1", total);
    return;
  }
  const ids = creaturesOf(db, state, foe).map((c) => c.iid);
  if (!ids.length) return mayHavoc(db, state, player, src, rest, total);
  choose(state, player, `Havoc Eater : quelle créature de ${playerName(state, foe)} provoquer ? (aucune = non)`, ids, 0, 1, "maybeHavoc", { src, rest, total });
}
defineChoice("maybeHavoc", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  let total = data.total as number;
  if (c) {
    c.goadedBy = player;
    total += Math.max(0, power(db, state, c));
  }
  mayHavoc(db, state, player, data.src as string, data.rest as number[], total);
});

card("Hazoret's Monument", {
  costReductions: [{ label: "Créatures rouges : {1} de moins", amount: (db, _s, me, s) => (s.controller === me.controller && isCreature(cardData(db, s)) && cardData(db, s).colors.includes("R" as never) ? 1 : 0) }],
  triggered: [
    {
      label: "Tu lances un sort de créature : tu peux défausser pour piocher",
      event: "cast",
      condition: (db, state, me, e) => !!e.iid && e.player === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller }) => choose(state, controller, "Hazoret's Monument : défausser une carte pour piocher ? (aucune = non)", [...state.players[controller].hand], 0, 1, "maybeLoot"),
    },
  ],
});

card("Industrial Advancement", {
  triggered: [
    {
      label: "Étape de fin : sacrifier une créature pour en chercher une dans le dessus",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => choose(state, controller, "Industrial Advancement : sacrifier une créature ? (aucune = non)", creaturesOf(db, state, controller).map((c) => c.iid), 0, 1, "maybeAdvSac"),
    },
  ],
});
defineChoice("maybeAdvSac", (db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  const n = cardData(db, c).cmc;
  sacrifice(state, c.iid);
  const top = state.players[player].library.slice(0, n);
  if (!top.length) return;
  const ok = top.filter((i) => isCreature(cardData(db, state.cards[i])));
  if (!ok.length) return bottomRandom(state, top);
  choose(state, player, `Dessus : ${top.map((i) => state.cards[i].name).join(", ")}. Quelle créature mettre en jeu ?`, ok, 0, 1, "maybeAdvPut", { top });
});
defineChoice("maybeAdvPut", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "library") putOnto(db, state, iid, player);
  bottomRandom(state, (data.top as string[]).filter((i) => i !== iid));
});
function bottomRandom(state: GameState, ids: string[]) {
  const rest = ids.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
}

card("Life Finds a Way", {
  triggered: [
    {
      label: "Une créature non-jeton de force 4+ arrive : peupler",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return mine(me, c) && !c!.isToken && creature(db, c!) && power(db, state, c!) >= 4;
      },
      resolve: ({ db, state, controller }) => choose(state, controller, "Peupler : quel jeton de créature copier ?", creaturesOf(db, state, controller).filter((c) => c.isToken).map((c) => c.iid), 1, 1, "maybePopulate"),
    },
  ],
});
defineChoice("maybePopulate", (db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (c) copyTokens(db, state, player, c, 1);
});

card("Lifeline", {
  triggered: [
    {
      label: "Une créature meurt (s'il en reste une autre) : elle revient à la prochaine étape de fin",
      event: "dies",
      condition: (db, state, _me, e) => !!e.snapshot && !e.snapshot.isToken && isCreature(cardData(db, e.snapshot)) && allCreatures(db, state).some((c) => c.iid !== e.iid),
      resolve: ({ state, controller, event }) => delay(state, "maybeLifeline", controller, { iid: event.iid }),
    },
  ],
});
defineChoice("maybeLifeline", (db, state, _p, _a, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone === "graveyard") putOnto(db, state, c.iid, c.owner);
});

card("Luminous Broodmoth", {
  triggered: [
    {
      label: "Une de tes créatures sans le vol meurt : elle revient avec un marqueur vol",
      event: "dies",
      condition: (db, state, me, e) => !!e.snapshot && !e.snapshot.isToken && e.iid !== me.iid && e.snapshot.controller === me.controller && isCreature(cardData(db, e.snapshot)) && !hasKeyword(db, state, { ...e.snapshot, zone: "battlefield" }, "Flying"),
      resolve: ({ db, state, event }) => {
        const c = state.cards[event.iid!];
        if (c?.zone !== "graveyard") return;
        putOnto(db, state, c.iid, c.owner);
        addCounters(state, c.iid, "flying", 1);
      },
    },
  ],
});

card("Molten Echoes", {
  etb: { chooseType: true },
  triggered: [
    {
      label: "Une créature non-jeton du type choisi arrive : jeton copie avec célérité, exilé à la fin",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return mine(me, c) && !c!.isToken && creature(db, c!) && chosenTypeOf(db, state, me, c!);
      },
      resolve: ({ db, state, controller, event }) => {
        const c = alive(state, event.iid);
        if (!c) return;
        const ids = copyTokens(db, state, controller, c, 1);
        for (const i of ids) grantUntilEndOfTurn(state, i, "Haste");
        delay(state, "maybeExileTokens", controller, { iids: ids });
      },
    },
  ],
});
defineChoice("maybeExileTokens", (_db, state, _p, _a, data) => {
  for (const i of data.iids as string[]) if (alive(state, i)) moveCard(state, i, "exile");
});

card("Morselhoarder", {
  etb: { withCounters: { "-1/-1": 2 } },
  activated: manaOfColors("Retirer un marqueur -1/-1", { removeCounters: { kind: "-1/-1", n: 1 } }),
});

card("Muldrotha, the Gravetide", {}); // jouer depuis le cimetière : game/costs.ts (muldrothaType)

card("Nyx Lotus", {
  etb: { tapped: true },
  activated: COLORS.map((c, i): ActivatedAbility => ({
    label: `{T} : mana ${COLOR_NAMES[i].toLowerCase()} égal à ta dévotion`,
    cost: { tap: true },
    isMana: true,
    resolve: ({ db, state, controller }) => {
      const n = battlefieldOf(state, controller).reduce((sum, x) => sum + ((cardData(db, x).manaCost.split(" // ")[0].match(/\{[^}]*\}/g) ?? []).filter((s) => s.includes(c)).length), 0);
      state.players[controller].manaPool[c] += n;
    },
  })),
});

card("Ojer Axonil, Deepest Might // Temple of Power", {
  // Le minimum de blessures hors combat : ops.ts (modifyDamage).
  triggered: [
    {
      label: "Meurt : revient engagé et transformé (Temple of Power)",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, source }) => {
        const c = source && state.cards[source.iid];
        if (!c || c.zone !== "graveyard") return;
        moveCard(state, c.iid, "battlefield");
        c.transformed = true;
        c.tapped = true;
        applyEtbRules(db, state, c.iid, 0, true);
      },
    },
  ],
});
ownCard("Temple of Power", {
  activated: [
    { label: "{T} : ajouter {R}", cost: { tap: true }, isMana: true, resolve: ({ state, controller }) => void state.players[controller].manaPool.R++ },
    {
      label: "{2}{R}, {T} : transformer (4 blessures hors combat de sources rouges ce tour-ci)",
      cost: { mana: "{2}{R}", tap: true },
      sorcery: true,
      restriction: (_db, state, inst) => {
        const r = state.players[inst.controller].redNoncombat;
        return r?.turn === state.turn && r.n >= 4 ? null : "Il faut que tes sources rouges aient infligé 4 blessures hors combat ce tour-ci.";
      },
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") source.transformed = false;
      },
    },
  ],
});

card("Paleoloth", {
  triggered: [
    {
      label: "Une autre créature de force 5+ arrive : tu peux reprendre une créature du cimetière",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return mine(me, c) && c!.iid !== me.iid && creature(db, c!) && power(db, state, c!) >= 5;
      },
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte de créature de ton cimetière", where: (s, d, iid) => isCreature(cardData(d, s.cards[iid])) }, prompt: "Paleoloth : reprendre quelle créature en main ? (aucune = non)", max: 1 },
      resolve: viaChoice("maybeRegrow"),
    },
  ],
});
defineChoice("maybeRegrow", (_db, state, _p, answer) => {
  for (const i of answer.iids ?? []) if (state.cards[i]?.zone === "graveyard") moveCard(state, i, "hand");
});

card("Regal Force", {
  triggered: [{ label: "Arrive : une carte par créature verte que tu contrôles", event: "etb", condition: self, resolve: ({ db, state, controller }) => void drawCards(state, controller, creaturesOf(db, state, controller).filter((c) => cardData(db, c).colors.includes("G" as never)).length) }],
});

card("Relic of Legends", {
  activated: manaOfColors("Engager une créature légendaire dégagée", { tapCreatures: { n: 1, label: "une créature légendaire dégagée", filter: (db, _s, i) => isCreature(cardData(db, i)) && cardData(db, i).typeLine.includes("Legendary") } }),
}); // « {T} : un mana de n'importe quelle couleur » : reconnu par le moteur

card("Renewed Solidarity", {
  etb: { chooseType: true },
  statics: [{ label: "+1/+0 au type choisi", power: 1, appliesTo: (db, state, me, o) => mine(me, o) && creature(db, o) && chosenTypeOf(db, state, me, o) }],
  triggered: [
    {
      label: "Étape de fin : copier chaque jeton du type choisi arrivé ce tour-ci",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => {
        if (!source) return;
        for (const c of creaturesOf(db, state, controller).filter((c) => c.isToken && c.enteredTurn === state.turn && chosenTypeOf(db, state, source, c))) copyTokens(db, state, controller, c, 1);
      },
    },
  ],
});

card("Roil Elemental", {
  triggered: [
    {
      label: "Atterrissage : prendre le contrôle d'une créature tant que tu contrôles cette créature",
      event: "landfall",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller, source }) => choose(state, controller, "Roil Elemental : prendre le contrôle de quelle créature ? (aucune = non)", allCreatures(db, state).filter((c) => c.controller !== controller).map((c) => c.iid), 0, 1, "maybeRoil", { src: source?.iid }),
    },
  ],
});
defineChoice("maybeRoil", (_db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  const me = alive(state, data.src as string);
  if (c && me && me.controller === player) takeControl(state, c, player, me.iid, { whileControlled: true });
});

card("Rotisserie Elemental", {
  triggered: [
    {
      label: "Blessures de combat à un joueur : marqueur brochette, puis sacrifice possible",
      event: "combatDamagePlayer",
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, source, controller }) => {
        if (source?.zone !== "battlefield") return;
        addCounters(state, source.iid, "skewer", 1);
        askYesNo(state, controller, "Sacrifier Rotisserie Elemental pour exiler le dessus de ta bibliothèque ?", "maybeSkewer", { iid: source.iid });
      },
    },
  ],
});
defineChoice("maybeSkewer", (_db, state, player, answer, data) => {
  const c = alive(state, data.iid as string);
  if (!c || !answer.yes) return;
  const x = c.counters.skewer ?? 0;
  sacrifice(state, c.iid);
  for (const i of state.players[player].library.slice(0, x)) {
    moveCard(state, i, "exile");
    state.cards[i].playable = { player, until: state.turn };
  }
});

const viperTrigger = (event: "etb" | "attacks"): TriggeredAbility => ({
  label: "Marqueur flétrissure ; par marqueur, chaque adversaire perd 4 PV, sacrifie ou défausse",
  event,
  condition: self,
  resolve: ({ state, source, controller }) => {
    if (source?.zone !== "battlefield") return;
    addCounters(state, source.iid, "blight", 1);
    const foes = state.players.filter((p) => !p.lost && isOpponent(state, controller, p.id)).map((p) => p.id);
    mayViper(state, Array.from({ length: state.cards[source.iid].counters.blight ?? 0 }, () => foes).flat(), source.iid);
  },
});
function mayViper(state: GameState, queue: number[], src: string): void {
  const [player, ...rest] = queue;
  if (player === undefined) return;
  if (state.players[player].lost) return mayViper(state, rest, src);
  ask(state, { kind: "chooseMode", player, prompt: "Rottenmouth Viper : que fais-tu ?", modes: ["Perdre 4 points de vie", "Sacrifier un permanent non-terrain", "Défausser une carte"], key: "maybeViper", data: { rest, src } });
}
defineChoice("maybeViper", (db, state, player, answer, data) => {
  const rest = data.rest as number[];
  const perms = battlefieldOf(state, player).filter((i) => !isLand(cardData(db, i))).map((i) => i.iid);
  const hand = [...state.players[player].hand];
  if (answer.mode === 1 && perms.length) return choose(state, player, "Sacrifie un permanent non-terrain.", perms, 1, 1, "maybeViperPay", { rest, src: data.src, sac: true });
  if (answer.mode === 2 && hand.length) return choose(state, player, "Défausse une carte.", hand, 1, 1, "maybeViperPay", { rest, src: data.src });
  loseLife(state, player, 4);
  mayViper(state, rest, data.src as string);
});
defineChoice("maybeViperPay", (_db, state, _p, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid) {
    if (data.sac) sacrifice(state, iid);
    else moveCard(state, iid, "graveyard");
  }
  mayViper(state, data.rest as number[], data.src as string);
});
const viperAlt = (n: number): AltCost => ({
  key: `sac${n}`,
  label: `Sacrifier ${n} permanent(s) non-terrain ({1} de moins chacun)`,
  cost: `${5 - n > 0 ? `{${5 - n}}` : ""}{B}`,
  targets: [],
  additional: { label: `${n} permanent(s) non-terrain`, zone: "battlefield", count: n, filter: (db, _s, i) => !isLand(cardData(db, i)) },
});
card("Rottenmouth Viper", {
  spell: { targets: [], summary: "Sacrifices facultatifs qui réduisent le coût.", alt: [1, 2, 3, 4, 5].map(viperAlt), resolve: () => undefined },
  triggered: [viperTrigger("etb"), viperTrigger("attacks")],
});

ownCard("Scavenger Grounds", {
  activated: [
    { label: "{T} : ajouter {C}", cost: { tap: true }, isMana: true, resolve: ({ state, controller }) => void state.players[controller].manaPool.C++ },
    {
      label: "{2}, {T}, sacrifier un Désert : exiler tous les cimetières",
      cost: { mana: "{2}", tap: true, sacrifice: { n: 1, label: "un Désert", filter: (db, _s, i) => cardData(db, i).typeLine.includes("Desert") } },
      resolve: ({ state }) => {
        for (const p of state.players) for (const i of [...p.graveyard]) moveCard(state, i, "exile");
      },
    },
  ],
});

ownCard("Siege-Gang Lieutenant", {
  triggered: [
    {
      label: "Lieutenance : début du combat, deux Gobelins avec la célérité",
      event: "beginCombat",
      condition: (_db, state, me, e) => e.player === me.controller && state.battlefield.some((i) => state.cards[i].isCommander && state.cards[i].owner === me.controller && state.cards[i].controller === me.controller),
      resolve: ({ state, controller }) => {
        for (const i of make(state, controller, GOBLIN, 2)) grantUntilEndOfTurn(state, i, "Haste");
      },
    },
  ],
  activated: [
    {
      label: "{2}, sacrifier un Gobelin : 1 blessure",
      cost: { mana: "{2}", sacrifice: { n: 1, label: "un Gobelin", filter: (db, state, i) => hasCreatureType(db, state, i, "Goblin") } },
      targets: [{ kind: "any", label: "Cible : 1 blessure" }],
      resolve: ({ db, state, source, targets }) => {
        if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 1);
      },
    },
  ],
});

ownCard("Sneak Attack", {
  activated: [
    {
      label: "{R} : mettre une créature de ta main (célérité, sacrifiée à la fin)",
      cost: { mana: "{R}" },
      resolve: ({ db, state, controller }) => choose(state, controller, "Sneak Attack : quelle créature mettre en jeu ?", state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i]))), 0, 1, "maybeSneak"),
    },
  ],
});
defineChoice("maybeSneak", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  putOnto(db, state, iid, player);
  const c = alive(state, iid);
  if (!c) return;
  grantUntilEndOfTurn(state, iid, "Haste");
  delay(state, "maybeSneakSac", player, { iid });
});
defineChoice("maybeSneakSac", (_db, state, player, _a, data) => {
  const c = alive(state, data.iid as string);
  if (c && c.controller === player) sacrifice(state, c.iid);
});

card("Steely Resolve", {
  etb: { chooseType: true },
  statics: [{ label: "Le type choisi a le linceul", keywords: ["Shroud"], appliesTo: (db, state, me, o) => o.zone === "battlefield" && creature(db, o) && chosenTypeOf(db, state, me, o) }],
});

ownCard("Strionic Resonator", {
  activated: [
    {
      label: "{2}, {T} : copier une capacité déclenchée à toi",
      cost: { mana: "{2}", tap: true },
      copiesAbility: true,
      restriction: (_db, state, inst) => (state.stack.some((s) => s.ability && s.data?.event && s.controller === inst.controller) ? null : "Il n'y a aucune capacité déclenchée à toi sur la pile."),
      resolve: ({ state, controller }) => {
        const items = state.stack.filter((s) => s.ability && s.data?.event && s.controller === controller);
        if (items.length) ask(state, { kind: "chooseMode", player: controller, prompt: "Strionic Resonator : quelle capacité copier ?", modes: items.map((s) => s.label), key: "elCopyAbility", data: { ids: items.map((s) => s.id) } });
      },
    },
  ],
});

ownCard("Sundial of the Infinite", {
  activated: [
    {
      label: "{1}, {T} : terminer le tour",
      cost: { mana: "{1}", tap: true },
      restriction: (_db, state, inst) => (isActive(state, inst.controller) ? null : "Seulement pendant ton tour."),
      resolve: ({ db, state }) => {
        for (const s of [...state.stack]) if (s.iid && !s.ability && state.cards[s.iid]?.zone === "stack") moveCard(state, s.iid, "exile");
        state.stack = [];
        state.triggers = [];
        state.combat = null;
        state.passes = 0;
        state.step = "cleanup";
        log(state, "Le tour se termine (Sundial of the Infinite).");
        cleanupDiscards(db, state);
      },
    },
  ],
});

card("Vanquisher's Banner", {
  etb: { chooseType: true },
  statics: [{ label: "+1/+1 au type choisi", power: 1, toughness: 1, appliesTo: (db, state, me, o) => mine(me, o) && creature(db, o) && chosenTypeOf(db, state, me, o) }],
  triggered: [
    {
      label: "Sort de créature du type choisi : pioche",
      event: "cast",
      condition: (db, state, me, e) => !!e.iid && e.player === me.controller && isCreature(cardData(db, state.cards[e.iid])) && chosenTypeOf(db, state, me, state.cards[e.iid]),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

card("Vigor", {
  // La prévention des blessures : ops.ts (dealDamage).
  triggered: [
    {
      label: "Mis au cimetière : mélangé dans la bibliothèque",
      event: "toGraveyard",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source }) => {
        const c = source && state.cards[source.iid];
        if (!c || c.zone !== "graveyard") return;
        moveCard(state, c.iid, "library");
        shuffle(state, state.players[c.owner].library);
      },
    },
  ],
});

const voiceToken: TriggeredAbility["resolve"] = ({ state, controller }) => void make(state, controller, VOICE);
card("Voice of Resurgence", {
  triggered: [
    { label: "Un adversaire lance un sort pendant ton tour : un jeton Élémental", event: "cast", condition: (_db, state, me, e) => e.player !== undefined && isActive(state, me.controller) && isOpponent(state, me.controller, e.player), resolve: voiceToken },
    { label: "Meurt : un jeton Élémental", event: "dies", fromGraveyard: true, condition: self, resolve: voiceToken },
  ],
});

card("Dawn-Blessed Pennant", {
  triggered: [
    {
      label: "Arrive : choisir un type",
      event: "etb",
      condition: self,
      resolve: ({ state, source, controller }) => {
        if (source) ask(state, { kind: "chooseMode", player: controller, prompt: "Dawn-Blessed Pennant : quel type ?", modes: PENNANT, key: "maybePennant", data: { iid: source.iid } });
      },
    },
    {
      label: "Un permanent du type choisi arrive : 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return mine(me, c) && c!.iid !== me.iid && chosenTypeOf(db, state, me, c!);
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
  activated: [
    {
      label: "{2}, {T}, sacrifier : reprendre une carte du type choisi",
      cost: { mana: "{2}", tap: true, sacrificeSelf: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte du type choisi", where: (state, db, iid, src) => !!src && !!state.cards[src]?.chosenType && hasCreatureType(db, state, state.cards[iid], state.cards[src].chosenType!) }],
      resolve: ({ state, targets }) => {
        const t = targetCard(targets[0]);
        if (t && state.cards[t]?.zone === "graveyard") moveCard(state, t, "hand");
      },
    },
  ],
});
const PENNANT = ["Elemental", "Elf", "Faerie", "Giant", "Goblin", "Kithkin", "Merfolk", "Treefolk"];
defineChoice("maybePennant", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c) c.chosenType = PENNANT[answer.mode ?? 0];
});

// ───────────────────────── Sorts ─────────────────────────

const yours = [{ kind: "creatureYouControl" as const, label: "Cible : une créature que tu contrôles" }];
spell("Cloudshift", {
  targets: yours,
  summary: "Exile une de tes créatures puis la ramène sous ton contrôle.",
  resolve: ({ db, state, targets, controller }) => {
    const t = targetCard(targets[0]);
    if (t) flicker(db, state, [t], controller);
  },
});
spell("Ephemerate", {
  targets: yours,
  summary: "Exile et ramène ta créature. Rebond.",
  resolve: ({ db, state, targets, item }) => {
    const t = targetCard(targets[0]);
    if (t) flicker(db, state, [t]);
    const c = item.iid ? state.cards[item.iid] : undefined;
    if (c && c.castFrom === "hand" && !item.copy) {
      moveCard(state, c.iid, "exile");
      state.cards[c.iid].rebound = item.controller; // relancé à l'entretien (voir events.ts et alela.ts)
    }
  },
});
spell("Ghostway", {
  targets: [],
  summary: "Exile tes créatures jusqu'à la prochaine étape de fin.",
  resolve: ({ db, state, controller }) => exileUntilEnd(state, controller, creaturesOf(db, state, controller).map((c) => c.iid)),
});

/** Révèle les N du dessus ; jusqu'à `max` cartes du type voulu en main, le reste au cimetière. */
function mayReveal(db: CardDb, state: GameState, player: number, n: number, max: number, ok: (c: Card) => boolean, name: string, spawn = false) {
  const top = state.players[player].library.slice(0, n);
  log(state, `${name} révèle : ${top.map((i) => state.cards[i].name).join(", ") || "rien"}.`);
  const options = top.filter((i) => ok(cardData(db, state.cards[i])));
  if (!options.length) return choiceHandler("maybeReveal")!(db, state, player, { iids: [] }, { top, spawn });
  choose(state, player, `${name} : quelle(s) carte(s) mettre en main ? (le reste va au cimetière)`, options, 0, max, "maybeReveal", { top, spawn });
}
defineChoice("maybeReveal", (_db, state, player, answer, data) => {
  for (const i of data.top as string[]) if (state.cards[i]?.zone === "library") moveCard(state, i, (answer.iids ?? []).includes(i) ? "hand" : "graveyard");
  if (data.spawn) make(state, player, SPAWN);
});
spell("Commune with the Gods", { targets: [], summary: "Une créature ou un enchantement parmi les cinq du dessus.", resolve: ({ db, state, controller }) => mayReveal(db, state, controller, 5, 1, (c) => isCreature(c) || isEnchantment(c), "Commune with the Gods") });
spell("Gather the Pack", {
  targets: [],
  summary: "Une créature (deux avec la maîtrise des sorts) parmi les cinq du dessus.",
  resolve: ({ db, state, controller }) => {
    const spells = state.players[controller].graveyard.filter((i) => /Instant|Sorcery/.test(cardData(db, state.cards[i]).typeLine)).length;
    mayReveal(db, state, controller, 5, spells >= 2 ? 2 : 1, isCreature, "Gather the Pack");
  },
});
spell("Malevolent Rumble", { targets: [], summary: "Un permanent parmi les quatre du dessus ; un Rejeton eldrazi.", resolve: ({ db, state, controller }) => mayReveal(db, state, controller, 4, 1, (c) => isPermanentCard(c) && !isInstant(c), "Malevolent Rumble", true) });

spell("Energy Tap", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une de tes créatures dégagées", where: (state, _db, iid) => !state.cards[iid].tapped }],
  summary: "Engage ta créature : {C} égal à sa valeur de mana.",
  resolve: ({ db, state, targets, controller }) => {
    const c = alive(state, targetCard(targets[0]));
    if (!c || c.tapped) return;
    c.tapped = true;
    state.players[controller].manaPool.C += cardData(db, c).cmc;
  },
});

const sacrificeCreature = { label: "une créature à sacrifier", zone: "battlefield" as const, filter: (db: CardDb, _s: GameState, i: CardInstance) => isCreature(cardData(db, i)) };
spell("Life's Legacy", {
  targets: [],
  additional: sacrificeCreature,
  summary: "Sacrifie une créature ; pioche autant que sa force.",
  resolve: ({ state, controller, item }) => void drawCards(state, controller, Math.max(0, (item.data?.costPower as number[] | undefined)?.[0] ?? 0)),
});
spell("Metamorphosis", {
  targets: [],
  additional: sacrificeCreature,
  summary: "Sacrifie une créature ; X mana d'une couleur pour des créatures (X = 1 + sa valeur de mana).",
  resolve: ({ state, controller, item }) => {
    const n = 1 + ((item.data?.costMv as number[] | undefined)?.[0] ?? 0);
    ask(state, { kind: "chooseMode", player: controller, prompt: `Metamorphosis : ${n} mana de quelle couleur ?`, modes: COLOR_NAMES, key: "maybeMorph", data: { n } });
  },
});
defineChoice("maybeMorph", (_db, state, player, answer, data) => {
  state.players[player].restricted.push({ color: COLORS[answer.mode ?? 4], n: data.n as number, only: "creature" });
});

card("Defend the Rider", {
  spell: modalSpell({
    cost: "{G}",
    pick: 1,
    instant: true,
    summary: "Protéger un permanent, ou créer un Pilote.",
    modes: [
      {
        name: "Défense talismanique et indestructible",
        targets: [{ kind: "permanentYouControl", label: "Cible : un permanent que tu contrôles" }],
        run: ({ state }, targets) => {
          const t = targetCard(targets[0]);
          if (alive(state, t)) grantUntilEndOfTurn(state, t!, "Hexproof", "Indestructible");
        },
      },
      { name: "Un jeton Pilote 1/1", targets: [], run: ({ state, controller }) => void make(state, controller, PILOT) },
    ],
  }),
});
