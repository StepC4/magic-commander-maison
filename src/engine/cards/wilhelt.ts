// Cartes du deck « Wilhelt, the Rotcleaver » (Zombies, bracket 3, Archidekt).
// Règles ajoutées au moteur : décomposition (decayed, game/combat.ts + turns.ts), Rooftop Storm (game/costs.ts),
// White Lotus Tile (game/lands.ts), marqueurs de la source sacrifiée gardés (game/abilities.ts, data.selfCounters).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isCreature, power as powerOf } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump } from "../effects.ts";
import { ANY_ITEM, targetedItem } from "./lib/stack.ts";
import { applyEtbRules, askYesNo, counterItem } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, log, loseLife, mill, moveCard, opponents, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { alive, choose, createTreasures, creaturesOf, make, self, spell, targetCard } from "./lib/base.ts";
import { manifest } from "./lib/facedown.ts";
import { filterMana, karoo } from "./lib/lands.ts";
import { surveil } from "./lib/library.ts";
import { modalSpell } from "./lib/common.ts";
import { copyTokens } from "./lib/actions.ts";
import { reanimate } from "./lib/zones.ts";
import { emitReflexive, reflexiveTrigger, viaChoice } from "./lib/abilityTargets.ts";

const ZOMBIE = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"]);
const DECAYED = tokenDef("Zombie", "Token Creature — Zombie", 2, 2, ["B"], ["Decayed"], "This token can't block.");
const ARMY = tokenDef("Zombie Army", "Token Creature — Zombie Army", 0, 0, ["B"]);

const isZombie = (db: CardDb, state: GameState, i: CardInstance | undefined) => !!i && hasCreatureType(db, state, i, "Zombie");
const creature = (db: CardDb, i: CardInstance | undefined) => !!i && isCreature(cardData(db, i));
const zombies = (db: CardDb, state: GameState, p: number) => creaturesOf(db, state, p).filter((i) => isZombie(db, state, i));
const myZombies = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.controller === me.controller && o.zone === "battlefield" && creature(db, o) && isZombie(db, state, o);
const others = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.iid !== me.iid && myZombies(db, state, me, o);
const zombieToken = (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.isToken && myZombies(db, state, me, o);

/** Amasser des Zombies N. */
function amassZombies(db: CardDb, state: GameState, player: number, n: number) {
  let army = battlefieldOf(state, player).find((i) => creature(db, i) && hasCreatureType(db, state, i, "Army"));
  if (!army) army = state.cards[createToken(state, player, ARMY, 1)[0]];
  else if (!isZombie(db, state, army)) army.grants.push("Zombie");
  addCounters(state, army.iid, "+1/+1", n);
  log(state, `${playerName(state, player)} amasse des Zombies ${n}.`);
}

/** Mort d'un Zombie : `which` dit lesquels comptent (« cette créature ou un autre Zombie »). */
const onZombieDeath =
  (opts: { self: boolean; yours: boolean; nontoken?: boolean }): TriggeredAbility["condition"] =>
  (db, state, me, e) => {
    const dead = e.snapshot;
    if (!dead || (me.zone !== "battlefield" && e.iid !== me.iid)) return false;
    if (e.iid === me.iid) return opts.self;
    return (!opts.yours || dead.controller === me.controller) && creature(db, dead) && isZombie(db, state, dead) && (!opts.nontoken || !dead.isToken);
  };

/** Arrivée d'une créature avec l'exploitation : le joueur peut sacrifier une créature, puis `then`. */
const exploit = (name: string, key: string): TriggeredAbility => ({
  label: "Exploitation : tu peux sacrifier une créature",
  event: "etb",
  condition: self,
  resolve: ({ db, state, controller, source }) =>
    choose(state, controller, `${name} : exploiter quelle créature ? (aucune = non)`, creaturesOf(db, state, controller).map((i) => i.iid), 0, 1, key, { source: source?.iid }),
});
/** Exploitation faite : la capacité « quand cette créature exploite une créature » (réflexive) se déclenche et choisit ses cibles. */
const exploited = (key: string) =>
  defineChoice(key, (_db, state, _player, answer, data) => {
    const c = alive(state, answer.iids?.[0]);
    if (!c) return;
    sacrifice(state, c.iid);
    emitReflexive(state, data.source as string, key);
  });

// ───────────────────────── Commandant ─────────────────────────

defineCard("Wilhelt, the Rotcleaver", {
  complete: true,
  triggered: [
    {
      label: "Un autre Zombie sans décomposition meurt : un jeton Zombie 2/2 avec la décomposition",
      event: "dies",
      condition: (db, state, me, e) => e.iid !== me.iid && me.zone === "battlefield" && !!e.snapshot && e.snapshot.controller === me.controller && creature(db, e.snapshot) && isZombie(db, state, e.snapshot) && !hasKeyword(db, state, e.snapshot, "Decayed"),
      resolve: ({ state, controller }) => void make(state, controller, DECAYED),
    },
    {
      label: "Ton étape de fin : tu peux sacrifier un Zombie pour piocher",
      event: "endStep",
      condition: (db, state, me, e) => e.player === me.controller && zombies(db, state, me.controller).length > 0,
      resolve: ({ db, state, controller }) => choose(state, controller, "Wilhelt : sacrifier un Zombie pour piocher une carte ?", zombies(db, state, controller).map((i) => i.iid), 0, 1, "wilWilhelt"),
    },
  ],
});
defineChoice("wilWilhelt", (_db, state, player, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  sacrifice(state, c.iid);
  drawCards(state, player, 1);
});

// ───────────────────────── Seigneurs ─────────────────────────
// Cemetery Reaper, Diregraf Captain et Lord of the Undead : le bonus est lu par le compilateur.

defineCard("Bladestitched Skaab", { complete: true, statics: [{ label: "Les autres Zombies ont +1/+0", power: 1, appliesTo: others }] });
defineCard("Death Baron", {
  complete: true,
  statics: [
    {
      label: "Squelettes et autres Zombies : +1/+1 et contact mortel",
      power: 1,
      toughness: 1,
      keywords: ["Deathtouch"],
      appliesTo: (db, state, me, o) => o.controller === me.controller && o.zone === "battlefield" && creature(db, o) && (hasCreatureType(db, state, o, "Skeleton") || (o.iid !== me.iid && isZombie(db, state, o))),
    },
  ],
});
defineCard("Lord of the Accursed", {
  complete: true,
  statics: [{ label: "Les autres Zombies ont +1/+1", power: 1, toughness: 1, appliesTo: others }],
  activated: [
    {
      label: "{1}{B}, {T} : tous les Zombies ont la menace",
      cost: { mana: "{1}{B}", tap: true },
      resolve: ({ db, state }) => {
        for (const iid of state.battlefield) if (creature(db, state.cards[iid]) && isZombie(db, state, state.cards[iid])) grantUntilEndOfTurn(state, iid, "Menace");
      },
    },
  ],
});
defineCard("Cemetery Reaper", {
  complete: true,
  activated: [
    {
      label: "{2}{B}, {T} : exiler une carte de créature d'un cimetière, créer un Zombie 2/2",
      cost: { mana: "{2}{B}", tap: true },
      targets: [{ kind: "graveyardCard", label: "Cible : une carte de créature d'un cimetière", where: (state, db, iid) => creature(db, state.cards[iid]) }],
      resolve: ({ state, controller, targets }) => {
        const c = state.cards[targetCard(targets[0]) ?? ""];
        if (c?.zone !== "graveyard") return;
        moveCard(state, c.iid, "exile");
        make(state, controller, ZOMBIE);
      },
    },
  ],
});
defineCard("Lord of the Undead", {
  complete: true,
  activated: [
    {
      label: "{1}{B}, {T} : reprendre une carte Zombie de ton cimetière",
      cost: { mana: "{1}{B}", tap: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte Zombie de ton cimetière", where: (state, db, iid) => isZombie(db, state, state.cards[iid]) }],
      resolve: ({ state, targets }) => {
        const c = state.cards[targetCard(targets[0]) ?? ""];
        if (c?.zone === "graveyard") moveCard(state, c.iid, "hand");
      },
    },
  ],
});
defineCard("Diregraf Captain", {
  complete: true,
  triggered: [
    {
      label: "Un autre Zombie à toi meurt : un adversaire ciblé perd 1 PV",
      event: "dies",
      condition: onZombieDeath({ self: false, yours: true }),
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ state, targets }) => {
        if (targets[0]?.kind === "player") loseLife(state, targets[0].player, 1);
      },
    },
  ],
});
defineCard("Gleaming Overseer", {
  complete: true,
  statics: [{ label: "Tes jetons Zombie ont la défense talismanique et la menace", keywords: ["Hexproof", "Menace"], appliesTo: zombieToken }],
  triggered: [{ label: "Arrive : amasser des Zombies 1", event: "etb", condition: self, resolve: ({ db, state, controller }) => amassZombies(db, state, controller, 1) }],
});
defineCard("Vizier of the Scorpion", {
  complete: true,
  statics: [{ label: "Tes jetons Zombie ont le contact mortel", keywords: ["Deathtouch"], appliesTo: zombieToken }],
  triggered: [{ label: "Arrive : amasser des Zombies 1", event: "etb", condition: self, resolve: ({ db, state, controller }) => amassZombies(db, state, controller, 1) }],
});
defineCard("Hordewing Skaab", {
  complete: true,
  statics: [{ label: "Les autres Zombies ont le vol", keywords: ["Flying"], appliesTo: others }],
  triggered: [
    {
      label: "Des Zombies blessent des adversaires : piocher autant de cartes puis en défausser autant",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => {
        const zombie = (iid: string | undefined) => !!iid && state.cards[iid]?.controller === me.controller && isZombie(db, state, state.cards[iid]);
        if (!zombie(e.iid)) return false;
        // « Une ou plusieurs » : on ne se déclenche qu'au dernier événement du même lot, avec le nombre d'adversaires blessés.
        const tag = `HordewingHit:${e.player}`;
        if (!me.grants.includes(tag)) me.grants.push(tag);
        if (state.events.some((x) => x.kind === "combatDamagePlayer" && zombie(x.iid))) return false;
        e.amount = me.grants.filter((g) => g.startsWith("HordewingHit:")).length;
        me.grants = me.grants.filter((g) => !g.startsWith("HordewingHit:"));
        return true;
      },
      resolve: ({ state, controller, event }) => askYesNo(state, controller, `Hordewing Skaab : piocher ${event.amount} puis défausser autant ?`, "wilHordewing", { n: event.amount }),
    },
  ],
});
defineChoice("wilHordewing", (_db, state, player, answer, data) => {
  if (!answer.yes) return;
  const n = data.n as number;
  drawCards(state, player, n);
  choose(state, player, `Hordewing Skaab : défausse ${n} carte(s).`, [...state.players[player].hand], n, n, "wilDiscard");
});
defineChoice("wilDiscard", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") moveCard(state, iid, "graveyard");
});

// ───────────────────────── Morts et arrivées ─────────────────────────

defineCard("Headless Rider", {
  complete: true,
  triggered: [{ label: "Lui ou un Zombie non-jeton à toi meurt : un Zombie 2/2", event: "dies", fromGraveyard: true, condition: onZombieDeath({ self: true, yours: true, nontoken: true }), resolve: ({ state, controller }) => void make(state, controller, ZOMBIE) }],
});
defineCard("Undead Augur", {
  complete: true,
  triggered: [
    {
      label: "Lui ou un autre Zombie à toi meurt : pioche 1, perds 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: onZombieDeath({ self: true, yours: true }),
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});
defineCard("Vengeful Dead", {
  complete: true,
  triggered: [
    {
      label: "Lui ou un autre Zombie meurt : chaque adversaire perd 1 PV",
      event: "dies",
      fromGraveyard: true,
      condition: onZombieDeath({ self: true, yours: false }),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});
defineCard("Plague Belcher", {
  complete: true, // menace : lue dans le texte
  triggered: [
    {
      label: "Arrive : deux marqueurs -1/-1 sur une de tes créatures",
      event: "etb",
      condition: self,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) addCounters(state, c.iid, "-1/-1", 2);
      },
    },
    {
      label: "Un autre Zombie à toi meurt : chaque adversaire perd 1 PV",
      event: "dies",
      condition: onZombieDeath({ self: false, yours: true }),
      resolve: ({ state, controller }) => {
        for (const o of opponents(state, controller)) loseLife(state, o, 1);
      },
    },
  ],
});
defineCard("Midnight Reaper", {
  complete: true,
  triggered: [
    {
      label: "Une créature non-jeton à toi meurt : 1 blessure à toi, pioche 1",
      event: "dies",
      fromGraveyard: true,
      condition: (db, _s, me, e) => !!e.snapshot && (me.zone === "battlefield" || e.iid === me.iid) && e.snapshot.controller === me.controller && !e.snapshot.isToken && creature(db, e.snapshot),
      resolve: ({ db, state, controller, source }) => {
        if (source) dealDamage(state, db, source, { kind: "player", player: controller }, 1);
        drawCards(state, controller, 1);
      },
    },
  ],
});
defineCard("Archghoul of Thraben", {
  complete: true,
  triggered: [
    {
      label: "Lui ou un autre Zombie à toi meurt : regarde la carte du dessus",
      event: "dies",
      fromGraveyard: true,
      condition: onZombieDeath({ self: true, yours: true }),
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const name = state.cards[top].name;
        if (isZombie(db, state, state.cards[top])) askYesNo(state, controller, `Archghoul of Thraben : ${name} est un Zombie. La mettre dans ta main ?`, "wilArchghoulHand", { iid: top });
        else askYesNo(state, controller, `Archghoul of Thraben : dessus = ${name}. La mettre au cimetière ?`, "wilArchghoulMill", { iid: top });
      },
    },
  ],
});
defineChoice("wilArchghoulHand", (_db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "library") return;
  if (answer.yes) {
    moveCard(state, c.iid, "hand");
    log(state, `${playerName(state, player)} révèle ${c.name} et le met dans sa main.`);
  } else askYesNo(state, player, `Archghoul of Thraben : mettre ${c.name} au cimetière ?`, "wilArchghoulMill", { iid: c.iid });
});
defineChoice("wilArchghoulMill", (_db, state, _p, answer, data) => {
  const c = state.cards[data.iid as string];
  if (answer.yes && c?.zone === "library") moveCard(state, c.iid, "graveyard");
});
defineCard("Noxious Ghoul", {
  complete: true,
  triggered: [
    {
      label: "Lui ou un autre Zombie arrive : les non-Zombies ont -1/-1",
      event: "etb",
      condition: (db, state, me, e) => e.iid === me.iid || (!!e.iid && creature(db, state.cards[e.iid]) && isZombie(db, state, state.cards[e.iid])),
      resolve: ({ db, state }) => {
        for (const iid of state.battlefield) if (creature(db, state.cards[iid]) && !isZombie(db, state, state.cards[iid])) pump(state, iid, -1, -1);
        log(state, "Noxious Ghoul : les créatures non-Zombie ont -1/-1.");
      },
    },
  ],
});
defineCard("Stitcher's Supplier", {
  complete: true,
  triggered: [
    { label: "Arrive : meule trois cartes", event: "etb", condition: self, resolve: ({ state, controller }) => void mill(state, controller, 3) },
    { label: "Meurt : meule trois cartes", event: "dies", fromGraveyard: true, condition: self, resolve: ({ state, controller }) => void mill(state, controller, 3) },
  ],
});
defineCard("Species Specialist", {
  complete: true,
  etb: { chooseType: true },
  triggered: [
    {
      label: "Une créature du type choisi meurt : tu peux piocher",
      event: "dies",
      fromGraveyard: true,
      condition: (db, state, me, e) => !!e.snapshot && !!me.chosenType && (me.zone === "battlefield" || e.iid === me.iid) && creature(db, e.snapshot) && hasCreatureType(db, state, e.snapshot, me.chosenType),
      resolve: ({ state, controller }) => askYesNo(state, controller, "Species Specialist : piocher une carte ?", "wilSpecies", {}),
    },
  ],
});
defineChoice("wilSpecies", (_db, state, player, answer) => {
  if (answer.yes) drawCards(state, player, 1);
});
defineCard("Accursed Marauder", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chaque joueur sacrifie une créature non-jeton",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        // Le contrôleur choisit d'abord, puis les autres dans l'ordre du tour.
        const n = state.players.length;
        for (let k = 0; k < n; k++) {
          const p = (controller + k) % n;
          const options = state.players[p].lost ? [] : creaturesOf(db, state, p).filter((i) => !i.isToken).map((i) => i.iid);
          choose(state, p, "Accursed Marauder : sacrifie une créature non-jeton.", options, 1, 1, "wilEdict");
        }
      },
    },
  ],
});
defineChoice("wilEdict", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (alive(state, iid)) sacrifice(state, iid);
});

// ───────────────────────── Exploitation ─────────────────────────

defineCard("Overcharged Amalgam", {
  complete: true, // flash et vol : lus dans le texte
  triggered: [
    exploit("Overcharged Amalgam", "wilAmalgam"),
    reflexiveTrigger("wilAmalgam", "Quand elle exploite une créature : contrecarre un sort, une capacité activée ou une capacité déclenchée", {
      targets: [ANY_ITEM],
      resolve: ({ db, state, targets }) => {
        const item = targetedItem(state, targets[0]);
        if (item) counterItem(db, state, item);
      },
    }),
  ],
});
exploited("wilAmalgam");
defineCard("Repository Skaab", {
  complete: true,
  triggered: [
    exploit("Repository Skaab", "wilRepository"),
    reflexiveTrigger("wilRepository", "Quand elle exploite une créature : reprends un éphémère ou un rituel de ton cimetière", {
      targets: [{ kind: "yourGraveyardCard", label: "Cible : un éphémère ou un rituel de ton cimetière", where: (s, d, iid) => /Instant|Sorcery/.test(cardData(d, s.cards[iid]).typeLine) }],
      resolve: viaChoice("wilToHand"),
    }),
  ],
});
exploited("wilRepository");
defineChoice("wilToHand", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
});

// ───────────────────────── Autres créatures ─────────────────────────

defineCard("Cryptbreaker", {
  complete: true,
  activated: [
    {
      label: "{1}{B}, {T}, défausser une carte : un Zombie 2/2",
      cost: { mana: "{1}{B}", tap: true, discard: 1 },
      resolve: ({ state, controller }) => void make(state, controller, ZOMBIE),
    },
    {
      label: "Engager trois Zombies : pioche 1, perds 1 PV",
      cost: { tapCreatures: { n: 3, label: "trois Zombies dégagés", filter: (db, state, i) => isZombie(db, state, i) && creature(db, i) } },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        loseLife(state, controller, 1);
      },
    },
  ],
});
defineCard("Diregraf Colossus", {
  complete: true,
  etb: { counters: (db, state, inst) => state.players[inst.controller].graveyard.filter((i) => isZombie(db, state, state.cards[i])).length },
  triggered: [
    {
      label: "Tu lances un sort Zombie : un Zombie 2/2 engagé",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && isZombie(db, state, state.cards[e.iid]),
      resolve: ({ state, controller }) => {
        for (const id of make(state, controller, ZOMBIE)) state.cards[id].tapped = true;
      },
    },
  ],
});
defineCard("Graveborn Muse", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : pioche X et perds X PV (X = tes Zombies)",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const x = battlefieldOf(state, controller).filter((i) => isZombie(db, state, i)).length;
        if (!x) return;
        drawCards(state, controller, x);
        loseLife(state, controller, x);
      },
    },
  ],
});
defineCard("Prophet of the Scarab", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pioche autant que tes Zombies (en jeu ou au cimetière)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const onBf = battlefieldOf(state, controller).filter((i) => isZombie(db, state, i)).length;
        const inYard = state.players[controller].graveyard.filter((i) => isZombie(db, state, state.cards[i])).length;
        drawCards(state, controller, Math.max(onBf, inYard));
      },
    },
  ],
});
defineCard("Rot Hulk", {
  complete: true, // menace : lue dans le texte
  triggered: [
    {
      label: "Arrive : ramener des Zombies du cimetière (un par adversaire)",
      event: "etb",
      condition: self,
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une carte de Zombie de ton cimetière", where: (s, d, iid) => isZombie(d, s, s.cards[iid]) },
        prompt: "Rot Hulk : jusqu'à un Zombie par adversaire à ramener.",
        max: (state, controller) => opponents(state, controller).filter((o) => !state.players[o].lost).length,
      },
      resolve: viaChoice("wilReanimate"),
    },
  ],
});
defineChoice("wilReanimate", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) reanimate(db, state, iid, player);
});
defineCard("Warren Soultrader", {
  complete: true,
  activated: [
    {
      label: "1 PV, sacrifier une autre créature : un Trésor",
      cost: { life: 1, sacrifice: { n: 1, label: "une autre créature", filter: (db, _s, i, source) => creature(db, i) && i.iid !== source?.iid } },
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

// ───────────────────────── Enchantements et artefacts ─────────────────────────

defineCard("Dreadhorde Invasion", {
  complete: true,
  triggered: [
    {
      label: "Ton entretien : perds 1 PV et amasse des Zombies 1",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        loseLife(state, controller, 1);
        amassZombies(db, state, controller, 1);
      },
    },
    {
      label: "Un jeton Zombie de force 6 ou plus attaque : lien de vie",
      event: "attacks",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.isToken && c.controller === me.controller && isZombie(db, state, c) && powerOf(db, state, c) >= 6;
      },
      resolve: ({ state, event }) => grantUntilEndOfTurn(state, event.iid!, "Lifelink"),
    },
  ],
});
defineCard("Necroduality", {
  complete: true,
  triggered: [
    {
      label: "Un Zombie non-jeton à toi arrive : un jeton copie",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && !c.isToken && c.controller === me.controller && creature(db, c) && isZombie(db, state, c);
      },
      resolve: ({ db, state, controller, event }) => {
        const c = state.cards[event.iid!];
        if (c) copyTokens(db, state, controller, c, 1);
      },
    },
  ],
});
defineCard("Rooftop Storm", { complete: true }); // coût {0} géré par le moteur (game/costs.ts)
defineCard("Crowded Crypt", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures meurt : un marqueur de cadavre",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.snapshot.controller === me.controller && creature(db, e.snapshot),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "corpse", 1);
      },
    },
  ],
  activated: [
    {
      label: "{4}{B}{B}, {T}, sacrifier : un Zombie avec la décomposition par marqueur de cadavre",
      cost: { mana: "{4}{B}{B}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller, item }) => void make(state, controller, DECAYED, (item.data?.selfCounters as Record<string, number> | undefined)?.corpse ?? 0),
    },
  ],
});
defineCard("White Lotus Tile", { complete: true, etb: { tapped: true } }); // mana géré par game/lands.ts

// ───────────────────────── Terrains ─────────────────────────

karoo("Guildless Commons");
defineCard("Arid Archway", {
  complete: true,
  triggered: [
    {
      label: "Arrive : renvoyer un terrain en main (surveillance 1 si un autre Désert)",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) =>
        choose(state, controller, "Arid Archway : quel terrain renvoyer dans ta main ?", battlefieldOf(state, controller).filter((i) => /Land/.test(cardData(db, i).typeLine)).map((i) => i.iid), 1, 1, "wilArchway", { me: source?.iid }),
    },
  ],
});
defineChoice("wilArchway", (db, state, player, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  const desert = t.iid !== data.me && /Desert/.test(cardData(db, t).typeLine);
  moveCard(state, t.iid, "hand");
  if (desert) surveil(state, player, 1);
});

defineCard("Sunken Ruins", {
  complete: true,
  activated: [
    filterMana("{U/B}, {T} : ajouter {U}{U}", "{U/B}", ["U", "U"]),
    filterMana("{U/B}, {T} : ajouter {U}{B}", "{U/B}", ["U", "B"]),
    filterMana("{U/B}, {T} : ajouter {B}{B}", "{U/B}", ["B", "B"]),
  ],
});

const quarryMana = (["W", "U", "B", "R", "G"] as ManaColor[]).map(
  (c): ActivatedAbility => ({
    label: `{T}, sacrifier une créature : ajouter {${c}}`,
    cost: { tap: true, sacrifice: { n: 1, label: "une créature", filter: (db, _s, i) => creature(db, i) } },
    isMana: true,
    resolve: ({ state, controller }) => {
      state.players[controller].manaPool[c]++;
    },
  }),
);
defineCard("Lazotep Quarry", {
  complete: true,
  activated: [
    ...quarryMana,
    {
      label: "{X}{2}, {T}, sacrifier un Désert : copie Zombie 4/4 d'une créature de ton cimetière",
      cost: { mana: "{X}{2}", tap: true, sacrifice: { n: 1, label: "un Désert", filter: (db, _s, i) => /Desert/.test(cardData(db, i).typeLine) } },
      sorcery: true,
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de créature (valeur de mana X) de ton cimetière", where: (state, db, iid) => creature(db, state.cards[iid]) }],
      checkTargets: (db, state, _i, targets, x) => {
        const id = targetCard(targets[0]);
        return id && cardData(db, state.cards[id]).cmc !== x ? "La valeur de mana de la cible doit être égale à X." : null;
      },
      resolve: ({ db, state, controller, targets }) => {
        const c = state.cards[targetCard(targets[0]) ?? ""];
        if (c?.zone !== "graveyard") return;
        const card = structuredClone(cardData(db, c));
        moveCard(state, c.iid, "exile");
        const head = card.typeLine.split("—")[0].trim();
        const def: Card = { ...card, typeLine: `Token ${head} — Zombie`, power: "4", toughness: "4", colors: ["B"], layout: "copy" };
        for (const id of createToken(state, controller, def, 1)) applyEtbRules(db, state, id, 0);
      },
    },
  ],
});

// ───────────────────────── Rituels et éphémères ─────────────────────────

spell("Darkness", {
  targets: [],
  summary: "Prévient toutes les blessures de combat de ce tour.",
  resolve: ({ state }) => {
    state.combatFog = state.turn;
    log(state, "Darkness : les blessures de combat sont prévenues ce tour-ci.");
  },
});

spell("Reality Shift", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Exile une créature ; son contrôleur manifeste la carte du dessus de sa bibliothèque.",
  resolve: ({ db, state, targets }) => {
    const c = alive(state, targetCard(targets[0]));
    if (!c) return;
    const owner = c.controller;
    moveCard(state, c.iid, "exile");
    const top = state.players[owner].library[0];
    if (top) manifest(db, state, owner, top);
  },
});

spell("Victimize", {
  targets: [0, 1].map(() => ({ kind: "yourGraveyardCard" as const, label: "Cible : une carte de créature de ton cimetière", where: (state: GameState, db: CardDb, iid: string) => creature(db, state.cards[iid]) })),
  summary: "Sacrifie une créature pour ramener deux créatures de ton cimetière engagées.",
  resolve: ({ db, state, controller, targets }) =>
    choose(state, controller, "Victimize : quelle créature sacrifier ?", creaturesOf(db, state, controller).map((i) => i.iid), 1, 1, "wilVictimize", { back: targets.map((t) => targetCard(t)) }),
});
defineChoice("wilVictimize", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  sacrifice(state, c.iid);
  for (const iid of data.back as string[]) reanimate(db, state, iid, player, { tapped: true });
});

spell("Zombie Apocalypse", {
  targets: [],
  summary: "Ramène tes cartes de créature Zombie engagées, puis détruit tous les Humains.",
  resolve: ({ db, state, controller }) => {
    for (const iid of [...state.players[controller].graveyard]) {
      const c = state.cards[iid];
      if (creature(db, c) && isZombie(db, state, c)) reanimate(db, state, iid, controller, { tapped: true });
    }
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (c && creature(db, c) && hasCreatureType(db, state, c, "Human")) destroy(state, db, iid);
    }
  },
});

spell("Living Death", {
  targets: [],
  summary: "Chaque joueur échange les créatures de son cimetière contre celles qu'il contrôle.",
  resolve: ({ db, state }) => {
    const exiled: { iid: string; player: number }[] = [];
    for (const p of state.players) {
      if (p.lost) continue;
      for (const iid of [...p.graveyard]) {
        if (!creature(db, state.cards[iid])) continue;
        moveCard(state, iid, "exile");
        exiled.push({ iid, player: p.id });
      }
    }
    for (const iid of [...state.battlefield]) if (creature(db, state.cards[iid])) sacrifice(state, iid);
    for (const { iid, player } of exiled) {
      if (state.cards[iid]?.zone !== "exile") continue;
      moveCard(state, iid, "battlefield");
      state.cards[iid].controller = player;
      applyEtbRules(db, state, iid, 0);
    }
  },
});

spell("Empty the Laboratory", {
  targets: [],
  summary: "Sacrifie X Zombies, puis révèle jusqu'à X cartes de créature Zombie et mets-les en jeu.",
  resolve: ({ db, state, controller, x }) => {
    const options = zombies(db, state, controller).map((i) => i.iid);
    const n = Math.min(x, options.length);
    if (n > 0) choose(state, controller, `Empty the Laboratory : sacrifie ${n} Zombie(s).`, options, n, n, "wilLab");
  },
});
defineChoice("wilLab", (db, state, player, answer) => {
  let need = 0;
  for (const iid of answer.iids ?? []) {
    if (!alive(state, iid)) continue;
    sacrifice(state, iid);
    need++;
  }
  const lib = state.players[player].library;
  const revealed: string[] = [];
  const hits: string[] = [];
  for (const iid of [...lib]) {
    if (hits.length >= need) break;
    revealed.push(iid);
    if (creature(db, state.cards[iid]) && isZombie(db, state, state.cards[iid])) hits.push(iid);
  }
  for (const iid of hits) {
    moveCard(state, iid, "battlefield");
    state.cards[iid].controller = player;
    applyEtbRules(db, state, iid, 0);
  }
  const rest = revealed.filter((i) => !hits.includes(i));
  shuffle(state, rest);
  state.players[player].library = [...state.players[player].library.filter((i) => !rest.includes(i)), ...rest];
  if (hits.length) log(state, `${playerName(state, player)} met ${hits.map((i) => state.cards[i].name).join(", ")} sur le champ de bataille.`);
});

// Sakashima's Will : un mode, ou les deux si l'on contrôle un commandant au lancement.
const sakashima = modalSpell({
  cost: "{3}{U}",
  pick: 1,
  combos: [[0], [1], [0, 1]],
  summary: "Un adversaire te cède une créature ; et/ou tes créatures deviennent des copies d'une des tiennes jusqu'à la fin du tour.",
  modes: [
    {
      name: "L'adversaire ciblé choisit une créature : tu en prends le contrôle",
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      run: ({ db, state, controller }, targets) => {
        if (targets[0]?.kind !== "player") return;
        const p = targets[0].player;
        choose(state, p, "Sakashima's Will : quelle créature céder ?", creaturesOf(db, state, p).map((i) => i.iid), 1, 1, "wilGive", { to: controller });
      },
    },
    {
      name: "Tes autres créatures deviennent des copies d'une créature choisie",
      targets: [],
      run: ({ db, state, controller }) => {
        const p = state.pending;
        // Les deux modes : on attend que la créature soit cédée avant de choisir le modèle.
        if (p?.kind === "choosePermanents" && p.key === "wilGive") p.data.thenCopy = true;
        else askCopyModel(db, state, controller);
      },
    },
  ],
});
const bothModes = sakashima.alt!.find((a) => a.key === "modes2")!;
bothModes.available = (_db, state, player) => battlefieldOf(state, player).some((i) => i.isCommander);
sakashima.modal!.max = 2;
spell("Sakashima's Will", sakashima);

function askCopyModel(db: CardDb, state: GameState, player: number) {
  choose(state, player, "Sakashima's Will : quelle créature copier ?", creaturesOf(db, state, player).map((i) => i.iid), 1, 1, "wilCopy");
}
defineChoice("wilGive", (db, state, _p, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  const to = data.to as number;
  if (c) {
    c.controller = to;
    c.sick = true;
    log(state, `${playerName(state, to)} prend le contrôle de ${c.name}.`);
  }
  if (data.thenCopy) askCopyModel(db, state, to);
});
defineChoice("wilCopy", (db, state, player, answer) => {
  const model = alive(state, answer.iids?.[0]);
  if (!model) return;
  const card = structuredClone(cardData(db, { ...model, animated: undefined }));
  for (const c of creaturesOf(db, state, player)) {
    if (c.iid === model.iid) continue;
    c.copied = structuredClone(card);
    c.grants.push("CopyUntilEndOfTurn");
  }
});
