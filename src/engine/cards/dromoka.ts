// Cartes du deck « Dromoka, the Eternal » (bracket 3, Archidekt) : Dragons, renforcement (bolster) et marqueurs +1/+1.
// Dans le moteur : Loading Zone double les marqueurs (ops.ts : counterDoublers), Clarion Conqueror verrouille les capacités
// activées (game/lands.ts : revoked), Song of the Dryads (hostEffect.forestLand, characteristics.ts / game/stateBased.ts).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type GameEvent, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isEnchantment, isLand, isLegendary, power, toughness } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, searchLibrary } from "../effects.ts";
import { askCreatureType, askYesNo, castWithoutPaying } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, log, moveCard, playerName, random, shuffle, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { GameState, CardInstance } from "../types.ts";
import { alive, choose, createTreasures, creaturesOf, modalSpell, putOnto, reanimate, self, spell, targetCard, targetOptions, warpSpell } from "./lib/index.ts";
import { emitReflexive, reflexiveTrigger, viaChoice } from "./lib/abilityTargets.ts";

// ───────────────────────── Aides ─────────────────────────

const isDragon = (db: CardDb, state: GameState, c: CardInstance | undefined) => !!c && isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Dragon");
const yours = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;
const mv = (db: CardDb, c: CardInstance) => cardData(db, c).cmc;

/** Renforcement N : N marqueurs +1/+1 sur la créature de plus faible endurance (au choix en cas d'égalité). */
function bolster(db: CardDb, state: GameState, player: number, n: number) {
  const cs = creaturesOf(db, state, player);
  if (!cs.length) return;
  const min = Math.min(...cs.map((c) => toughness(db, state, c)));
  const ties = cs.filter((c) => toughness(db, state, c) === min);
  if (ties.length === 1) {
    addCounters(state, ties[0].iid, "+1/+1", n);
    log(state, `Renforcement ${n} : ${ties[0].name} reçoit ${n} marqueur(s) +1/+1.`);
  } else choose(state, player, `Renforcement ${n} : choisis une créature de plus faible endurance.`, ties.map((c) => c.iid), 1, 1, "drBolster", { n });
}
defineChoice("drBolster", (_db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  addCounters(state, t.iid, "+1/+1", data.n as number);
  log(state, `Renforcement ${data.n} : ${t.name} reçoit ${data.n} marqueur(s) +1/+1.`);
});

/**
 * « Une ou plusieurs créatures (filtrées) infligent des blessures de combat à un joueur » : on ne se déclenche qu'au dernier
 * événement du même lot pour ce joueur ; e.amount devient le total des blessures.
 */
function batchHit(tagName: string, mine: (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => boolean): TriggeredAbility["condition"] {
  return (db, state, me, e) => {
    if (!mine(db, state, me, e.iid)) return false;
    me.grants.push(`${tagName}:${e.player}:${e.amount ?? 0}`);
    if (state.events.some((x) => x.kind === "combatDamagePlayer" && x.player === e.player && mine(db, state, me, x.iid))) return false;
    const mineTags = me.grants.filter((g) => g.startsWith(`${tagName}:${e.player}:`));
    e.amount = mineTags.reduce((n, g) => n + parseInt(g.split(":")[2], 10), 0);
    me.grants = me.grants.filter((g) => !mineTags.includes(g));
    return true;
  };
}

const isHistoric = (db: CardDb, c: CardInstance) => {
  const card = cardData(db, c);
  return isArtifact(card) || isLegendary(card) || card.typeLine.includes("Saga");
};

// ───────────────────────── Commandant et Dragons ─────────────────────────

defineCard("Dromoka, the Eternal", {
  complete: true, // vol : texte de la carte
  triggered: [
    {
      label: "Un Dragon que tu contrôles attaque : renforcement 2",
      event: "attacks",
      condition: (db, state, me, e) => e.player === me.controller && isDragon(db, state, e.iid ? state.cards[e.iid] : undefined),
      resolve: ({ db, state, controller }) => bolster(db, state, controller, 2),
    },
  ],
});

defineCard("Dragonlord Dromoka", { complete: true }); // « ne peut pas être contrecarré » et verrou des sorts adverses pendant ton tour : lus dans le texte (costs.ts)

defineCard("Ambitious Dragonborn", {
  complete: true,
  etb: {
    counters: (db, state, inst) => {
      const best = Math.max(
        0,
        ...creaturesOf(db, state, inst.controller).map((c) => power(db, state, c)),
        ...state.players[inst.controller].graveyard.map((i) => state.cards[i]).filter((c) => isCreature(cardData(db, c))).map((c) => parseInt(cardData(db, c).power ?? "0", 10) || 0),
      );
      return best;
    },
  },
});

defineCard("Ancient Bronze Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : lancer un d20, puis X marqueurs +1/+1 sur chacune de deux créatures ciblées",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const roll = Math.floor(random(state) * 20) + 1;
        log(state, `${playerName(state, controller)} lance un d20 : ${roll}.`);
        emitReflexive(state, source?.iid, "drBronze", roll);
      },
    },
    reflexiveTrigger("drBronze", "Quand tu le fais : X marqueurs +1/+1 sur chacune de deux créatures ciblées (X = résultat du d20)", {
      anyTargets: { spec: { kind: "creature", label: "Cible : une créature" }, prompt: "Ancient Bronze Dragon : jusqu'à deux créatures qui reçoivent des marqueurs +1/+1 (résultat du d20).", max: 2 },
      resolve: viaChoice("drBronze", ({ item }) => ({ n: (item.data?.event as GameEvent | undefined)?.amount ?? 0 })),
    }),
  ],
});
defineChoice("drBronze", (_db, state, _p, answer, data) => {
  for (const iid of answer.iids ?? []) {
    const t = alive(state, iid);
    if (t) addCounters(state, t.iid, "+1/+1", data.n as number);
  }
});

defineCard("Broodcaller Scourge", {
  complete: true,
  triggered: [
    {
      label: "Un ou plusieurs Dragons blessent un joueur en combat : mettre sur le champ de bataille une carte de permanent de ta main de valeur de mana au plus égale",
      event: "combatDamagePlayer",
      condition: batchHit("BroodHit", (db, state, me, iid) => !!iid && state.cards[iid]?.controller === me.controller && isDragon(db, state, state.cards[iid])),
      resolve: ({ db, state, controller, event }) => {
        const max = event.amount ?? 0;
        const options = state.players[controller].hand.filter((i) => {
          const c = cardData(db, state.cards[i]);
          return !c.typeLine.includes("Instant") && !c.typeLine.includes("Sorcery") && c.cmc <= max;
        });
        choose(state, controller, `Broodcaller Scourge : un permanent de ta main de valeur de mana ${max} ou moins (ou aucun).`, options, 0, 1, "drBrood", {});
      },
    },
  ],
});
defineChoice("drBrood", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "hand") putOnto(db, state, iid, player);
});

defineCard("Canopy Gargantuan", {
  complete: true, // vol, égide {2}
  triggered: [
    {
      label: "Début de ton entretien : sur chacune de tes autres créatures, autant de marqueurs +1/+1 que son endurance",
      event: "upkeep",
      condition: yours,
      resolve: ({ db, state, controller, source }) => {
        const gains = creaturesOf(db, state, controller).filter((c) => c.iid !== source?.iid).map((c) => [c.iid, Math.max(0, toughness(db, state, c))] as const);
        for (const [iid, n] of gains) if (n > 0) addCounters(state, iid, "+1/+1", n);
      },
    },
  ],
});

defineCard("Clarion Conqueror", { complete: true }); // aucune capacité activée d'artefact, de créature ou de planeswalker : game/lands.ts (revoked)

defineCard("Earthquake Dragon", {
  complete: true, // vol, piétinement
  selfReduction: (db, state, player) => creaturesOf(db, state, player).filter((c) => hasCreatureType(db, state, c, "Dragon")).reduce((n, c) => n + mv(db, c), 0),
  activated: [
    {
      label: "{2}{G}, sacrifier un terrain : reprendre cette carte du cimetière en main",
      zone: "graveyard",
      cost: { mana: "{2}{G}", sacrifice: { n: 1, label: "un terrain", filter: (db, _s, inst) => isLand(cardData(db, inst)) } },
      resolve: ({ state, source }) => {
        if (source?.zone === "graveyard") moveCard(state, source.iid, "hand");
      },
    },
  ],
});

defineCard("Enduring Scalelord", {
  complete: true, // vol
  triggered: [
    {
      label: "Des marqueurs +1/+1 sont mis sur une autre créature que tu contrôles : tu peux mettre un marqueur +1/+1 sur Enduring Scalelord",
      event: "counters",
      condition: (db, state, me, e) => e.from === "+1/+1" && !!e.iid && e.iid !== me.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") askYesNo(state, controller, "Enduring Scalelord : mettre un marqueur +1/+1 dessus ?", "drScalelordYes", { iid: source.iid });
      },
    },
  ],
});
defineChoice("drScalelordYes", (_db, state, _p, answer, data) => {
  const t = alive(state, data.iid as string);
  if (answer.yes && t) addCounters(state, t.iid, "+1/+1", 1);
});

defineCard("Guardian Scalelord", {
  complete: true, // vol
  triggered: [
    {
      label: "Soutien 1 : un marqueur +1/+1 sur une créature ciblée (si c'est une autre créature, elle gagne le vol et la capacité d'attaque jusqu'à la fin du tour)",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        addCounters(state, t.iid, "+1/+1", 1);
        if (source && t.iid !== source.iid) {
          grantUntilEndOfTurn(state, t.iid, "Flying", `GuardianBackup:${source.iid}`);
          log(state, `${t.name} gagne le vol et la capacité d'attaque de ${source.name} jusqu'à la fin du tour.`);
        }
      },
    },
    {
      label: "Quand elle attaque : reprendre sur le champ de bataille une carte de permanent non-terrain de ton cimetière de valeur de mana au plus égale à sa force",
      event: "attacks",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && (e.iid === me.iid || state.cards[e.iid].grants.includes(`GuardianBackup:${me.iid}`)),
      anyTargets: {
        spec: { kind: "yourGraveyardCard", label: "Cible : une carte de permanent non-terrain de ton cimetière" },
        specFor: (item) => {
          const attackerIid = (item.data?.event as GameEvent | undefined)?.iid;
          return { kind: "yourGraveyardCard", label: "Cible : une carte de permanent non-terrain de ton cimetière (valeur de mana au plus égale à la force de l'attaquante)", where: (s, d, iid) => {
            const c = cardData(d, s.cards[iid]);
            const attacker = attackerIid ? s.cards[attackerIid] : undefined;
            return !!attacker && !c.typeLine.includes("Instant") && !c.typeLine.includes("Sorcery") && !isLand(c) && c.cmc <= power(d, s, attacker);
          } };
        },
        prompt: "Guardian Scalelord : un permanent non-terrain de ton cimetière de valeur de mana au plus égale à sa force (ou aucun).",
        max: 1,
      },
      resolve: viaChoice("drGuardian"),
    },
  ],
});
defineChoice("drGuardian", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") reanimate(db, state, iid, player);
});

// Icingdeath : l'équipement jeton (Équiper {2}, +2/+0 : lus dans le texte).
const FROST_TONGUE: Card = tokenDef(
  "Icingdeath, Frost Tongue",
  "Legendary Token Artifact — Equipment",
  null,
  null,
  ["W"],
  [],
  "Equipped creature gets +2/+0.\nWhenever equipped creature attacks, tap target creature defending player controls.\nEquip {2}",
);
defineCard("Icingdeath, Frost Tyrant", {
  complete: true, // vol, vigilance
  triggered: [
    {
      label: "Quand Icingdeath meurt : créer Icingdeath, Frost Tongue",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, controller }) => {
        createToken(state, controller, FROST_TONGUE, 1);
        log(state, `${playerName(state, controller)} crée Icingdeath, Frost Tongue.`);
      },
    },
  ],
});
defineCard("Icingdeath, Frost Tongue", {
  complete: true,
  triggered: [
    {
      label: "La créature équipée attaque : engager une créature que contrôle le joueur attaqué",
      event: "attacks",
      condition: (_db, _s, me, e) => !!me.attachedTo && e.iid === me.attachedTo,
      resolve: ({ db, state, controller, event }) => {
        const defender = event.defender;
        if (defender === undefined) return;
        const options = creaturesOf(db, state, defender).map((c) => c.iid);
        choose(state, controller, "Icingdeath, Frost Tongue : une créature du joueur attaqué à engager.", options, 1, 1, "drFrostTap", {});
      },
    },
  ],
});
defineChoice("drFrostTap", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) {
    t.tapped = true;
    log(state, `${t.name} est engagée.`);
  }
});

defineCard("Old Gnawbone", {
  complete: true, // vol
  triggered: [
    {
      label: "Une créature que tu contrôles blesse un joueur en combat : créer autant de Trésors",
      event: "combatDamagePlayer",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ state, controller, event }) => createTreasures(state, controller, event.amount ?? 0),
    },
  ],
});

defineCard("Protector of the Wastes", {
  complete: true, // vol
  triggered: [
    {
      label: "Arrive : exiler jusqu'à deux artefacts et/ou enchantements contrôlés par des joueurs différents",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => exileTwo(db, state, controller),
    },
  ],
  activated: [
    {
      label: "{4}{W} : monstruosité 3",
      cost: { mana: "{4}{W}" },
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "battlefield" || source.monstrous) return;
        addCounters(state, source.iid, "+1/+1", 3);
        source.monstrous = true;
        log(state, `${source.name} devient monstrueux (3).`);
        exileTwo(db, state, controller);
      },
    },
  ],
});
const artifactsOrEnchantments = (db: CardDb, state: GameState, notController?: number) =>
  state.battlefield.filter((i) => {
    const c = cardData(db, state.cards[i]);
    return (isArtifact(c) || isEnchantment(c)) && state.cards[i].controller !== notController;
  });
function exileTwo(db: CardDb, state: GameState, player: number) {
  choose(state, player, "Protector of the Wastes : un premier artefact ou enchantement à exiler (ou aucun).", artifactsOrEnchantments(db, state), 0, 1, "drProtector1", {});
}
defineChoice("drProtector1", (db, state, player, answer) => {
  const first = alive(state, answer.iids?.[0]);
  if (!first) return;
  const owner = first.controller;
  moveCard(state, first.iid, "exile");
  log(state, `${first.name} est exilé.`);
  choose(state, player, "Protector of the Wastes : un second artefact ou enchantement, contrôlé par un autre joueur (ou aucun).", artifactsOrEnchantments(db, state, owner), 0, 1, "drProtector2", {});
});
defineChoice("drProtector2", (_db, state, _p, answer) => {
  const second = alive(state, answer.iids?.[0]);
  if (!second) return;
  moveCard(state, second.iid, "exile");
  log(state, `${second.name} est exilé.`);
});

defineCard("Scalelord Reckoner", {
  complete: true, // vol
  triggered: [
    {
      label: "Un Dragon que tu contrôles devient la cible d'un sort ou d'une capacité d'un adversaire : détruire un permanent non-terrain de cet adversaire",
      event: "targeted",
      condition: (db, state, me, e) => {
        const t = e.iid ? state.cards[e.iid] : undefined;
        return !!t && t.zone === "battlefield" && t.controller === me.controller && isDragon(db, state, t) && e.controller !== undefined && isOpponent(state, me.controller, e.controller);
      },
      anyTargets: {
        spec: { kind: "nonland", label: "Cible : un permanent non-terrain de cet adversaire" },
        specFor: (item) => ({ kind: "nonland", label: "Cible : un permanent non-terrain de cet adversaire", where: (s, _d, iid) => s.cards[iid].controller === (item.data?.event as GameEvent | undefined)?.controller }),
        prompt: "Scalelord Reckoner : un permanent non-terrain de cet adversaire à détruire.",
        min: 1,
        max: 1,
      },
      resolve: viaChoice("drReckoner"),
    },
  ],
});
defineChoice("drReckoner", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) destroy(state, db, t.iid);
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Cosmic Cube", {
  complete: true, // égide {2}
  triggered: [
    {
      label: "Tu attaques : regarder les six cartes du dessus, lancer gratuitement un sort de valeur de mana au plus égale à la plus grande force des attaquants, le reste au-dessous au hasard",
      event: "attackersDeclared",
      condition: yours,
      resolve: ({ db, state, controller, event }) => {
        const best = Math.max(0, ...(event.iids ?? []).map((i) => (state.cards[i] ? power(db, state, state.cards[i]) : 0)));
        const top = state.players[controller].library.slice(0, 6);
        const options = top.filter((i) => !isLand(cardData(db, state.cards[i])) && cardData(db, state.cards[i]).cmc <= best);
        log(state, `Cosmic Cube : ${playerName(state, controller)} regarde ${top.map((i) => state.cards[i].name).join(", ")}.`);
        if (!options.length) return cubeFinish(state, controller, top);
        choose(state, controller, `Cosmic Cube : lancer gratuitement un sort (valeur de mana ${best} ou moins) parmi les six cartes du dessus ? Le reste va au-dessous.`, options, 0, 1, "drCube", { top });
      },
    },
  ],
});
function cubeFinish(state: GameState, player: number, rest: string[]) {
  const left = rest.filter((i) => state.cards[i]?.zone === "library");
  const order = [...left];
  shuffle(state, order);
  for (const iid of order) moveCard(state, iid, "library", "bottom");
}
defineChoice("drCube", (db, state, player, answer, data) => {
  const pick = answer.iids?.[0];
  const top = data.top as string[];
  const rest = top.filter((i) => i !== pick);
  if (pick && state.cards[pick]?.zone === "library") castWithoutPaying(db, state, player, pick);
  cubeFinish(state, player, rest);
});

defineCard("Dragon's Hoard", {
  complete: true, // {T} : un mana de n'importe quelle couleur
  triggered: [
    {
      label: "Un Dragon que tu contrôles arrive : un marqueur d'or",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && isDragon(db, state, state.cards[e.iid]),
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "gold", 1);
      },
    },
  ],
  activated: [
    {
      label: "{T}, retirer un marqueur d'or : piocher une carte",
      cost: { tap: true, removeCounters: { kind: "gold", n: 1 } },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

// Summon: Bahamut : saga-créature Dragon 9/9 volante.
const chapter = (n: number, label: string, resolve: TriggeredAbility["resolve"], targets?: TriggeredAbility["targets"]): TriggeredAbility => ({
  label,
  event: "lore",
  condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === n,
  targets,
  resolve,
});
const destroyChapter = (n: number): TriggeredAbility =>
  chapter(
    n,
    `Chapitre ${n === 1 ? "I" : "II"} : détruire jusqu'à un permanent non-terrain ciblé`,
    ({ db, state, targets }) => {
      const t = alive(state, targetCard(targets[0]));
      if (t) destroy(state, db, t.iid);
    },
    [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
  );
defineCard("Summon: Bahamut", {
  complete: true, // vol
  etb: { saga: 4 },
  triggered: [
    destroyChapter(1),
    destroyChapter(2),
    chapter(3, "Chapitre III : piocher deux cartes", ({ state, controller }) => void drawCards(state, controller, 2)),
    chapter(4, "Chapitre IV — Mega Flare : blessures à chaque adversaire égales à la valeur de mana totale de tes autres permanents", ({ db, state, controller, source }) => {
      const total = battlefieldOf(state, controller).filter((c) => c.iid !== source?.iid).reduce((n, c) => n + mv(db, c), 0);
      log(state, `Mega Flare : ${total} blessures à chaque adversaire.`);
      for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) dealDamage(state, db, source ?? null, { kind: "player", player: p.id }, total);
    }),
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Abstergo Entertainment", {
  complete: true, // {T} : {C} ; {1}, {T} : un mana de n'importe quelle couleur
  activated: [
    {
      label: "{3}, {T}, exiler Abstergo Entertainment : reprendre en main jusqu'à une carte historique de ton cimetière, puis exiler tous les cimetières",
      cost: { mana: "{3}", tap: true, exileSelf: true },
      anyTargets: { spec: { kind: "yourGraveyardCard", label: "Cible : une carte historique de ton cimetière", where: (s, d, iid) => isHistoric(d, s.cards[iid]) }, prompt: "Abstergo Entertainment : une carte historique de ton cimetière à reprendre en main (ou aucune).", max: 1 },
      resolve: viaChoice("drAbstergo"),
    },
  ],
});
function exileGraveyards(state: GameState) {
  for (const p of state.players) for (const iid of [...p.graveyard]) moveCard(state, iid, "exile");
  log(state, "Tous les cimetières sont exilés.");
}
defineChoice("drAbstergo", (_db, state, _p, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
  exileGraveyards(state);
});

defineCard("Hidden Hideout", {
  complete: true, // arrive engagé ; {T} : un mana de l'identité de couleur de ton commandant
  activated: [
    {
      label: "{2}, {T} : une créature que tu contrôles avec un marqueur gagne le lien de vie jusqu'à la fin du tour",
      cost: { mana: "{2}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature avec un marqueur", where: (state, _db, iid) => Object.values(state.cards[iid].counters).some((n) => n > 0) }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Lifelink");
      },
    },
  ],
});

defineCard("Witch's Clinic", {
  complete: true, // {T} : {C}
  activated: [
    {
      label: "{2}, {T} : un commandant ciblé gagne le lien de vie jusqu'à la fin du tour",
      cost: { mana: "{2}", tap: true },
      targets: [{ kind: "creature", label: "Cible : un commandant", where: (state, _db, iid) => !!state.cards[iid].isCommander }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) grantUntilEndOfTurn(state, t.iid, "Lifelink");
      },
    },
  ],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Loading Zone", {
  complete: true, // deux fois plus de marqueurs sur tes créatures : ops.ts (counterDoublers)
  spell: warpSpell("{G}", "Enchantement ; distorsion {G}."),
});

defineCard("Nature's Will", {
  complete: true,
  triggered: [
    {
      label: "Une ou plusieurs de tes créatures blessent un joueur en combat : engager tous ses terrains et dégager tous les tiens",
      event: "combatDamagePlayer",
      condition: batchHit("NatureHit", (_db, state, me, iid) => !!iid && state.cards[iid]?.controller === me.controller),
      resolve: ({ db, state, controller, event }) => {
        if (event.player === undefined) return;
        for (const c of battlefieldOf(state, event.player)) if (isLand(cardData(db, c))) c.tapped = true;
        for (const c of battlefieldOf(state, controller)) if (isLand(cardData(db, c))) c.tapped = false;
        log(state, `Nature's Will : les terrains de ${playerName(state, event.player)} sont engagés, ceux de ${playerName(state, controller)} se dégagent.`);
      },
    },
  ],
});

defineCard("Song of the Dryads", {
  complete: true, // Aura « enchanter un permanent » : lue par le compilateur
  hostEffect: { forestLand: true },
});

defineCard("Thickest in the Thicket", {
  complete: true,
  triggered: [
    {
      label: "Arrive : X marqueurs +1/+1 sur une créature ciblée, X étant sa force",
      event: "etb",
      condition: self,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", Math.max(0, power(db, state, t)));
      },
    },
    {
      label: "Début de ta fin de tour : piocher deux cartes si tu contrôles la créature de plus grande force (ou à égalité)",
      event: "endStep",
      condition: yours,
      resolve: ({ db, state, controller }) => {
        const all = state.battlefield.map((i) => state.cards[i]).filter((c) => isCreature(cardData(db, c)));
        const best = Math.max(0, ...all.map((c) => power(db, state, c)));
        if (all.some((c) => c.controller === controller && power(db, state, c) === best)) drawCards(state, controller, 2);
      },
    },
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell(
  "Glimpse the Core",
  modalSpell({
    cost: "{1}{G}",
    pick: 1,
    summary: "Au choix : chercher une Forêt de base (sur le champ de bataille, engagée) ; ou ramener une carte de Caverne de ton cimetière (engagée).",
    modes: [
      {
        name: "Chercher une Forêt de base",
        targets: [],
        run: ({ db, state, controller }) =>
          searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic") && c.typeLine.includes("Forest"), { to: "battlefield", tapped: true, prompt: "Choisis une Forêt de base (elle arrive engagée)." }),
      },
      {
        name: "Ramener une Caverne du cimetière",
        targets: [{ kind: "yourGraveyardCard", label: "Cible : une Caverne de ton cimetière", where: (state, db, iid) => cardData(db, state.cards[iid]).typeLine.includes("Cave") }],
        run: ({ db, state, controller }, targets) => {
          const t = targetCard(targets[0]);
          if (t && state.cards[t]?.zone === "graveyard") reanimate(db, state, t, controller, { tapped: true });
        },
      },
    ],
  }),
);

spell("Invigorating Surge", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "Un marqueur +1/+1 sur la créature, puis double le nombre de ses marqueurs +1/+1.",
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    addCounters(state, t.iid, "+1/+1", 1);
    const n = state.cards[t.iid].counters["+1/+1"] ?? 0;
    if (n > 0) addCounters(state, t.iid, "+1/+1", n);
  },
});

spell("Kindred Judgment", {
  targets: [],
  summary: "Choisis un type de créature : détruis toutes les créatures qui n'en sont pas.",
  resolve: ({ db, state, controller }) => askCreatureType(db, state, controller, "Kindred Judgment : choisis un type de créature (les autres sont détruites).", "drKindred", {}),
});
defineChoice("drKindred", (db, state, _p, answer, data) => {
  const type = (data.modes as string[])[answer.mode ?? 0];
  const doomed = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])) && !hasCreatureType(db, state, state.cards[i], type));
  log(state, `Kindred Judgment (${type}) : ${doomed.length} créature(s) détruite(s).`);
  for (const iid of doomed) destroy(state, db, iid);
});

// Council's dilemma : chaque joueur vote « sauvage » ou « libre », en commençant par le lanceur.
spell("Selvala's Stampede", {
  targets: [],
  summary: "Dilemme du conseil : chaque joueur vote sauvage ou libre. Sauvage : révèle des cartes jusqu'à une créature par vote, mets-les en jeu. Libre : mets un permanent de ta main en jeu par vote.",
  resolve: ({ state, controller }) => {
    const n = state.players.length;
    const voters = Array.from({ length: n }, (_, k) => (controller + k) % n).filter((p) => !state.players[p].lost);
    voteNext(state, controller, voters, 0, 0, 0);
  },
});
function voteNext(state: GameState, caster: number, voters: number[], wild: number, free: number, idx: number) {
  ask(state, {
    kind: "chooseMode",
    player: voters[idx],
    prompt: "Selvala's Stampede — dilemme du conseil : vote pour sauvage (créatures du dessus de la bibliothèque) ou libre (permanents de la main).",
    modes: ["Sauvage", "Libre"],
    key: "drVote",
    data: { caster, voters, wild, free, idx },
  });
}
defineChoice("drVote", (db, state, player, answer, data) => {
  const voters = data.voters as number[];
  const idx = data.idx as number;
  const vote = answer.mode === 1 ? "free" : "wild";
  const wild = (data.wild as number) + (vote === "wild" ? 1 : 0);
  const free = (data.free as number) + (vote === "free" ? 1 : 0);
  log(state, `${playerName(state, player)} vote ${vote === "wild" ? "sauvage" : "libre"}.`);
  if (idx + 1 < voters.length) return voteNext(state, data.caster as number, voters, wild, free, idx + 1);
  const caster = data.caster as number;
  const lib = state.players[caster].library;
  const found: string[] = [];
  for (const iid of [...lib]) {
    if (found.length >= wild) break;
    log(state, `Selvala's Stampede : ${state.cards[iid].name} est révélé.`);
    if (isCreature(cardData(db, state.cards[iid]))) found.push(iid);
  }
  for (const iid of found) putOnto(db, state, iid, caster);
  shuffle(state, state.players[caster].library);
  if (free > 0) {
    const options = state.players[caster].hand.filter((i) => {
      const c = cardData(db, state.cards[i]);
      return !c.typeLine.includes("Instant") && !c.typeLine.includes("Sorcery");
    });
    choose(state, caster, `Selvala's Stampede : jusqu'à ${free} permanent(s) de ta main à mettre sur le champ de bataille.`, options, 0, free, "drFree", {});
  }
});
defineChoice("drFree", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") putOnto(db, state, iid, player);
});

// Solidarity of Heroes : strive — {1}{G} de plus par cible au-delà de la première ; un mode de lancement par nombre de cibles.
const solidarityCost = (n: number) => (n <= 1 ? "{1}{G}" : `{${n}}${"{G}".repeat(n)}`);
const solidarityTargets = (n: number) => Array.from({ length: n }, () => ({ kind: "creature" as const, label: "Cible : une créature" }));
const solidarityResolve: ActivatedAbility["resolve"] = ({ state, targets }) => {
  for (const t of targets) {
    const c = alive(state, targetCard(t));
    if (!c) continue;
    const n = c.counters["+1/+1"] ?? 0;
    if (n > 0) addCounters(state, c.iid, "+1/+1", n);
  }
};
defineCard("Solidarity of Heroes", {
  complete: true,
  spell: {
    targets: solidarityTargets(1),
    summary: "Strive : coûte {1}{G} de plus par cible au-delà de la première. Double le nombre de marqueurs +1/+1 sur chacune des créatures ciblées.",
    resolve: solidarityResolve,
    alt: [0, 2, 3, 4, 5, 6].map((n) => ({
      key: `targets${n}`,
      label: `Strive : ${n} cible(s) pour ${solidarityCost(n)}`,
      cost: solidarityCost(n),
      targets: solidarityTargets(n),
      instant: true,
      resolve: solidarityResolve,
    })),
  },
});

spell("Yuna's Whistle", {
  targets: [],
  summary: "Révèle des cartes jusqu'à une créature : elle va en main, le reste au-dessous au hasard. Puis X marqueurs +1/+1 sur une de tes créatures, X étant sa valeur de mana.",
  resolve: ({ db, state, controller }) => {
    const lib = state.players[controller].library;
    const revealed: string[] = [];
    let found: string | undefined;
    for (const iid of [...lib]) {
      revealed.push(iid);
      if (isCreature(cardData(db, state.cards[iid]))) {
        found = iid;
        break;
      }
    }
    log(state, `Yuna's Whistle : ${revealed.map((i) => state.cards[i].name).join(", ")} révélé(s).`);
    const rest = revealed.filter((i) => i !== found);
    if (found) moveCard(state, found, "hand");
    const order = [...rest];
    shuffle(state, order);
    for (const iid of order) moveCard(state, iid, "library", "bottom");
    if (!found) return;
    const x = mv(db, state.cards[found]);
    if (x > 0) {
      const options = creaturesOf(db, state, controller).map((c) => c.iid);
      choose(state, controller, `Yuna's Whistle : une créature que tu contrôles qui reçoit ${x} marqueur(s) +1/+1.`, options, 1, 1, "drWhistle", { n: x });
    }
  },
});
defineChoice("drWhistle", (_db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) addCounters(state, t.iid, "+1/+1", data.n as number);
});



