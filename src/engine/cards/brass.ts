// Deck « Admiral Brass, Unsinkable » (pirates, bracket 3, Archidekt).
// Règles ajoutées au moteur : voir les petits ajouts dans ops.ts (Angrath's Marauders, Pirates qui blessent, Kitesail
// Larcenist), events.ts (Great Train Heist), game/turns.ts (Merchant Raiders), game/combat.ts (Port Razer),
// game/lands.ts (Echoing Deeps), game/abilities.ts (coût « sous la bibliothèque »), stateBased.ts (Ascension).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, isCreature, isInstant, isLand, isPlaneswalker, isSorcery, power, subtypes } from "../characteristics.ts";
import { ask } from "../effects.ts";
import { castWithoutPaying, counterItem } from "../game.ts";
import { addCounters, dealDamage, drawCards, log, loseLife, mill, moveCard, playerName, tokenDef } from "../ops.ts";
import { possibleTargets, type TargetSpec } from "../targets.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState, StackItem } from "../types.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { encore } from "./ashling.ts";
import { alive, choose, createTreasures, delay, explore, make, modalSpell, reanimate, targetCard, TREASURE } from "./lib/index.ts";

const SALAMANDER = tokenDef("Salamander Warrior", "Token Creature — Salamander Warrior", 4, 3, ["U"]);
const SKELETON = tokenDef("Skeleton Pirate", "Token Creature — Skeleton Pirate", 2, 2, ["B"]);

const self = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const isPirate = (db: CardDb, state: GameState, c: CardInstance) => hasCreatureType(db, state, c, "Pirate");
const pirates = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c)) && isPirate(db, state, c));
const onEtb = (label: string, resolve: TriggeredAbility["resolve"], targets?: TargetSpec[]): TriggeredAbility => ({ label, event: "etb", condition: self, resolve, targets });

/** « Ce permanent ou un autre Pirate que tu contrôles arrive ». */
const selfOrPirateEnters = (db: CardDb, state: GameState, me: CardInstance, e: { iid?: string }) => {
  const c = e.iid ? state.cards[e.iid] : undefined;
  return !!c && c.controller === me.controller && (c.iid === me.iid || (isCreature(cardData(db, c)) && isPirate(db, state, c)));
};

const pirateLord = (label: string, filter: (db: CardDb, s: GameState, me: CardInstance, o: CardInstance) => boolean, p: number, t: number) => ({
  label,
  appliesTo: (db: CardDb, state: GameState, me: CardInstance, o: CardInstance) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && filter(db, state, me, o),
  power: p,
  toughness: t,
});

function discard(state: GameState, player: number, iid: string) {
  if (state.cards[iid]?.zone !== "hand") return;
  log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  moveCard(state, iid, "graveyard");
}

/** « Une ou plusieurs » : un seul déclenchement par lot de blessures et par joueur blessé. */
function onceFor(state: GameState, me: CardInstance, key: string, player: number): boolean {
  const k = `${key}:${state.turn}:${player}`;
  const mark = state.log.length + 1;
  if (me.activations[k] === mark) return false;
  me.activations[k] = mark;
  return true;
}

/** « Chaque fois qu'un ou plusieurs Pirates que vous contrôlez infligent des blessures à vos adversaires. » */
const piratesHit = (label: string, combatOnly: boolean, adversaryOnly: boolean, resolve: (ctx: Parameters<TriggeredAbility["resolve"]>[0], victim: number) => void): TriggeredAbility => ({
  label,
  event: "damage",
  condition: (db, state, me, e) => {
    if (e.player === undefined || !e.snapshot || e.controller !== me.controller || (combatOnly && !e.combat)) return false;
    if (adversaryOnly && !isOpponent(state, me.controller, e.player)) return false;
    if (!isPirate(db, state, e.snapshot)) return false;
    return onceFor(state, me, label, e.player);
  },
  resolve: (ctx) => resolve(ctx, ctx.event.player!),
});

/** Exile la carte du dessus ; le contrôleur pourra la jouer (ou la lancer). */
function steal(state: GameState, victim: number, player: number, opts: { until?: number; spellOnly?: boolean; anyMana?: boolean }) {
  const top = state.players[victim].library[0];
  if (!top) return;
  moveCard(state, top, "exile");
  const c = state.cards[top];
  if (c?.zone !== "exile") return;
  c.playable = { player, ...opts };
  log(state, `${playerName(state, player)} exile ${c.name} du dessus de la bibliothèque de ${playerName(state, victim)} et peut la jouer.`);
}

// ───────────────────────── Commandants ─────────────────────────

const pirateInMyYard: TargetSpec = {
  kind: "yourGraveyardCard",
  label: "Cible : une carte de créature Pirate dans ton cimetière",
  where: (state, db, iid) => isCreature(cardData(db, state.cards[iid])) && isPirate(db, state, state.cards[iid]),
};

defineCard("Admiral Brass, Unsinkable", {
  complete: true,
  triggered: [
    onEtb("Arrive : meule quatre cartes", ({ state, controller }) => void mill(state, controller, 4)),
    {
      label: "Début du combat : ranimer un Pirate (marqueur de finalité, 4/4 de base, célérité)",
      event: "beginCombat",
      condition: (_db, state, me) => state.activePlayer === me.controller,
      targets: [pirateInMyYard],
      resolve: ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") askYesNo(state, controller, `Admiral Brass : renvoyer ${state.cards[iid].name} sur le champ de bataille ?`, "brRaise", { iid });
      },
    },
  ],
});
defineChoice("brRaise", (db, state, player, answer, data) => {
  if (!answer.yes) return;
  const c = reanimate(db, state, data.iid as string, player);
  if (!c) return;
  c.counters.finality = 1;
  c.baseXY = 4;
  c.grants.push("Haste");
});

defineCard("Admiral Beckett Brass", {
  complete: true,
  statics: [pirateLord("Tes autres Pirates ont +1/+1", (db, state, me, o) => o.iid !== me.iid && isPirate(db, state, o), 1, 1)],
  triggered: [
    {
      label: "Ton étape de fin : prendre le contrôle d'un permanent d'un joueur blessé par trois Pirates",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players.some((p) => (p.pirateHits?.turn === state.turn ? p.pirateHits.iids.length : 0) >= 3),
      targets: [
        {
          kind: "nonlandPermanent",
          label: "Cible : un permanent non-terrain d'un joueur blessé par trois Pirates",
          where: (state, _db, iid) => {
            const hits = state.players[state.cards[iid].controller]?.pirateHits;
            return hits?.turn === state.turn && hits.iids.length >= 3;
          },
        },
      ],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c || c.controller === controller) return;
        c.controller = controller;
        c.sick = true;
        log(state, `${playerName(state, controller)} prend le contrôle de ${c.name}.`);
      },
    },
  ],
});

defineCard("Breeches, Brazen Plunderer", {
  complete: true,
  triggered: [
    piratesHit("Tes Pirates blessent un adversaire : exiler sa carte du dessus, jouable ce tour", false, true, ({ state, controller }, victim) =>
      steal(state, victim, controller, { until: state.turn, anyMana: true })),
  ],
});

defineCard("Malcolm, Keen-Eyed Navigator", {
  complete: true,
  triggered: [piratesHit("Tes Pirates blessent un adversaire : un Trésor", false, true, ({ state, controller }) => createTreasures(state, controller, 1))],
});

defineCard("Francisco, Fowl Marauder", {
  complete: true, // « Francisco can't block » : characteristics.ts
  triggered: [piratesHit("Tes Pirates blessent un joueur : Francisco explore", false, false, ({ db, state, source }) => void (source?.zone === "battlefield" && explore(db, state, source.iid)))],
});

defineCard("Ramirez DePietro, Pillager", {
  complete: true,
  triggered: [
    onEtb("Arrive : perds 2 PV, deux Trésors", ({ state, controller }) => {
      loseLife(state, controller, 2);
      createTreasures(state, controller, 2);
    }),
    piratesHit("Tes Pirates blessent un joueur au combat : exiler sa carte du dessus, lançable tant qu'exilée", true, false, ({ state, controller }, victim) =>
      steal(state, victim, controller, { spellOnly: true })),
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Amphin Mutineer", {
  complete: true,
  activated: [encore("{4}{U}{U}")],
  triggered: [
    onEtb("Arrive : exiler jusqu'à une créature non-Salamandre (son contrôleur reçoit une Salamandre 4/3)", ({ db, state, controller, source }) => {
      const spec: TargetSpec = { kind: "creature", label: "Cible" };
      const options = possibleTargets(state, db, spec, controller, source?.iid)
        .flatMap((t) => (t.kind === "card" ? [t.iid] : []))
        .filter((i) => !hasCreatureType(db, state, state.cards[i], "Salamander"));
      options.sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller) || power(db, state, state.cards[b]) - power(db, state, state.cards[a]));
      if (options.length) choose(state, controller, "Amphin Mutineer : exiler quelle créature (ou aucune) ?", options, 0, 1, "brMutiny");
    }),
  ],
});
defineChoice("brMutiny", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  const owner = c.controller;
  moveCard(state, c.iid, "exile");
  make(state, owner, SALAMANDER);
});

defineCard("Angrath's Marauders", { complete: true }); // blessures doublées : ops.ts

defineCard("Coastline Marauders", {
  complete: true,
  activated: [encore("{4}{R}{R}")],
  triggered: [
    {
      label: "Attaque : +1/+0 par terrain du défenseur",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, source, event }) => {
        if (source?.zone !== "battlefield" || event.defender === undefined) return;
        source.boost[0] += battlefieldOf(state, event.defender).filter((c) => isLand(cardData(db, c))).length;
      },
    },
  ],
});

defineCard("Coercive Recruiter", {
  complete: true,
  triggered: [
    {
      label: "Pirate arrive : prendre le contrôle d'une créature jusqu'à la fin du tour",
      event: "etb",
      condition: selfOrPirateEnters,
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        if (c.controller !== controller) {
          c.eotControl ??= c.controller;
          c.controller = controller;
          c.sick = true;
          log(state, `${playerName(state, controller)} prend le contrôle de ${c.name} jusqu'à la fin du tour.`);
        }
        c.tapped = false;
        c.grants.push("Haste", "type:Pirate");
      },
    },
  ],
});

defineCard("Corsair Captain", {
  complete: true,
  statics: [pirateLord("Tes autres Pirates ont +1/+1", (db, state, me, o) => o.iid !== me.iid && isPirate(db, state, o), 1, 1)],
  triggered: [onEtb("Arrive : un Trésor", ({ state, controller }) => createTreasures(state, controller, 1))],
});

defineCard("Dire Fleet Daredevil", {
  complete: true,
  triggered: [
    onEtb(
      "Arrive : exiler un éphémère ou rituel d'un adversaire, lançable ce tour",
      ({ state, controller, targets }) => {
        const iid = targetCard(targets[0]);
        if (!iid || state.cards[iid]?.zone !== "graveyard") return;
        moveCard(state, iid, "exile");
        const c = state.cards[iid];
        if (c.zone !== "exile") return;
        c.playable = { player: controller, until: state.turn, anyMana: true };
        c.exileInstead = true;
        log(state, `${playerName(state, controller)} peut lancer ${c.name} ce tour-ci.`);
      },
      [
        {
          kind: "graveyardCard",
          label: "Cible : un éphémère ou un rituel dans le cimetière d'un adversaire",
          where: (state, db, iid, src) => {
            const c = state.cards[iid];
            const card = cardData(db, c);
            return (isInstant(card) || isSorcery(card)) && !!src && isOpponent(state, state.cards[src].controller, c.owner);
          },
        },
      ],
    ),
  ],
});

defineCard("Dire Fleet Neckbreaker", {
  complete: true,
  statics: [pirateLord("Tes Pirates attaquants ont +2/+0", (db, state, _me, o) => isPirate(db, state, o) && !!state.combat?.attacks.some((a) => a.attacker === o.iid), 2, 0)],
});

defineCard("Dire Fleet Poisoner", {
  complete: true,
  triggered: [
    onEtb(
      "Arrive : un Pirate attaquant gagne +1/+1 et le contact mortel",
      ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        c.boost[0] += 1;
        c.boost[1] += 1;
        c.grants.push("Deathtouch");
      },
      [
        {
          kind: "creatureYouControl",
          label: "Cible : un Pirate attaquant que tu contrôles",
          where: (state, db, iid) => isPirate(db, state, state.cards[iid]) && !!state.combat?.attacks.some((a) => a.attacker === iid),
        },
      ],
    ),
  ],
});

defineCard("Glint-Horn Buccaneer", {
  complete: true,
  triggered: [
    {
      label: "Tu défausses une carte : 1 blessure à chaque adversaire",
      event: "toGraveyard",
      condition: (_db, _s, me, e) => e.player === me.controller && e.from === "hand",
      resolve: ({ db, state, controller, source }) => {
        for (const p of state.players) if (!p.lost && isOpponent(state, controller, p.id)) dealDamage(state, db, source ?? null, { kind: "player", player: p.id }, 1);
      },
    },
  ],
  activated: [
    {
      label: "Défausser une carte : piocher (seulement en attaquant)",
      cost: { mana: "{1}{R}", discard: 1 },
      restriction: (_db, state, inst) => (state.combat?.attacks.some((a) => a.attacker === inst.iid) ? null : "Seulement si cette créature attaque."),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Kitesail Larcenist", {
  complete: true,
  triggered: [
    onEtb("Arrive : des artefacts et créatures deviennent des Trésors", ({ db, state, controller, source }) => {
      if (source?.zone !== "battlefield") return;
      larcenyNext(db, state, controller, source.iid, state.players.filter((p) => !p.lost).map((p) => p.id));
    }),
  ],
});

/** « Pour chaque joueur, choisissez jusqu'à un autre artefact ou créature qu'il contrôle. » */
function larcenyNext(db: CardDb, state: GameState, controller: number, source: string, left: number[]) {
  const [who, ...rest] = left;
  if (who === undefined) return;
  const spec: TargetSpec = { kind: "artifactOrCreature", label: "Cible" };
  const options = possibleTargets(state, db, spec, controller, source)
    .flatMap((t) => (t.kind === "card" ? [t.iid] : []))
    .filter((i) => i !== source && state.cards[i].controller === who);
  if (!options.length) return larcenyNext(db, state, controller, source, rest);
  options.sort((a, b) => Number(!isCreature(cardData(db, state.cards[a]))) - Number(!isCreature(cardData(db, state.cards[b]))) || power(db, state, state.cards[b]) - power(db, state, state.cards[a]));
  choose(state, controller, `Kitesail Larcenist : quel permanent de ${playerName(state, who)} devient un Trésor (ou aucun) ?`, options, 0, 1, "brLarceny", { source, rest });
}
defineChoice("brLarceny", (db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  const source = data.source as string;
  if (c && state.cards[source]?.zone === "battlefield") {
    const card = cardData(db, c);
    const supers = card.typeLine.split("—")[0].split(" ").filter((t) => t === "Legendary" || t === "Snow");
    const treasure: Card = {
      ...card,
      name: `${card.name.replace(" (Trésor)", "")} (Trésor)`,
      typeLine: `${supers.map((t) => `${t} `).join("")}Artifact — Treasure`,
      oracleText: TREASURE.oracleText,
      keywords: [],
      faces: undefined,
      layout: "normal",
      power: undefined,
      toughness: undefined,
    };
    c.treasured = { by: source, previous: c.copied };
    c.copied = treasure;
    delete c.animated;
    if (state.combat) {
      state.combat.attacks = state.combat.attacks.filter((a) => a.attacker !== c.iid);
      state.combat.blocks = state.combat.blocks.filter((b) => b.blocker !== c.iid);
    }
    log(state, `${c.name} devient un artefact Trésor tant que Kitesail Larcenist reste sur le champ de bataille.`);
  }
  larcenyNext(db, state, player, source, data.rest as number[]);
});

defineCard("Malcolm, Alluring Scoundrel", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : marqueur, piocher puis défausser",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, source }) => {
        if (source?.zone === "battlefield") addCounters(state, source.iid, "chorus", 1);
        const chorus = source?.counters.chorus ?? 0;
        drawCards(state, controller, 1);
        const hand = [...state.players[controller].hand];
        if (hand.length) choose(state, controller, "Malcolm : défausse une carte.", hand, 1, 1, "brSiren", { free: chorus >= 4 });
      },
    },
  ],
});
defineChoice("brSiren", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  discard(state, player, iid);
  if (data.free && (state.cards[iid]?.zone as string) === "graveyard" && !isLand(cardData(db, state.cards[iid])))
    askYesNo(state, player, `Malcolm : lancer ${state.cards[iid].name} sans payer son coût ?`, "brSirenCast", { iid });
});
defineChoice("brSirenCast", (db, state, player, answer, data) => {
  if (answer.yes && state.cards[data.iid as string]?.zone === "graveyard") castWithoutPaying(db, state, player, data.iid as string);
});

defineCard("Marauding Mako", {
  complete: true, // cyclage : compilé
  triggered: [
    {
      label: "Tu défausses une carte : un marqueur +1/+1",
      event: "toGraveyard",
      condition: (_db, _s, me, e) => e.player === me.controller && e.from === "hand",
      resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1)),
    },
  ],
});

defineCard("Mary Read and Anne Bonny", {
  complete: true,
  activated: [
    {
      label: "Piocher une carte, puis en défausser une",
      cost: { tap: true },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        const hand = [...state.players[controller].hand];
        if (hand.length) choose(state, controller, "Mary Read and Anne Bonny : défausse une carte.", hand, 1, 1, "brLoot");
      },
    },
  ],
  triggered: [
    {
      label: "Défausse d'une Île, d'un Pirate ou d'un Véhicule : un Trésor engagé",
      event: "toGraveyard",
      condition: (db, state, me, e) => {
        if (e.player !== me.controller || e.from !== "hand" || !e.iid) return false;
        const c = state.cards[e.iid];
        const subs = subtypes(cardData(db, c));
        return subs.includes("Island") || subs.includes("Vehicle") || hasCreatureType(db, state, c, "Pirate");
      },
      resolve: ({ state, controller }) => createTreasures(state, controller, 1, true),
    },
  ],
});
defineChoice("brLoot", (_db, state, player, answer) => {
  for (const i of answer.iids ?? []) discard(state, player, i);
});

defineCard("Merchant Raiders", {
  complete: true,
  triggered: [
    {
      label: "Pirate arrive : engager jusqu'à une créature (elle ne se dégage plus)",
      event: "etb",
      condition: selfOrPirateEnters,
      resolve: ({ db, state, controller, source }) => {
        const spec: TargetSpec = { kind: "creature", label: "Cible" };
        const options = possibleTargets(state, db, spec, controller, source?.iid)
          .flatMap((t) => (t.kind === "card" ? [t.iid] : []))
          .sort((a, b) => Number(state.cards[a].controller === controller) - Number(state.cards[b].controller === controller) || power(db, state, state.cards[b]) - power(db, state, state.cards[a]));
        if (options.length) choose(state, controller, "Merchant Raiders : engager quelle créature (ou aucune) ?", options, 0, 1, "brRaid", { source: source?.iid });
      },
    },
  ],
});
defineChoice("brRaid", (_db, state, player, answer, data) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  c.tapped = true;
  const source = state.cards[data.source as string];
  if (source?.zone === "battlefield" && source.controller === player) c.heldTapped = { source: source.iid, player };
  log(state, `${c.name} est engagée par Merchant Raiders.`);
});

defineCard("Port Razer", {
  complete: true, // « ne peut pas attaquer un joueur déjà attaqué » : game/combat.ts
  triggered: [
    {
      label: "Blessures de combat à un joueur : dégager tes créatures, phase de combat supplémentaire",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.tapped = false;
        state.extraCombat = (state.extraCombat ?? 0) + 1;
      },
    },
  ],
});

defineCard("Ragavan, Nimble Pilferer", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : un Trésor, exiler sa carte du dessus (lançable ce tour)",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => {
        createTreasures(state, controller, 1);
        steal(state, event.player!, controller, { until: state.turn, spellOnly: true });
      },
    },
  ],
  spell: {
    targets: [],
    summary: "Créature. Rush {1}{R} : célérité, retourne en main à la prochaine étape de fin.",
    alt: [{ key: "dash", label: "Rush {1}{R}", cost: "{1}{R}", targets: [], available: (_db, _s, _p, inst) => inst.zone === "hand" || inst.zone === "command" }],
    resolve: ({ state, controller, item }) => {
      const c = item.iid ? state.cards[item.iid] : undefined;
      if (c?.zone !== "battlefield" || c.castMode !== "dash") return;
      c.grants.push("Haste");
      delay(state, "brDash", controller, { iid: c.iid, turn: c.enteredTurn });
    },
  },
});
defineChoice("brDash", (_db, state, _p, _a, data) => {
  const c = alive(state, data.iid as string);
  if (!c || c.enteredTurn !== data.turn) return;
  log(state, `${c.name} revient dans la main de son propriétaire (rush).`);
  moveCard(state, c.iid, "hand");
});

const threatensMe = (state: GameState, me: number, item: StackItem) =>
  item.controller !== me && item.targets.some((t) => (t.kind === "player" ? t.player === me : t.kind === "card" && state.cards[t.iid]?.zone === "battlefield" && state.cards[t.iid].controller === me));

defineCard("Siren Stormtamer", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : contrecarrer un sort ou une capacité qui te cible ou cible ta créature",
      cost: { mana: "{U}", sacrificeSelf: true },
      restriction: (_db, state, inst) => (state.stack.some((i) => threatensMe(state, inst.controller, i)) ? null : "Aucun sort ni capacité ne te cible, ni une de tes créatures."),
      resolve: ({ db, state, controller }) => {
        const options = state.stack.filter((i) => threatensMe(state, controller, i)).reverse();
        if (!options.length) return;
        if (options.length === 1) return void counterItem(db, state, options[0]);
        ask(state, { kind: "chooseMode", player: controller, prompt: "Siren Stormtamer : contrecarrer quoi ?", modes: options.map((i) => i.label), key: "brStorm", data: { ids: options.map((i) => i.id) } });
      },
    },
  ],
});
defineChoice("brStorm", (db, state, _p, answer, data) => {
  const id = (data.ids as string[])[answer.mode ?? 0];
  const item = state.stack.find((i) => i.id === id);
  if (item) counterItem(db, state, item);
});

defineCard("Skeleton Crew", {
  complete: true,
  statics: [pirateLord("Tes autres Squelettes et Pirates ont +1/+1", (db, state, me, o) => o.iid !== me.iid && (isPirate(db, state, o) || hasCreatureType(db, state, o, "Skeleton")), 1, 1)],
  triggered: [
    {
      label: "Des cartes de créature quittent ton cimetière : un Squelette Pirate 2/2",
      event: "graveyardLeft",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && isCreature(cardData(db, state.cards[e.iid])) && onceFor(state, me, "skeleton", me.controller),
      resolve: ({ state, controller }) => void make(state, controller, SKELETON),
    },
  ],
  activated: [
    {
      label: "Depuis le cimetière : revient engagée",
      zone: "graveyard",
      cost: { mana: "{5}{B}" },
      resolve: ({ db, state, controller, source }) => void (source && reanimate(db, state, source.iid, controller, { tapped: true })),
    },
  ],
});

/** Équipage 3 : autant de créatures dégagées qu'il faut pour une force totale de 3. */
const crew3: ActivatedAbility = {
  label: "Équipage 3 (engager des créatures de force totale 3 ou plus)",
  cost: { tapCreatures: { n: 1, minPower: 3, label: "des créatures de force totale 3", filter: (db, _s, i) => isCreature(cardData(db, i)) } },
  resolve: ({ db, state, source }) => {
    if (source?.zone !== "battlefield") return;
    source.animated = { power: 6, toughness: 6, type: subtypes(cardData(db, source)).join(" "), keywords: [], artifact: true };
    log(state, `${source.name} est piloté : créature artefact 6/6 jusqu'à la fin du tour.`);
  },
};

const tappedCrew = (db: CardDb, state: GameState, player: number) =>
  battlefieldOf(state, player).filter((c) => c.tapped && (subtypes(cardData(db, c)).includes("Vehicle") || (isCreature(cardData(db, c)) && isPirate(db, state, c)))).length;

defineCard("The Indomitable", {
  complete: true,
  activated: [crew3],
  triggered: [
    {
      label: "Une de tes créatures blesse un joueur au combat : piocher",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
  spell: {
    targets: [],
    summary: "Artefact Véhicule. Lançable du cimetière avec trois Pirates ou Véhicules engagés.",
    resolve: () => {},
    alt: [{ key: "indomitable", label: "Depuis le cimetière {2}{U}{U}", cost: "{2}{U}{U}", targets: [], fromGraveyard: true, available: (db, state, player) => tappedCrew(db, state, player) >= 3 }],
  },
});

defineCard("Timestream Navigator", {
  complete: true, // ascension : game/stateBased.ts
  activated: [
    {
      label: "Sous la bibliothèque : un tour supplémentaire (bénédiction de la cité)",
      cost: { mana: "{2}{U}{U}", tap: true, bottomSelf: true },
      restriction: (_db, state, inst) => (state.players[inst.controller].citysBlessing || battlefieldOf(state, inst.controller).length >= 10 ? null : "Il faut la bénédiction de la cité (dix permanents)."),
      resolve: ({ state, controller }) => {
        (state.extraTurns ??= []).unshift(controller);
        log(state, `${playerName(state, controller)} prendra un tour supplémentaire.`);
      },
    },
  ],
});

defineCard("Warkite Marauder", {
  complete: true,
  triggered: [
    {
      label: "Attaque : une créature du défenseur perd ses capacités et a une base de 0/1",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "creature",
          label: "Cible : une créature du joueur défenseur",
          where: (state, _db, iid, src) => !!state.combat?.attacks.some((a) => a.attacker === src && a.defender === state.cards[iid].controller),
        },
      ],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c) return;
        c.grants.push("NoAbilities");
        c.basePT = [0, 1];
        log(state, `${c.name} perd toutes ses capacités et devient 0/1 jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Zara, Renegade Recruiter", {
  complete: true,
  triggered: [
    {
      label: "Attaque : regarder la main du défenseur et lui emprunter une créature",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        const who = event.defender;
        if (who === undefined) return;
        const hand = state.players[who].hand;
        log(state, `${playerName(state, controller)} regarde la main de ${playerName(state, who)}.`);
        const options = hand.filter((i) => isCreature(cardData(db, state.cards[i])));
        options.sort((a, b) => (cardData(db, state.cards[b]).cmc ?? 0) - (cardData(db, state.cards[a]).cmc ?? 0));
        if (options.length) choose(state, controller, "Zara : mettre quelle créature sur le champ de bataille (ou aucune) ?", options, 0, 1, "brZara", { defender: who });
      },
    },
  ],
});
defineChoice("brZara", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  const defender = data.defender as number;
  const walkers = battlefieldOf(state, defender).filter((c) => isPlaneswalker(cardData(db, c)));
  if (walkers.length) {
    ask(state, { kind: "chooseMode", player, prompt: "Zara : la créature attaque qui ?", modes: [playerName(state, defender), ...walkers.map((w) => w.name)], key: "brZaraWho", data: { iid, defender, walkers: walkers.map((w) => w.iid) } });
    return;
  }
  zaraEnters(db, state, player, iid, defender);
});
defineChoice("brZaraWho", (db, state, player, answer, data) => {
  const planeswalker = answer.mode ? (data.walkers as string[])[answer.mode - 1] : undefined;
  zaraEnters(db, state, player, data.iid as string, data.defender as number, planeswalker);
});
function zaraEnters(db: CardDb, state: GameState, player: number, iid: string, defender: number, planeswalker?: string) {
  if (state.cards[iid]?.zone !== "hand") return;
  moveCard(state, iid, "battlefield");
  const c = state.cards[iid];
  if (c.zone !== "battlefield") return;
  c.controller = player;
  c.tapped = true;
  applyEtbRules(db, state, iid, 0, true);
  state.combat?.attacks.push({ attacker: iid, defender, ...(planeswalker ? { planeswalker } : {}) });
  log(state, `${c.name} arrive engagée et attaquante sous le contrôle de ${playerName(state, player)}.`);
  delay(state, "brZaraBack", player, { iid, turn: c.enteredTurn });
}
defineChoice("brZaraBack", (_db, state, _p, _a, data) => {
  const c = alive(state, data.iid as string);
  if (!c || c.enteredTurn !== data.turn) return;
  log(state, `${c.name} retourne dans la main de son propriétaire.`);
  moveCard(state, c.iid, "hand");
});

// ───────────────────────── Sorts et autres ─────────────────────────

defineCard("Aggravated Assault", {
  complete: true,
  activated: [
    {
      label: "Dégager tes créatures : phase de combat puis phase principale supplémentaires",
      cost: { mana: "{3}{R}{R}" },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.tapped = false;
        state.extraAfterMain = (state.extraAfterMain ?? 0) + 1;
      },
    },
  ],
});

const HEIST_COMBOS = [[0], [1], [2], [0, 1], [0, 2], [1, 2], [0, 1, 2]];
const heist: SpellScript = modalSpell({
  cost: "{R}",
  pick: "any",
  instant: true,
  combos: HEIST_COMBOS,
  summary: "Spree : {2}{R} — dégager tes créatures (et combat supplémentaire) ; {2} — +1/+0 et initiative ; {R} — Trésors sur blessures à un adversaire.",
  costOf: (combo) => {
    const generic = (combo.includes(0) ? 2 : 0) + (combo.includes(1) ? 2 : 0);
    const red = 1 + (combo.includes(0) ? 1 : 0) + (combo.includes(2) ? 1 : 0);
    return `${generic ? `{${generic}}` : ""}${"{R}".repeat(red)}`;
  },
  modes: [
    {
      name: "dégager tes créatures, combat supplémentaire",
      targets: [],
      run: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.tapped = false;
        if (state.activePlayer === controller && ["beginCombat", "declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"].includes(state.step))
          state.extraCombat = (state.extraCombat ?? 0) + 1;
      },
    },
    {
      name: "tes créatures ont +1/+0 et l'initiative",
      targets: [],
      run: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) {
          if (!isCreature(cardData(db, c))) continue;
          c.boost[0] += 1;
          c.grants.push("First strike");
        }
      },
    },
    {
      name: "Trésors sur blessures de combat à un adversaire",
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      run: ({ state, controller }, t) => {
        if (t[0]?.kind !== "player") return;
        const p = state.players[controller];
        p.heist = { turn: state.turn, targets: [...(p.heist?.turn === state.turn ? p.heist.targets : []), t[0].player] };
      },
    },
  ],
});
defineCard("Great Train Heist", { complete: true, spell: heist });
defineKeywordAbility("brHeist", {
  label: "Great Train Heist : un Trésor engagé",
  event: "combatDamagePlayer",
  condition: () => false,
  resolve: ({ state, controller }) => createTreasures(state, controller, 1, true),
});

defineCard("Echoing Deeps", { complete: true }); // arrive engagé comme copie d'un terrain : game/lands.ts
defineChoice("brDeeps", (db, state, player, answer, data) => {
  const me = state.cards[data.iid as string];
  const model = state.cards[answer.iids?.[0] ?? ""];
  if (!me || me.zone !== "battlefield" || model?.zone !== "graveyard") return;
  const card = cardData(db, model);
  if (!isLand(card)) return;
  const front = card.faces?.[0] ?? card;
  const type = front.typeLine.includes("Cave") ? front.typeLine : front.typeLine.includes("—") ? `${front.typeLine} Cave` : `${front.typeLine} — Cave`;
  me.copied = { ...structuredClone(card), typeLine: type, faces: undefined, oracleText: front.oracleText };
  me.tapped = true;
  log(state, `${playerName(state, player)} : Echoing Deeps arrive engagé comme copie de ${card.name}.`);
  applyEtbRules(db, state, me.iid, 0, true);
});
