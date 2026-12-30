// Cartes du deck « Pantlaza, Sun-Favored » (bracket 3, Archidekt) : Dinosaures, découverte, rage.
// Ajouts au moteur pour ces cartes : bénéfice de la cité et sept terrains (characteristics.ts), rôde de Hunting Velociraptor
// (game/costs.ts, Player.combatTypes), dévorement (ops.ts), marqueurs de temps retirés (événement timeRemoved),
// contrôle jusqu'à la fin du tour (CardInstance.borrowedFrom), cartes piochées ce tour (Player.drawnIids).
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type EffectCtx, type TriggeredAbility } from "../cardScripts.ts";
import { cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isEnchantment, isLand, power, toughness } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay, castWithoutPaying } from "../game.ts";
import { addCounters, addPoison, createToken, dealDamage, destroy, drawCards, gainLife, log, moveCard, opponents, payLife, playerName, sacrifice, shuffle, tokenDef } from "../ops.ts";
import type { TargetSpec } from "../targets.ts";
import type { CardInstance, GameState, Target } from "../types.ts";
import { alive, choose, delay, make, self, spell, targetCard, targetOptions } from "./lib/base.ts";
import { FIGHT_TARGETS, fight, modalSpell } from "./lib/common.ts";
import { putOnto, suspend } from "./lib/keywords.ts";
import { flicker } from "./lib/zones.ts";
import { discover } from "./electro.ts";

const DINO_TOKEN = tokenDef("Dinosaur", "Token Creature — Dinosaur", 2, 2, ["R", "W"], ["Flying", "Haste"]);

const onBf = (state: GameState) => state.battlefield.map((i) => state.cards[i]).filter(Boolean);
const mineOf = (state: GameState, player: number) => onBf(state).filter((i) => i.controller === player);
const isDino = (db: CardDb, state: GameState, i: CardInstance) => hasCreatureType(db, state, i, "Dinosaur");
const isPermanent = (c: Card) => !/^(Instant|Sorcery)\b/.test(c.typeLine);

const OPP_CREATURE: TargetSpec = { kind: "creatureOpponent", label: "une créature d'un adversaire" };
const OPP_NONLAND: TargetSpec = { kind: "nonlandPermanentOpponent", label: "un permanent non-terrain adverse" };
const ANY_ARTIFACT_ENCH: TargetSpec = { kind: "artifactOrEnchantment", label: "un artefact ou un enchantement" };

// ───────────────────────── Commandant ─────────────────────────

defineCard("Pantlaza, Sun-Favored", {
  complete: true,
  triggered: [
    {
      label: "Un Dinosaure arrive : tu peux découvrir X (son endurance), une fois par tour",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.controller === me.controller && (o.iid === me.iid || isDino(db, state, o)) && me.activations.pantlaza !== state.turn;
      },
      resolve: ({ db, state, controller, source, event }) => {
        const o = event.iid ? state.cards[event.iid] : undefined;
        if (!o || source?.activations.pantlaza === state.turn) return;
        const x = Math.max(0, o.zone === "battlefield" ? toughness(db, state, o) : parseInt(cardData(db, o).toughness ?? "0", 10) || 0);
        askYesNo(state, controller, `Pantlaza : découvrir ${x} ? (une fois par tour)`, "pzDiscover", { x, src: source?.iid });
      },
    },
  ],
});
defineChoice("pzDiscover", (db, state, player, answer, data) => {
  const me = data.src ? state.cards[data.src as string] : undefined;
  if (!answer.yes || me?.activations.pantlaza === state.turn) return;
  if (me) me.activations.pantlaza = state.turn;
  discover(db, state, player, data.x as number, "Pantlaza");
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Akroma's Memorial", {
  complete: true,
  statics: [
    {
      label: "Tes créatures ont vol, initiative, vigilance, piétinement, célérité et protection contre le noir et le rouge",
      appliesTo: (db, _s, me, o) => o.controller === me.controller && isCreature(cardData(db, o)),
      keywords: ["Flying", "First strike", "Vigilance", "Trample", "Haste", "Protection from black and from red"],
    },
  ],
});

defineCard("Chimil, the Inner Sun", {
  complete: true, // « tes sorts ne peuvent pas être contrecarrés » : game/actions.ts
  triggered: [
    {
      label: "Ton étape de fin : découverte 5",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => discover(db, state, controller, 5, "Chimil"),
    },
  ],
});

defineCard("The Mind Stone", {
  complete: true, // {T} : {W} lu par le moteur de mana ; indestructible lu sur la carte
  activated: [
    {
      label: "Harnacher The Mind Stone ({5}{W}, {T})",
      cost: { mana: "{5}{W}", tap: true },
      restriction: (_db, _s, inst) => (inst.harnessed ? "Déjà harnachée." : null),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.harnessed = true;
        log(state, "The Mind Stone est harnachée.");
      },
    },
  ],
  triggered: [
    {
      label: "∞ — Ton étape de fin : faire clignoter jusqu'à un autre permanent non-terrain à toi",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller && !!me.harnessed,
      resolve: ({ db, state, controller, source }) => {
        const options = mineOf(state, controller).filter((i) => i.iid !== source?.iid && !isLand(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "The Mind Stone : quel permanent exiler puis renvoyer ? (aucun = rien)", options, 0, 1, "pzFlicker");
      },
    },
  ],
});
defineChoice("pzFlicker", (db, state, _p, answer) => {
  if (answer.iids?.length) flicker(db, state, answer.iids);
});

// ───────────────────────── Créatures ─────────────────────────

/** « Combat jusqu'à une créature que tu ne contrôles pas » (cible choisie à la résolution). */
function mayFight(db: CardDb, state: GameState, controller: number, source: CardInstance | undefined, prompt: string) {
  if (source?.zone !== "battlefield") return;
  choose(state, controller, prompt, targetOptions(db, state, OPP_CREATURE, controller, source.iid), 0, 1, "pzFight", { src: source.iid });
}
defineChoice("pzFight", (db, state, _p, answer, data) => {
  if (answer.iids?.[0]) fight(db, state, data.src as string, answer.iids[0]);
});

const apexFight = ({ db, state, controller, source }: EffectCtx) => mayFight(db, state, controller, source, "Apex Altisaur : quelle créature combattre ? (aucune = pas de combat)");
defineCard("Apex Altisaur", {
  complete: true,
  triggered: [
    { label: "Arrive : combat jusqu'à une créature adverse", event: "etb", condition: self, resolve: apexFight },
    {
      label: "Rage : blessé, combat jusqu'à une créature adverse",
      event: "damage",
      // Des blessures simultanées (plusieurs bloqueurs) ne déclenchent la rage qu'une fois.
      condition: (_db, state, me, e) => e.target === me.iid && (e.amount ?? 0) > 0 && !state.triggers.some((t) => t.source === me.iid && t.label.includes("Rage")),
      resolve: apexFight,
    },
  ],
});

defineCard("Atzocan Seer", {
  complete: true, // mana de n'importe quelle couleur : lu par le moteur de mana
  activated: [
    {
      label: "Sacrifier : reprends une carte de Dinosaure de ton cimetière",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de Dinosaure de ton cimetière", where: (state, db, iid) => hasCreatureType(db, state, state.cards[iid], "Dinosaur") }],
      resolve: ({ state, targets }) => {
        const iid = targetCard(targets[0]);
        if (iid && state.cards[iid]?.zone === "graveyard") moveCard(state, iid, "hand");
      },
    },
  ],
});

defineCard("Bronzebeak Foragers", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pour chaque adversaire, exile jusqu'à un de ses permanents non-terrain",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone === "battlefield") foragersNext(db, state, controller, source.iid, opponents(state, controller));
      },
    },
    {
      label: "Quitte le champ de bataille : les cartes exilées reviennent",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, event }) => {
        for (const i of event.snapshot?.linked ?? []) if (state.cards[i]?.zone === "exile") putOnto(db, state, i, state.cards[i].owner);
      },
    },
  ],
  activated: [
    {
      label: "{X}{W} : une carte exilée de valeur X va au cimetière, tu gagnes X PV",
      cost: { mana: "{X}{W}" },
      checkTargets: (db, state, inst, _t, x) => ((inst.linked ?? []).some((i) => state.cards[i]?.zone === "exile" && cardData(db, state.cards[i]).cmc === x) ? null : "Aucune carte exilée avec cette valeur de mana."),
      resolve: ({ db, state, controller, source, x }) => {
        const options = (source?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile" && cardData(db, state.cards[i]).cmc === x);
        choose(state, controller, "Bronzebeak Foragers : quelle carte mettre au cimetière ?", options, 1, 1, "pzForagersBin", { x });
      },
    },
  ],
});
function foragersNext(db: CardDb, state: GameState, player: number, src: string, rest: number[]) {
  const me = alive(state, src);
  if (!me || !rest.length) return;
  const [o, ...others] = rest;
  const options = targetOptions(db, state, OPP_NONLAND, player, src).filter((i) => state.cards[i].controller === o);
  if (!options.length) return foragersNext(db, state, player, src, others);
  choose(state, player, `Bronzebeak Foragers : quel permanent de ${playerName(state, o)} exiler ? (aucun = rien)`, options, 0, 1, "pzForagers", { src, rest: others });
}
defineChoice("pzForagers", (db, state, player, answer, data) => {
  const src = data.src as string;
  const t = alive(state, answer.iids?.[0]);
  const me = alive(state, src);
  if (t && me) {
    log(state, `${me.name} exile ${t.name}.`);
    const iid = t.iid;
    moveCard(state, iid, "exile");
    if (state.cards[iid]?.zone === "exile") (me.linked ??= []).push(iid);
  }
  foragersNext(db, state, player, src, data.rest as number[]);
});
defineChoice("pzForagersBin", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  moveCard(state, iid, "graveyard");
  gainLife(state, player, data.x as number);
});

defineCard("Devil Dinosaur", {
  complete: true, // piétinement lu sur la carte
  statics: [
    {
      label: "Tes autres Dinosaures : +1/+1 et défense talismanique",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isDino(db, state, o),
      power: 1,
      toughness: 1,
      keywords: ["Hexproof"],
    },
  ],
});

defineCard("Dinosaurs on a Spaceship", {
  complete: true,
  activated: [suspend(4, "{3}{R}{W}")],
  statics: [
    {
      label: "Tes autres Dinosaures : +1/+1, vigilance et piétinement",
      appliesTo: (db, state, me, o) => o.iid !== me.iid && o.controller === me.controller && isDino(db, state, o),
      power: 1,
      toughness: 1,
      keywords: ["Vigilance", "Trample"],
    },
  ],
  triggered: [
    {
      label: "Marqueur de temps retiré : un Dinosaure 2/2 volant avec la célérité",
      event: "timeRemoved",
      condition: self,
      resolve: ({ state, source }) => void (source && make(state, source.owner, DINO_TOKEN)),
    },
  ],
});

defineCard("Emiel the Blessed", {
  complete: true,
  activated: [
    {
      label: "{3} : exile puis renvoie une autre créature à toi",
      cost: { mana: "{3}" },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ db, state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) flicker(db, state, [t.iid]);
      },
    },
  ],
  triggered: [
    {
      label: "Une autre créature arrive : payer {G/W} pour un marqueur +1/+1 (deux sur une Licorne)",
      event: "etb",
      condition: (db, state, me, e) => {
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.iid !== me.iid && o.controller === me.controller && o.zone === "battlefield" && isCreature(cardData(db, o));
      },
      resolve: ({ state, controller, event }) => {
        const o = alive(state, event.iid);
        if (o) askYesNo(state, controller, `Emiel : payer {G/W} pour des marqueurs +1/+1 sur ${o.name} ?`, "pzEmiel", { iid: o.iid });
      },
    },
  ],
});
defineChoice("pzEmiel", (db, state, player, answer, data) => {
  const o = alive(state, data.iid as string);
  if (!answer.yes || !o || !autoPay(db, state, player, "{G/W}")) return;
  addCounters(state, o.iid, "+1/+1", hasCreatureType(db, state, o, "Unicorn") ? 2 : 1);
});

// Etali : face avant.
defineCard("Etali, Primal Conqueror // Etali, Primal Sickness", {
  complete: true,
  activated: [
    {
      label: "{9}{G/P} : transformer Etali",
      cost: { mana: "{9}{G/P}" },
      sorcery: true,
      restriction: (_db, _s, inst) => (inst.transformed ? "Déjà transformé." : null),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        source.transformed = true;
        log(state, "Etali se transforme en Etali, Primal Sickness.");
      },
    },
  ],
  triggered: [
    {
      label: "Arrive : chaque joueur exile jusqu'à une carte non-terrain ; lance-les sans payer",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const found: string[] = [];
        const order = [controller, ...opponents(state, controller), ...state.players.filter((p) => !p.lost && p.id !== controller && !opponents(state, controller).includes(p.id)).map((p) => p.id)];
        for (const id of order) {
          const p = state.players[id];
          while (p.library.length) {
            const top = p.library[0];
            moveCard(state, top, "exile");
            const c = state.cards[top];
            log(state, `Etali : ${p.name} exile ${c.name}.`);
            if (!isLand(cardData(db, c))) {
              found.push(top);
              break;
            }
          }
        }
        choose(state, controller, "Etali : quels sorts lancer sans payer leur coût ?", found, 0, found.length, "pzEtali");
      },
    },
  ],
});
defineChoice("pzEtali", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "exile") castWithoutPaying(db, state, player, iid);
});
// Face arrière (une fois transformé).
defineCard("Etali, Primal Sickness", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : autant de marqueurs poison",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller, event }) => {
        if (event.player !== undefined && (event.amount ?? 0) > 0) addPoison(state, event.player, controller, event.amount!);
      },
    },
  ],
});

const ANY_TARGET: TargetSpec[] = [{ kind: "any", label: "Cible : une créature, un joueur ou un planeswalker" }];
defineCard("Flaming Tyrannosaurus", {
  complete: true, // menace lue sur la carte
  triggered: [
    {
      label: "Paradoxe : sort lancé d'ailleurs que de ta main, 3 blessures et un marqueur +1/+1",
      event: "cast",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid]?.castFrom && state.cards[e.iid].castFrom !== "hand",
      targets: ANY_TARGET,
      resolve: ({ db, state, source, targets }) => {
        if (!source) return;
        dealDamage(state, db, source, targets[0], 3);
        if (source.zone === "battlefield") addCounters(state, source.iid, "+1/+1", 1);
      },
    },
    {
      label: "Meurt : sa force en blessures à chaque adversaire",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        const snap = event.snapshot;
        if (!snap) return;
        const n = power(db, state, snap);
        for (const o of opponents(state, controller)) dealDamage(state, db, snap, { kind: "player", player: o }, n);
      },
    },
  ],
});

defineCard("Flickering Hound", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort de créature : fais clignoter jusqu'à une autre créature à toi",
      event: "cast",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iid && !!state.cards[e.iid] && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) => {
        const options = mineOf(state, controller).filter((i) => i.iid !== source?.iid && isCreature(cardData(db, i))).map((i) => i.iid);
        choose(state, controller, "Flickering Hound : quelle créature exiler puis renvoyer ? (aucune = rien)", options, 0, 1, "pzFlicker");
      },
    },
  ],
});

defineCard("Ghalta, Stampede Tyrant", {
  complete: true, // piétinement lu sur la carte
  triggered: [
    {
      label: "Arrive : mets autant de cartes de créature de ta main que tu veux sur le champ de bataille",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const options = state.players[controller].hand.filter((i) => isCreature(cardData(db, state.cards[i])));
        choose(state, controller, "Ghalta : quelles créatures de ta main faire arriver ?", options, 0, options.length, "pzGhalta");
      },
    },
  ],
});
defineChoice("pzGhalta", (db, state, player, answer) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "hand") putOnto(db, state, iid, player);
});

defineCard("Gishath, Sun's Avatar", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : révèle autant de cartes, mets les Dinosaures en jeu",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, controller, event }) => {
        const top = state.players[controller].library.slice(0, event.amount ?? 0);
        if (!top.length) return;
        log(state, `Gishath : ${playerName(state, controller)} révèle ${top.map((i) => state.cards[i].name).join(", ")}.`);
        const dinos = top.filter((i) => isCreature(cardData(db, state.cards[i])) && hasCreatureType(db, state, state.cards[i], "Dinosaur"));
        if (!dinos.length) return gishathBottom(state, controller, top);
        choose(state, controller, "Gishath : quels Dinosaures mettre sur le champ de bataille ?", dinos, 0, dinos.length, "pzGishath", { top });
      },
    },
  ],
});
function gishathBottom(state: GameState, player: number, ids: string[]) {
  const rest = ids.filter((i) => state.cards[i]?.zone === "library");
  shuffle(state, rest);
  for (const i of rest) moveCard(state, i, "library", "bottom");
  void player;
}
defineChoice("pzGishath", (db, state, player, answer, data) => {
  for (const iid of answer.iids ?? []) if (state.cards[iid]?.zone === "library") putOnto(db, state, iid, player);
  gishathBottom(state, player, data.top as string[]);
});

defineCard("Hunting Velociraptor", { complete: true }); // initiative lue ; rôde : game/costs.ts

defineCard("Kogla and Yidaro", {
  complete: true,
  triggered: [
    {
      label: "Arrive : piétinement et célérité, ou combat une créature adverse",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "battlefield") return;
        const canFight = targetOptions(db, state, OPP_CREATURE, controller, source.iid).length > 0;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Kogla and Yidaro : quel mode ?", modes: canFight ? ["Piétinement et célérité", "Combattre une créature adverse"] : ["Piétinement et célérité"], key: "pzKogla", data: { src: source.iid } });
      },
    },
  ],
  activated: [
    {
      label: "{2}{R}{G}, défausser : détruit jusqu'à un artefact ou enchantement, puis remélange et pioche",
      zone: "hand",
      cost: { mana: "{2}{R}{G}", discardSelf: true },
      resolve: ({ db, state, controller, source }) => {
        const options = targetOptions(db, state, ANY_ARTIFACT_ENCH, controller, source?.iid);
        if (!options.length) return koglaShuffle(db, state, controller, source?.iid);
        choose(state, controller, "Kogla and Yidaro : quel artefact ou enchantement détruire ? (aucun = rien)", options, 0, 1, "pzKoglaDestroy", { src: source?.iid });
      },
    },
  ],
});
function koglaShuffle(db: CardDb, state: GameState, player: number, iid: string | undefined) {
  const c = iid ? state.cards[iid] : undefined;
  if (c?.zone === "graveyard") {
    moveCard(state, c.iid, "library");
    shuffle(state, state.players[c.owner].library);
  }
  drawCards(state, player, 1);
  void db;
}
defineChoice("pzKoglaDestroy", (db, state, player, answer, data) => {
  if (answer.iids?.[0]) destroy(state, db, answer.iids[0]);
  koglaShuffle(db, state, player, data.src as string);
});
defineChoice("pzKogla", (db, state, player, answer, data) => {
  const me = alive(state, data.src as string);
  if (!me) return;
  if ((answer.mode ?? 0) === 0) me.grants.push("Trample", "Haste");
  else choose(state, player, "Kogla and Yidaro : quelle créature combattre ?", targetOptions(db, state, OPP_CREATURE, player, me.iid), 1, 1, "pzFight", { src: me.iid });
});

defineCard("Ravenous Tyrannosaurus", {
  complete: true, // dévorement 3 : ops.ts (à l'arrivée)
  triggered: [
    {
      label: "Attaque : sa force en blessures à jusqu'à une autre créature, l'excédent au contrôleur",
      event: "attacks",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (source?.zone !== "battlefield") return;
        const options = targetOptions(db, state, { kind: "creature", label: "une autre créature" }, controller, source.iid).filter((i) => i !== source.iid);
        choose(state, controller, "Ravenous Tyrannosaurus : quelle créature ? (aucune = rien)", options, 0, 1, "pzRavenous", { src: source.iid });
      },
    },
  ],
});
defineChoice("devour", (db, state, player, answer, data) => {
  const ids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player && i !== data.iid);
  for (const i of ids) sacrifice(state, i);
  if (ids.length && alive(state, data.iid as string)) addCounters(state, data.iid as string, "+1/+1", ids.length * ((data.n as number) || ids.length));
  void db;
});
defineChoice("pzRavenous", (db, state, _p, answer, data) => {
  const me = alive(state, data.src as string);
  const t = alive(state, answer.iids?.[0]);
  if (!me || !t) return;
  const n = power(db, state, me);
  const lethal = hasKeyword(db, state, me, "Deathtouch") ? 1 : Math.max(0, toughness(db, state, t) - t.damage);
  const owner = t.controller;
  dealDamage(state, db, me, { kind: "card", iid: t.iid }, Math.min(n, lethal));
  if (n > lethal) dealDamage(state, db, me, { kind: "player", player: owner }, n - lethal);
});

defineCard("Swooping Pteranodon", {
  complete: true, // vol et célérité lus sur la carte
  triggered: [
    {
      label: "Un Dinosaure volant arrive : prends une créature adverse jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => {
        if (e.iid === me.iid) return true;
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.zone === "battlefield" && o.controller === me.controller && isDino(db, state, o) && hasKeyword(db, state, o, "Flying");
      },
      targets: [OPP_CREATURE],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        if (t.controller !== controller) {
          t.borrowedFrom ??= t.controller;
          t.controller = controller;
          t.sick = true;
          log(state, `${playerName(state, controller)} prend le contrôle de ${t.name} jusqu'à la fin du tour.`);
        }
        t.tapped = false;
        t.grants.push("Flying", "Haste");
        delay(state, "pzPteroEnd", controller, { iid: t.iid });
      },
    },
  ],
});
defineChoice("pzPteroEnd", (db, state, player, _a, data) => {
  if (!alive(state, data.iid as string)) return;
  const lands = onBf(state).filter((i) => isLand(cardData(db, i))).map((i) => i.iid);
  choose(state, player, "Swooping Pteranodon : quel terrain inflige 3 blessures à la créature ?", lands, 1, 1, "pzPteroLand", { iid: data.iid });
});
defineChoice("pzPteroLand", (db, state, _p, answer, data) => {
  const land = alive(state, answer.iids?.[0]);
  const t = alive(state, data.iid as string);
  if (land && t) dealDamage(state, db, land, { kind: "card", iid: t.iid }, 3);
});

defineCard("The Tarrasque", {
  complete: true,
  statics: [{ label: "Célérité et ward {10} si elle a été lancée", appliesTo: (_db, _s, me, o) => me.iid === o.iid && !!me.wasCast, keywords: ["Haste"], ward: 10 }],
  triggered: [
    {
      label: "Attaque : combat une créature du joueur défenseur",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "creatureOpponent",
          label: "Cible : une créature du joueur défenseur",
          where: (state, _db, iid, src) => {
            const attack = state.combat?.attacks.find((a) => a.attacker === src);
            return !attack || state.cards[iid]?.controller === attack.defender;
          },
        },
      ],
      resolve: ({ db, state, source, targets }) => void fight(db, state, source?.iid, targetCard(targets[0])),
    },
  ],
});

defineCard("Topiary Stomper", {
  complete: true, // vigilance lue ; sept terrains : characteristics.ts
  triggered: [
    {
      label: "Arrive : cherche un terrain de base, mis engagé",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => /^Basic\b.*Land/.test(c.typeLine), { to: "battlefield", tapped: true, prompt: "Topiary Stomper : un terrain de base" }),
    },
  ],
});

defineCard("Trumpeting Carnosaur", {
  complete: true, // piétinement lu sur la carte
  triggered: [{ label: "Arrive : découverte 5", event: "etb", condition: self, resolve: ({ db, state, controller }) => discover(db, state, controller, 5, "Trumpeting Carnosaur") }],
  activated: [
    {
      label: "{2}{R}, défausser : 3 blessures à une créature ou un planeswalker",
      zone: "hand",
      cost: { mana: "{2}{R}", discardSelf: true },
      targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
      resolve: ({ db, state, source, targets }) => {
        if (source) dealDamage(state, db, source, targets[0], 3);
      },
    },
  ],
});

defineCard("Vaultborn Tyrant", {
  complete: true, // piétinement lu sur la carte
  triggered: [
    {
      label: "Une créature de force 4 ou plus arrive : +3 PV et pioche",
      event: "etb",
      condition: (db, state, me, e) => {
        if (e.iid === me.iid) return true;
        const o = e.iid ? state.cards[e.iid] : undefined;
        return !!o && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && power(db, state, o) >= 4;
      },
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 3);
        drawCards(state, controller, 1);
      },
    },
    {
      label: "Meurt (pas un jeton) : un jeton copie qui est aussi un artefact",
      event: "dies",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid && !e.snapshot?.isToken,
      resolve: ({ db, state, controller, event }) => {
        const snap = event.snapshot;
        if (!snap) return;
        const card = structuredClone(cardData(db, snap));
        const def: Card = { ...card, typeLine: card.typeLine.includes("Artifact") ? card.typeLine : `Artifact ${card.typeLine}`, layout: "copy" };
        for (const iid of createToken(state, controller, def, 1)) applyEtbRules(db, state, iid, 0);
        log(state, `${playerName(state, controller)} crée un jeton copie de ${card.name}.`);
      },
    },
  ],
});

defineCard("Wayward Swordtooth", { complete: true }); // ascension, terrain supplémentaire et interdiction : moteur

defineCard("Zacama, Primal Calamity", {
  complete: true, // portée, vigilance et piétinement lus sur la carte
  triggered: [
    {
      label: "Arrive (si lancé) : dégage tous tes terrains",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && !!me.wasCast,
      resolve: ({ db, state, controller }) => {
        for (const i of mineOf(state, controller)) if (i.tapped && isLand(cardData(db, i))) i.tapped = false;
      },
    },
  ],
  activated: [
    {
      label: "{2}{R} : 3 blessures à une créature",
      cost: { mana: "{2}{R}" },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ db, state, source, targets }) => {
        if (source) dealDamage(state, db, source, targets[0], 3);
      },
    },
    {
      label: "{2}{G} : détruit un artefact ou un enchantement",
      cost: { mana: "{2}{G}" },
      targets: [ANY_ARTIFACT_ENCH],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
    { label: "{2}{W} : gagne 3 PV", cost: { mana: "{2}{W}" }, resolve: ({ state, controller }) => gainLife(state, controller, 3) },
  ] as ActivatedAbility[],
});

// ───────────────────────── Enchantements ─────────────────────────

defineCard("Defense of the Heart", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire a trois créatures : sacrifie et cherche jusqu'à deux créatures",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && heartReady(db, state, me.controller),
      resolve: ({ db, state, controller, source }) => {
        if (!heartReady(db, state, controller)) return;
        if (source?.zone === "battlefield") sacrifice(state, source.iid);
        searchLibrary(db, state, controller, isCreature, { to: "battlefield", max: 2, prompt: "Defense of the Heart : jusqu'à deux créatures" });
      },
    },
  ],
});
const heartReady = (db: CardDb, state: GameState, player: number) => opponents(state, player).some((o) => mineOf(state, o).filter((i) => isCreature(cardData(db, i))).length >= 3);

defineCard("Sylvan Library", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de pioche : piocher deux cartes de plus, puis payer 4 PV ou les replacer",
      event: "drawStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Sylvan Library : piocher deux cartes de plus ?", "pzSylvanDraw", {}),
    },
  ],
});
defineChoice("pzSylvanDraw", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 2);
  const p = state.players[player];
  const drawn = p.hand.filter((i) => p.drawnIids?.includes(i));
  choose(state, player, "Sylvan Library : choisis deux cartes piochées ce tour (payer 4 PV ou remettre chacune)", drawn, 2, 2, "pzSylvanPick");
});
defineChoice("pzSylvanPick", (_db, state, player, answer) => {
  const picked = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  const max = Math.min(picked.length, Math.floor(Math.max(0, state.players[player].life) / 4));
  if (!max) return sylvanReturn(state, player, picked, []);
  ask(state, { kind: "choosePermanents", player, prompt: "Sylvan Library : lesquelles garder en payant 4 PV chacune ? (les autres retournent sur la bibliothèque)", options: picked, min: 0, max, key: "pzSylvanPay", data: { picked } });
});
defineChoice("pzSylvanPay", (_db, state, player, answer, data) => {
  const picked = (data.picked as string[]).filter((i) => state.cards[i]?.zone === "hand");
  sylvanReturn(state, player, picked, (answer.iids ?? []).filter((i) => picked.includes(i)));
});
function sylvanReturn(state: GameState, player: number, picked: string[], paid: string[]) {
  for (let k = 0; k < paid.length; k++) payLife(state, player, 4);
  const back = picked.filter((i) => !paid.includes(i));
  if (back.length === 2) {
    choose(state, player, "Sylvan Library : quelle carte mettre tout au-dessus de la bibliothèque ?", back, 1, 1, "pzSylvanTop", { back });
    return;
  }
  for (const i of back) moveCard(state, i, "library", "top");
}
defineChoice("pzSylvanTop", (_db, state, _p, answer, data) => {
  const back = (data.back as string[]).filter((i) => state.cards[i]?.zone === "hand");
  const first = answer.iids?.[0] ?? back[0];
  for (const i of [...back.filter((x) => x !== first), first]) if (state.cards[i]?.zone === "hand") moveCard(state, i, "library", "top");
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Spire Garden", {
  complete: true,
  etb: { tapped: true, untappedIf: (_db, state, controller) => opponents(state, controller).length >= 2 },
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const destroyWhere = (db: CardDb, state: GameState, test: (c: Card) => boolean) => {
  const ids = state.battlefield.filter((i) => test(cardData(db, state.cards[i])));
  for (const i of ids) destroy(state, db, i);
};

defineCard("Austere Command", {
  complete: true,
  spell: modalSpell({
    cost: "{4}{W}{W}",
    pick: 2,
    summary: "Choisis deux : détruire les artefacts, les enchantements, les créatures de valeur ≤ 3, les créatures de valeur ≥ 4.",
    modes: [
      { name: "Détruire tous les artefacts", targets: [], run: ({ db, state }) => destroyWhere(db, state, isArtifact) },
      { name: "Détruire tous les enchantements", targets: [], run: ({ db, state }) => destroyWhere(db, state, isEnchantment) },
      { name: "Détruire les créatures de valeur de mana 3 ou moins", targets: [], run: ({ db, state }) => destroyWhere(db, state, (c) => isCreature(c) && c.cmc <= 3) },
      { name: "Détruire les créatures de valeur de mana 4 ou plus", targets: [], run: ({ db, state }) => destroyWhere(db, state, (c) => isCreature(c) && c.cmc >= 4) },
    ],
  }),
});

defineCard("Archdruid's Charm", {
  complete: true,
  spell: modalSpell({
    cost: "{G}{G}{G}",
    pick: 1,
    instant: true,
    summary: "Chercher une créature ou un terrain ; marqueur et morsure ; exiler un artefact ou un enchantement.",
    modes: [
      {
        name: "Chercher une créature ou un terrain",
        targets: [],
        run: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => isCreature(c) || isLand(c), { to: "hand", reveal: true, prompt: "Archdruid's Charm : une créature ou un terrain (un terrain arrive engagé)", then: { key: "pzCharmLand", data: {} } }),
      },
      {
        name: "Marqueur +1/+1 et morsure",
        targets: FIGHT_TARGETS,
        run: ({ db, state }, t: Target[]) => {
          const mine = alive(state, targetCard(t[0]));
          if (!mine) return;
          addCounters(state, mine.iid, "+1/+1", 1);
          const foe = alive(state, targetCard(t[1]));
          if (foe) dealDamage(state, db, mine, { kind: "card", iid: foe.iid }, power(db, state, mine));
        },
      },
      {
        name: "Exiler un artefact ou un enchantement",
        targets: [ANY_ARTIFACT_ENCH],
        run: ({ state }, t: Target[]) => {
          const x = alive(state, targetCard(t[0]));
          if (x) moveCard(state, x.iid, "exile");
        },
      },
    ],
  }),
});
defineChoice("pzCharmLand", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand" || !isLand(cardData(db, state.cards[iid]))) return;
  putOnto(db, state, iid, player);
  if (state.cards[iid]) state.cards[iid].tapped = true;
});

defineCard("Vigorbloom Charm", {
  complete: true,
  spell: modalSpell({
    cost: "{G}{W}",
    pick: 1,
    instant: true,
    summary: "Protéger un permanent ; piocher et gagner 3 PV ; marqueur +1/+1 et combat.",
    modes: [
      {
        name: "Défense talismanique et indestructible",
        targets: [{ kind: "permanentYouControl", label: "Cible : un permanent que tu contrôles" }],
        run: ({ state }, t: Target[]) => {
          alive(state, targetCard(t[0]))?.grants.push("Hexproof", "Indestructible");
        },
      },
      {
        name: "Piocher une carte et gagner 3 PV",
        targets: [],
        run: ({ state, controller }) => {
          drawCards(state, controller, 1);
          gainLife(state, controller, 3);
        },
      },
      {
        name: "Marqueur +1/+1 et combat",
        targets: FIGHT_TARGETS,
        run: ({ db, state }, t: Target[]) => {
          const mine = alive(state, targetCard(t[0]));
          if (!mine) return;
          addCounters(state, mine.iid, "+1/+1", 1);
          fight(db, state, mine.iid, targetCard(t[1]));
        },
      },
    ],
  }),
});

spell(
  "Savage Order",
  {
    targets: [],
    summary: "Sacrifie une créature de force 4 ou plus : cherche un Dinosaure, indestructible jusqu'à ton prochain tour.",
    additional: { label: "une créature de force 4 ou plus", zone: "battlefield", filter: (db, state, inst) => isCreature(cardData(db, inst)) && power(db, state, inst) >= 4 },
    resolve: ({ db, state, controller }) =>
      searchLibrary(db, state, controller, (c) => isCreature(c) && (c.keywords.includes("Changeling") || /—.*\bDinosaur\b/.test(c.typeLine)), { to: "battlefield", prompt: "Savage Order : une carte de Dinosaure", then: { key: "pzSavage", data: {} } }),
  },
);
defineChoice("pzSavage", (_db, state, player, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) t.lasting = { until: player, keywords: [...(t.lasting?.keywords ?? []), "Indestructible"] };
});

const RECLAIM: TargetSpec = {
  kind: "yourGraveyardCard",
  label: "Cible : une carte de permanent de valeur de mana 3 ou moins dans ton cimetière",
  where: (state, db, iid) => {
    const c = cardData(db, state.cards[iid]);
    return isPermanent(c) && c.cmc <= 3;
  },
};
const reclaim = ({ db, state, controller, item, targets }: EffectCtx) => {
  const iid = targetCard(targets[0]);
  if (iid && state.cards[iid]?.zone === "graveyard") putOnto(db, state, iid, controller);
  if (item.iid && !item.copy && state.cards[item.iid]?.castFrom === "graveyard") {
    const options = targetOptions(db, state, RECLAIM, controller, item.iid);
    choose(state, controller, "Sevinne's Reclamation : copie — quelle autre carte renvoyer ? (aucune = pas de copie)", options, 0, 1, "pzReclaimCopy");
  }
};
defineCard("Sevinne's Reclamation", {
  complete: true,
  spell: {
    targets: [RECLAIM],
    summary: "Renvoie un permanent de valeur ≤ 3 du cimetière ; flashback {4}{W} (copie).",
    resolve: reclaim,
    alt: [{ key: "flashback", label: "Flashback {4}{W} (depuis le cimetière)", cost: "{4}{W}", targets: [RECLAIM], fromGraveyard: true, resolve: reclaim }],
  },
});
defineChoice("pzReclaimCopy", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") putOnto(db, state, iid, player);
});
