// Cartes du deck « Kaalia of the Vast » (bracket 3, Archidekt) : Anges, Démons et Dragons mis en jeu attaquants.
// Règles ajoutées au moteur : Gisela (ops.ts : doublement et prévention de moitié), Liesa (ops.ts : exil au lieu de mourir),
// Archfiend of Despair (ops.ts : pas de gain de vie), Bloodthirster (game/combat.ts), Grand Abolisher (game/lands.ts, verrou
// de Myrel), dissimulation « cloak » (faceDown.ward, ward.ts), folie de Shadowgrange Archfiend (ops.ts, events.ts).
import type { CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type AltCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, hasCreatureType, hasKeyword, isArtifact, isCreature, isLand, isLegendary, power } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump, searchLibrary } from "../effects.ts";
import { autoPay, castWithoutPaying } from "../game.ts";
import { askYesNo } from "../game/lands.ts";
import { dealDamage, destroy, drawCards, gainLife, lifeLostThisTurn, log, loseLife, mill, moveCard, opponents, payLife, playerName, random, sacrifice, shuffle, tokenDef, winGame } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, createTreasures, delay, filterMana, make, manifest, putOnto, reanimate, roomEntersUnlocked, doorOpen, self, targetCard, unlockDoor, whenUnlocked } from "./lib/index.ts";

const FAERIE_DRAGON = tokenDef("Faerie Dragon", "Token Creature — Faerie Dragon", 1, 1, ["U"], ["Flying"], "Flying");
const DEMON = tokenDef("Demon", "Token Creature — Demon", 6, 6, ["B"], ["Flying"], "Flying");

const d20 = (state: GameState, player: number): number => {
  const roll = Math.floor(random(state) * 20) + 1;
  log(state, `${playerName(state, player)} lance un d20 : ${roll}.`);
  return roll;
};

const ADK = ["Angel", "Demon", "Dragon"];
const isADK = (db: CardDb, state: GameState, inst: CardInstance) => isCreature(cardData(db, inst)) && ADK.some((t) => hasCreatureType(db, state, inst, t));

// ───────────────────────── Kaalia of the Vast ─────────────────────────

defineCard("Kaalia of the Vast", {
  complete: true,
  triggered: [
    {
      label: "Attaque un adversaire : un Ange, Démon ou Dragon de ta main arrive engagé et attaquant",
      event: "attacks",
      condition: (_db, state, me, e) => e.iid === me.iid && e.defender !== undefined && !state.combat?.attacks.find((a) => a.attacker === me.iid)?.planeswalker && isOpponent(state, me.controller, e.defender),
      resolve: ({ db, state, controller, event }) => {
        const options = state.players[controller].hand.filter((i) => isADK(db, state, state.cards[i]));
        if (!options.length) return;
        choose(state, controller, "Kaalia of the Vast : un Ange, un Démon ou un Dragon de ta main arrive engagé et attaquant (facultatif).", options, 0, 1, "kaKaalia", { defender: event.defender });
      },
    },
  ],
});
defineChoice("kaKaalia", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  putOnto(db, state, iid, player);
  const inst = alive(state, iid);
  if (!inst) return;
  inst.tapped = true;
  if (state.combat && data.defender !== undefined) state.combat.attacks.push({ attacker: iid, defender: data.defender as number });
  log(state, `${inst.name} arrive engagé et attaquant ${playerName(state, data.defender as number)}.`);
});

// ───────────────────────── Kaalia, Zenith Seeker ─────────────────────────

defineCard("Kaalia, Zenith Seeker", {
  complete: true,
  triggered: [
    {
      label: "Arrive : regarder six cartes, prendre un Ange, un Démon et/ou un Dragon, le reste dessous",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => {
        const top = state.players[controller].library.slice(0, 6);
        const options = top.filter((i) => ADK.some((t) => hasCreatureType(db, state, state.cards[i], t)));
        if (!options.length) return kaBottom(state, controller, top, []);
        choose(state, controller, "Kaalia, Zenith Seeker : révèle une carte d'Ange, de Démon et/ou de Dragon (une de chaque type au plus).", options, 0, Math.min(3, options.length), "kaSeeker", { top });
      },
    },
  ],
});
function kaBottom(state: GameState, player: number, top: string[], taken: string[]) {
  const rest = top.filter((i) => !taken.includes(i) && state.cards[i]?.zone === "library");
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random(state) * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  for (const iid of rest) moveCard(state, iid, "library", "bottom");
  log(state, `${playerName(state, player)} met ${rest.length} carte(s) au-dessous de sa bibliothèque dans un ordre aléatoire.`);
}
defineChoice("kaSeeker", (db, state, player, answer, data) => {
  const taken: string[] = [];
  const types = new Set<string>();
  for (const iid of answer.iids ?? []) {
    const t = ADK.find((ty) => hasCreatureType(db, state, state.cards[iid], ty) && !types.has(ty));
    if (!t || state.cards[iid]?.zone !== "library") continue;
    types.add(t);
    taken.push(iid);
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, player)} révèle ${state.cards[iid].name} et le met dans sa main.`);
  }
  kaBottom(state, player, data.top as string[], taken);
});

// ───────────────────────── Dragons ─────────────────────────

defineCard("Ancient Copper Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : d20, autant de Trésors",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller }) => createTreasures(state, controller, d20(state, controller)),
    },
  ],
});

defineCard("Ancient Gold Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : d20, autant de Dragons-Fées 1/1 volants",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, controller }) => void make(state, controller, FAERIE_DRAGON, d20(state, controller)),
    },
  ],
});

defineCard("Balefire Dragon", {
  complete: true,
  triggered: [
    {
      label: "Blessures de combat à un joueur : autant de blessures à chaque créature de ce joueur",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ db, state, source, event }) => {
        const victim = event.player;
        const n = event.amount ?? 0;
        if (victim === undefined || n <= 0) return;
        for (const c of battlefieldOf(state, victim)) if (isCreature(cardData(db, c))) dealDamage(state, db, source ?? null, { kind: "card", iid: c.iid }, n);
      },
    },
  ],
});

// Artifact offering : on sacrifie un artefact et on paie la différence des coûts de mana (couleur comprise).
const HELLKITE_COST = { generic: 7, red: 2 };
const offerKey = (db: CardDb, inst: CardInstance): [number, number] => {
  const cost = cardData(db, inst).manaCost ?? "";
  const g = [...cost.matchAll(/\{(\d+)\}/g)].reduce((n, m) => n + Number(m[1]), 0);
  const r = (cost.match(/\{R\}/g) ?? []).length;
  return [Math.min(g, HELLKITE_COST.generic), Math.min(r, HELLKITE_COST.red)];
};
const hellkiteAlts: AltCost[] = [];
for (let g = 0; g <= HELLKITE_COST.generic; g++)
  for (let r = 0; r <= HELLKITE_COST.red; r++)
    hellkiteAlts.push({
      key: `offer${g}_${r}`,
      label: `Offrande d'artefact (artefact de coût générique ${g}${r ? `, ${r} {R}` : ""}) : à la vitesse d'un éphémère`,
      cost: `${HELLKITE_COST.generic - g ? `{${HELLKITE_COST.generic - g}}` : ""}${"{R}".repeat(HELLKITE_COST.red - r)}` || "{0}",
      targets: [],
      instant: true,
      available: (db, state, player, inst) => inst.zone === "hand" && battlefieldOf(state, player).some((c) => isArtifact(cardData(db, c)) && offerKey(db, c).join() === `${g},${r}`),
      additional: { label: "un artefact à sacrifier", zone: "battlefield", filter: (db, _s, c) => isArtifact(cardData(db, c)) && offerKey(db, c).join() === `${g},${r}` },
    });
defineCard("Blast-Furnace Hellkite", {
  complete: true,
  spell: { targets: [], summary: "Offrande d'artefact : à lancer à la vitesse d'un éphémère en sacrifiant un artefact et en payant la différence des coûts de mana.", alt: hellkiteAlts, resolve: () => undefined },
  statics: [
    {
      label: "Les créatures qui attaquent tes adversaires ont la double initiative",
      appliesTo: (_db, state, me, other) => !!state.combat?.attacks.some((a) => a.attacker === other.iid && !a.planeswalker && isOpponent(state, me.controller, a.defender)),
      keywords: ["Double strike"],
    },
  ],
});

defineCard("Bloodthirster", {
  complete: true, // « ne peut pas attaquer un joueur déjà attaqué » : game/combat.ts
  triggered: [
    {
      label: "Blessures de combat à un joueur : dégager, phase de combat supplémentaire",
      event: "combatDamagePlayer",
      condition: self,
      resolve: ({ state, source }) => {
        if (source?.zone === "battlefield") source.tapped = false;
        state.extraCombat = (state.extraCombat ?? 0) + 1;
      },
    },
  ],
});

defineCard("Dragon Tempest", {
  complete: true,
  triggered: [
    {
      label: "Une créature volante arrive sous ton contrôle : célérité jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && state.cards[e.iid].zone === "battlefield" && isCreature(cardData(db, state.cards[e.iid])) && hasKeyword(db, state, state.cards[e.iid], "Flying"),
      resolve: ({ state, event }) => {
        if (event.iid && alive(state, event.iid)) grantUntilEndOfTurn(state, event.iid, "Haste");
      },
    },
    {
      label: "Un Dragon arrive sous ton contrôle : X blessures à n'importe quelle cible (X = tes Dragons)",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller && state.cards[e.iid].zone === "battlefield" && hasCreatureType(db, state, state.cards[e.iid], "Dragon"),
      targets: [{ kind: "any", label: "Cible : n'importe laquelle" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const x = battlefieldOf(state, controller).filter((c) => hasCreatureType(db, state, c, "Dragon")).length;
        if (targets[0] && x > 0) dealDamage(state, db, source ?? null, targets[0], x);
      },
    },
  ],
});

defineCard("Ryusei, the Falling Star", {
  complete: true,
  triggered: [
    {
      label: "Meurt : 5 blessures à chaque créature sans le vol",
      event: "dies",
      fromGraveyard: true,
      condition: self,
      resolve: ({ db, state, source }) => {
        for (const iid of [...state.battlefield]) {
          const c = state.cards[iid];
          if (c && isCreature(cardData(db, c)) && !hasKeyword(db, state, c, "Flying")) dealDamage(state, db, source ?? null, { kind: "card", iid }, 5);
        }
      },
    },
  ],
});

// ───────────────────────── Démons ─────────────────────────

defineCard("Archfiend of Despair", {
  complete: true, // « tes adversaires ne peuvent pas gagner de points de vie » : ops.ts (cantGainLife)
  triggered: [
    {
      label: "Début de chaque étape de fin : chaque adversaire perd autant de PV qu'il en a perdu ce tour-ci",
      event: "endStep",
      condition: (_db, state, _me, e) => e.player === state.activePlayer,
      resolve: ({ state, controller }) => {
        for (const p of opponents(state, controller)) {
          const n = lifeLostThisTurn(state, p);
          if (n > 0) loseLife(state, p, n);
        }
      },
    },
  ],
});

defineCard("Bloodgift Demon", {
  complete: true,
  triggered: [
    {
      label: "Entretien : un joueur pioche une carte et perd 1 PV",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        drawCards(state, t.player, 1);
        loseLife(state, t.player, 1);
      },
    },
  ],
});

defineCard("Burning-Rune Demon", {
  complete: true,
  triggered: [
    {
      label: "Arrive : chercher deux cartes de noms différents ; un adversaire en choisit une pour ta main, l'autre va au cimetière",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) =>
        searchLibrary(db, state, controller, (c) => c.name !== "Burning-Rune Demon", {
          to: "graveyard",
          max: 2,
          reveal: true,
          prompt: "Burning-Rune Demon : choisis exactement deux cartes de noms différents (ni l'une ni l'autre ne s'appelle Burning-Rune Demon).",
          then: { key: "kaBurningRune", data: {} },
        }),
    },
  ],
});
defineChoice("kaBurningRune", (_db, state, player, answer) => {
  const chosen = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "graveyard");
  if (!chosen.length) return;
  if (chosen.length !== 2 || state.cards[chosen[0]].name === state.cards[chosen[1]].name) {
    for (const i of chosen) moveCard(state, i, "library");
    shuffle(state, state.players[player].library);
    log(state, `Burning-Rune Demon : il faut exactement deux cartes de noms différents ; les cartes retournent dans la bibliothèque.`);
    return;
  }
  log(state, `Burning-Rune Demon : ${playerName(state, player)} révèle ${state.cards[chosen[0]].name} et ${state.cards[chosen[1]].name}.`);
  const foe = opponents(state, player)[0];
  if (foe === undefined) return void moveCard(state, chosen[0], "hand");
  choose(state, foe, "Burning-Rune Demon : choisis la carte qui ira dans la main de l'adversaire (l'autre reste au cimetière).", chosen, 1, 1, "kaBurningPick", { owner: player });
});
defineChoice("kaBurningPick", (_db, state, _p, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "hand");
    log(state, `${playerName(state, data.owner as number)} prend ${state.cards[iid].name} en main.`);
  }
});

defineCard("Rakdos, Patron of Chaos", {
  complete: true,
  triggered: [
    {
      label: "Ton étape de fin : un adversaire peut sacrifier deux permanents non-terrain non-jeton, sinon tu piocheras deux cartes",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const options = rakdosOptions(db, state, t.player);
        if (options.length < 2) return void drawCards(state, controller, 2);
        askYesNo(state, t.player, "Rakdos, Patron of Chaos : sacrifier deux permanents non-terrain et non-jeton ? (sinon l'adversaire pioche deux cartes)", "kaRakdos", { controller });
      },
    },
  ],
});
const rakdosOptions = (db: CardDb, state: GameState, player: number) => battlefieldOf(state, player).filter((c) => !isLand(cardData(db, c)) && !c.isToken).map((c) => c.iid);
defineChoice("kaRakdos", (db, state, player, answer, data) => {
  if (!answer.yes) return void drawCards(state, data.controller as number, 2);
  choose(state, player, "Rakdos, Patron of Chaos : choisis deux permanents non-terrain non-jeton à sacrifier.", rakdosOptions(db, state, player), 2, 2, "kaRakdosSac", { controller: data.controller });
});
defineChoice("kaRakdosSac", (_db, state, _p, answer) => {
  for (const iid of answer.iids ?? []) sacrifice(state, iid);
});

// Shadowgrange Archfiend : chaque adversaire sacrifie une créature de plus grande force ; on gagne autant de PV que la plus grande force sacrifiée.
defineCard("Shadowgrange Archfiend", {
  complete: true, // folie : ops.ts, events.ts
  triggered: [
    {
      label: "Arrive : chaque adversaire sacrifie une créature de plus grande force ; gagne autant de PV",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller }) => shadowStep(db, state, controller, opponents(state, controller), 0),
    },
  ],
});
function shadowStep(db: CardDb, state: GameState, controller: number, foes: string[] | number[], i: number, best = 0) {
  for (let k = i; k < foes.length; k++) {
    const foe = foes[k] as number;
    const mine = battlefieldOf(state, foe).filter((c) => isCreature(cardData(db, c)));
    if (!mine.length) continue;
    const top = Math.max(...mine.map((c) => power(db, state, c)));
    const tied = mine.filter((c) => power(db, state, c) === top).map((c) => c.iid);
    if (tied.length === 1) {
      sacrifice(state, tied[0]);
      best = Math.max(best, top);
      continue;
    }
    choose(state, foe, `Shadowgrange Archfiend : sacrifie une créature de force ${top}.`, tied, 1, 1, "kaShadow", { controller, foes, next: k + 1, best, top });
    return;
  }
  if (best > 0) gainLife(state, controller, best);
}
defineChoice("kaShadow", (db, state, _p, answer, data) => {
  const iid = answer.iids?.[0] ?? undefined;
  if (iid && alive(state, iid)) sacrifice(state, iid);
  shadowStep(db, state, data.controller as number, data.foes as number[], data.next as number, Math.max(data.best as number, data.top as number));
});
defineKeywordAbility("sgMadness", {
  label: "Folie : lancer pour {2}{B} et 8 PV, ou mettre au cimetière",
  event: "exiled",
  condition: () => false,
  resolve: ({ state, controller, event }) => {
    const c = state.cards[event.iid ?? ""];
    if (c?.zone !== "exile") return;
    askYesNo(state, controller, `Folie : lancer ${c.name} pour {2}{B} et 8 PV ?`, "kaSgMadness", { iid: c.iid });
  },
});
defineChoice("kaSgMadness", (db, state, player, answer, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "exile") return;
  if (!answer.yes || state.players[player].life < 8 || !autoPay(db, state, player, "{2}{B}")) return void moveCard(state, c.iid, "graveyard");
  payLife(state, player, 8);
  if (!castWithoutPaying(db, state, player, c.iid)) moveCard(state, c.iid, "graveyard");
});

// Sower of Discord : deux joueurs choisis à l'arrivée ; les blessures à l'un font perdre autant de PV à l'autre.
defineCard("Sower of Discord", {
  complete: true,
  triggered: [
    {
      label: "Arrive : choisir deux joueurs",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => {
        const alivePlayers = state.players.filter((p) => !p.lost).map((p) => p.id);
        const order = [...alivePlayers.filter((p) => isOpponent(state, controller, p)), ...alivePlayers.filter((p) => !isOpponent(state, controller, p))];
        if (!source || order.length < 2) return;
        if (order.length === 2) {
          source.chosenPlayers = order;
          log(state, `Sower of Discord : ${order.map((p) => playerName(state, p)).join(" et ")} sont choisis.`);
          return;
        }
        ask(state, { kind: "chooseMode", player: controller, prompt: "Sower of Discord : premier joueur choisi ?", modes: order.map((p) => playerName(state, p)), key: "kaSowerA", data: { iid: source.iid, order } });
      },
    },
    {
      label: "Des blessures sont infligées à un joueur choisi : l'autre perd autant de PV",
      event: "damage",
      condition: (_db, _s, me, e) => e.player !== undefined && !!me.chosenPlayers?.includes(e.player) && (e.amount ?? 0) > 0,
      resolve: ({ state, source, event }) => {
        const other = source?.chosenPlayers?.find((p) => p !== event.player);
        if (other === undefined || event.amount === undefined) return;
        log(state, `Sower of Discord : ${playerName(state, other)} perd ${event.amount} PV.`);
        loseLife(state, other, event.amount);
      },
    },
  ],
});
defineChoice("kaSowerA", (_db, state, player, answer, data) => {
  const order = data.order as number[];
  const first = order[answer.mode ?? 0];
  const rest = order.filter((p) => p !== first);
  ask(state, { kind: "chooseMode", player, prompt: "Sower of Discord : second joueur choisi ?", modes: rest.map((p) => playerName(state, p)), key: "kaSowerB", data: { iid: data.iid, first, rest } });
});
defineChoice("kaSowerB", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  const second = (data.rest as number[])[answer.mode ?? 0];
  if (!inst || inst.zone !== "battlefield") return;
  inst.chosenPlayers = [data.first as number, second];
  log(state, `Sower of Discord : ${playerName(state, data.first as number)} et ${playerName(state, second)} sont choisis.`);
});

defineCard("Vilis, Broker of Blood", {
  complete: true,
  activated: [
    {
      label: "{B}, payer 2 PV : une créature gagne -1/-1 jusqu'à la fin du tour",
      cost: { mana: "{B}", life: 2 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) pump(state, t.iid, -1, -1);
      },
    },
  ],
  triggered: [
    {
      label: "Tu perds des PV : pioche autant de cartes",
      event: "lifeLost",
      condition: (_db, _s, me, e) => e.player === me.controller && (e.amount ?? 0) > 0,
      resolve: ({ state, controller, event }) => void drawCards(state, controller, event.amount ?? 0),
    },
  ],
});

// ───────────────────────── Anges ─────────────────────────

defineCard("Gisela, Blade of Goldnight", { complete: true }); // doublement et prévention de moitié : ops.ts

defineCard("Liesa, Forgotten Archangel", {
  complete: true, // « une créature adverse qui mourrait est exilée » : ops.ts
  triggered: [
    {
      label: "Une autre de tes créatures non-jeton meurt : sa carte revient dans la main de son propriétaire au début de la prochaine étape de fin",
      event: "dies",
      condition: (db, _s, me, e) => !!e.snapshot && e.iid !== me.iid && e.snapshot.controller === me.controller && !e.snapshot.isToken && isCreature(cardData(db, e.snapshot)),
      resolve: ({ state, controller, event }) => {
        if (event.iid && state.cards[event.iid]?.zone === "graveyard") delay(state, "kaLiesaReturn", controller, { iid: event.iid });
      },
    },
  ],
});
defineChoice("kaLiesaReturn", (_db, state, _p, _a, data) => {
  const iid = data.iid as string;
  if (state.cards[iid]?.zone !== "graveyard") return;
  moveCard(state, iid, "hand");
  log(state, `${state.cards[iid].name} revient dans la main de son propriétaire (Liesa).`);
});

defineCard("Grand Abolisher", { complete: true }); // verrou de Myrel : game/costs.ts (sorts) et game/lands.ts (capacités)

// ───────────────────────── Sorts et enchantements ─────────────────────────

defineCard("Incarnation Technique", {
  complete: true,
  spell: {
    targets: [],
    summary: "Démonstration. Mets les cinq cartes du dessus de ta bibliothèque dans ton cimetière, puis fais revenir sur le champ de bataille une carte de créature de ton cimetière.",
    resolve: ({ db, state, controller }) => {
      mill(state, controller, 5);
      const options = state.players[controller].graveyard.filter((i) => isCreature(cardData(db, state.cards[i])));
      choose(state, controller, "Incarnation Technique : choisis une carte de créature de ton cimetière à faire revenir sur le champ de bataille.", options, 1, 1, "kaIncarnation");
    },
  },
  triggered: [
    {
      label: "Démonstration : tu peux copier ce sort ; si tu le fais, un adversaire de ton choix le copie aussi",
      event: "cast",
      fromGraveyard: true,
      condition: (_db, _s, me, e) => e.iid === me.iid,
      resolve: ({ state, controller, event }) => {
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (original) askYesNo(state, controller, "Démonstration : copier Incarnation Technique ?", "wDemonstrate", { id: original.id });
      },
    },
  ],
});
defineChoice("kaIncarnation", (db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid) reanimate(db, state, iid, player);
});

defineCard("Liliana's Contract", {
  complete: true,
  triggered: [
    {
      label: "Arrive : pioche quatre cartes et perds 4 PV",
      event: "etb",
      condition: self,
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 4);
        loseLife(state, controller, 4);
      },
    },
    {
      label: "Entretien : si tu contrôles quatre Démons de noms différents, tu gagnes la partie",
      event: "upkeep",
      condition: (db, state, me, e) => e.player === me.controller && demonNames(db, state, me.controller) >= 4,
      resolve: ({ db, state, controller }) => {
        if (demonNames(db, state, controller) >= 4) winGame(state, controller, "Liliana's Contract");
      },
    },
  ],
});
const demonNames = (db: CardDb, state: GameState, player: number) =>
  new Set(battlefieldOf(state, player).filter((c) => isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Demon")).map((c) => cardData(db, c).name)).size;

// Dissimulation (cloak) : la carte arrive face cachée, créature 2/2 avec ward {2}.
function cloak(db: CardDb, state: GameState, player: number) {
  const top = state.players[player].library[0];
  if (!top) return;
  const inst = manifest(db, state, player, top);
  if (!inst) return;
  inst.faceDown = { ...inst.faceDown, ward: 2 };
  log(state, `${playerName(state, player)} dissimule la carte du dessus de sa bibliothèque (ward {2}).`);
}
defineCard("Unexplained Absence", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pour chaque joueur, exile jusqu'à un permanent non-terrain qu'il contrôle ; son contrôleur dissimule alors la carte du dessus de sa bibliothèque (2/2 face cachée, ward {2}).",
    resolve: ({ db, state, controller }) =>
      absenceStep(db, state, controller, state.players.filter((p) => !p.lost).map((p) => p.id), 0, []),
  },
});
function absenceStep(db: CardDb, state: GameState, controller: number, players: number[], i: number, hit: number[]) {
  for (let k = i; k < players.length; k++) {
    const options = battlefieldOf(state, players[k]).filter((c) => !isLand(cardData(db, c))).map((c) => c.iid);
    if (!options.length) continue;
    choose(state, controller, `Unexplained Absence : exile jusqu'à un permanent non-terrain que ${playerName(state, players[k])} contrôle.`, options, 0, 1, "kaAbsence", { players, next: k + 1, hit, who: players[k] });
    return;
  }
  for (const p of hit) cloak(db, state, p);
}
defineChoice("kaAbsence", (db, state, controller, answer, data) => {
  const iid = answer.iids?.[0];
  const hit = [...(data.hit as number[])];
  if (iid && alive(state, iid)) {
    hit.push(state.cards[iid].controller);
    moveCard(state, iid, "exile");
  }
  absenceStep(db, state, controller, data.players as number[], data.next as number, hit);
});

// ───────────────────────── Salle : Unholy Annex // Ritual Chamber ─────────────────────────

defineCard("Unholy Annex // Ritual Chamber", {
  complete: true,
  spell: {
    targets: [],
    summary: "Salle : lance la moitié de ton choix ; l'autre porte se déverrouille plus tard, comme un rituel, en payant son coût.",
    alt: [{ key: "gallery", label: "Lancer Ritual Chamber {3}{B}{B}", cost: "{3}{B}{B}", targets: [] }],
    resolve: () => {},
  },
  activated: [unlockDoor(0, "{2}{B}", "Unholy Annex"), unlockDoor(1, "{3}{B}{B}", "Ritual Chamber")],
  triggered: [
    roomEntersUnlocked,
    {
      label: "Unholy Annex : étape de fin, pioche une carte ; avec un Démon, chaque adversaire perd 2 PV et tu gagnes 2 PV, sinon tu perds 2 PV",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller && doorOpen(me, 0),
      resolve: ({ db, state, controller }) => {
        drawCards(state, controller, 1);
        if (battlefieldOf(state, controller).some((c) => isCreature(cardData(db, c)) && hasCreatureType(db, state, c, "Demon"))) {
          for (const p of opponents(state, controller)) loseLife(state, p, 2);
          gainLife(state, controller, 2);
        } else loseLife(state, controller, 2);
      },
    } as TriggeredAbility,
    whenUnlocked(1, "Ritual Chamber : un Démon 6/6 noir volant", ({ state, controller }) => void make(state, controller, DEMON)),
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Fetid Heath", {
  complete: true,
  activated: [filterMana("{W/B}, {T} : ajoute {W}{W}", "{W/B}", ["W", "W"]), filterMana("{W/B}, {T} : ajoute {W}{B}", "{W/B}", ["W", "B"]), filterMana("{W/B}, {T} : ajoute {B}{B}", "{W/B}", ["B", "B"])],
});
defineCard("Graven Cairns", {
  complete: true,
  activated: [filterMana("{B/R}, {T} : ajoute {B}{B}", "{B/R}", ["B", "B"]), filterMana("{B/R}, {T} : ajoute {B}{R}", "{B/R}", ["B", "R"]), filterMana("{B/R}, {T} : ajoute {R}{R}", "{B/R}", ["R", "R"])],
});

defineCard("Mount Doom", {
  complete: true,
  activated: [
    // {T}, payer 1 PV : ajoute {B} ou {R} : lu par le compilateur (manaOptions).
    {
      label: "{1}{B}{R}, {T} : 1 blessure à chaque adversaire",
      cost: { mana: "{1}{B}{R}", tap: true },
      resolve: ({ db, state, controller, source }) => {
        for (const p of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: p }, 1);
      },
    },
    {
      label: "{5}{B}{R}, {T}, sacrifier Mount Doom et un artefact légendaire : garder jusqu'à deux créatures, détruire les autres (rituel)",
      cost: { mana: "{5}{B}{R}", tap: true, sacrificeSelf: true, sacrifice: { n: 1, label: "un artefact légendaire", filter: (db, _s, inst) => isArtifact(cardData(db, inst)) && isLegendary(cardData(db, inst)) } },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const options = state.battlefield.filter((i) => isCreature(cardData(db, state.cards[i])));
        if (!options.length) return;
        choose(state, controller, "Mount Doom : choisis jusqu'à deux créatures à garder ; les autres sont détruites.", options, 0, 2, "kaMountDoom");
      },
    },
  ],
});
defineChoice("kaMountDoom", (db, state, _p, answer) => {
  const keep = answer.iids ?? [];
  for (const iid of [...state.battlefield]) {
    const c = state.cards[iid];
    if (c && !keep.includes(iid) && isCreature(cardData(db, c))) destroy(state, db, iid);
  }
});
