// Cartes du deck isshin (bracket 3, Archidekt) : Isshin, Two Heavens as One, jetons engagés et attaquants.
// Le doublement d'Isshin est dans events.ts (throneExtras) ; combat supplémentaire d'All-Out Assault et
// Trouble in Pairs dans game/turns.ts ; verrou de Myrel dans game/costs.ts et game/lands.ts.
import { lookupCard, type Card, type CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, canBlock, cardData, hasCreatureType, hasKeyword, isCreature, isPlaneswalker, power, subtypes } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { addCounters, createToken, dealDamage, drawCards, gainLife, log, loseLife, moveCard, playerName, random, sacrifice, tokenDef } from "../ops.ts";
import { isOpponent } from "../teams.ts";
import type { CardInstance, GameState } from "../types.ts";
import { declareBlockers } from "../game/combat.ts";
import { askYesNo } from "../game/lands.ts";
import { alive, choose, copyTokens, delay, modalSpell, reanimate, takeControl, targetCard, createTreasures } from "./lib/index.ts";

const HUMAN = tokenDef("Human", "Token Creature — Human", 1, 1, ["W"]);
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const SOLDIER_RW = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["R", "W"], ["Haste"], "Haste");
const SOLDIER_ARTIFACT = tokenDef("Soldier", "Token Artifact Creature — Soldier", 1, 1, []);
const CAT = tokenDef("Cat", "Token Creature — Cat", 1, 1, ["W"], ["Lifelink"], "Lifelink");
const RABBIT = tokenDef("Rabbit", "Token Creature — Rabbit", 1, 1, ["W"]);
const REBEL = tokenDef("Rebel", "Token Creature — Rebel", 2, 2, ["R"]);
const WARRIOR = tokenDef("Warrior", "Token Creature — Warrior", 1, 1, ["R"]);
const CADET = tokenDef("Cadet", "Token Creature — Wizard Soldier", 2, 2, []);

const EXILE_AT_EOC = "ExileAtEndOfCombat";

const meSelf = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;
const youAttack = (_db: CardDb, _s: GameState, me: CardInstance, e: { player?: number }) => e.player === me.controller;

const inCombat = (state: GameState) => !!state.combat && ["declareAttackers", "declareBlockers", "firstStrikeDamage", "combatDamage", "endCombat"].includes(state.step);
const foesOf = (state: GameState, player: number) => state.players.filter((p) => !p.lost && isOpponent(state, player, p.id)).map((p) => p.id);

// ───────────────────────── Jetons engagés et attaquants ─────────────────────────

interface Spot {
  defender: number;
  planeswalker?: string;
}

/** Joueurs adverses (ou un seul) et leurs planeswalkers : ce qu'un jeton « attaquant » peut attaquer. */
function spots(db: CardDb, state: GameState, player: number, only?: number): Spot[] {
  const out: Spot[] = [];
  for (const d of only === undefined ? foesOf(state, player) : [only]) {
    out.push({ defender: d });
    for (const c of battlefieldOf(state, d)) if (isPlaneswalker(cardData(db, c))) out.push({ defender: d, planeswalker: c.iid });
  }
  return out;
}

const spotName = (state: GameState, s: Spot) => (s.planeswalker ? `${state.cards[s.planeswalker]?.name} (${playerName(state, s.defender)})` : playerName(state, s.defender));

function addAttackers(state: GameState, ids: string[], spot: Spot) {
  if (!state.combat) return;
  for (const iid of ids) if (state.cards[iid]?.zone === "battlefield") state.combat.attacks.push({ attacker: iid, defender: spot.defender, ...(spot.planeswalker ? { planeswalker: spot.planeswalker } : {}) });
}

/** Engage ces jetons et les fait attaquer ; s'il y a plusieurs défenseurs possibles, leur contrôleur choisit. */
export function sendToAttack(db: CardDb, state: GameState, player: number, ids: string[], only?: number) {
  for (const iid of ids) if (state.cards[iid]) state.cards[iid].tapped = true;
  if (!ids.length || !inCombat(state)) return;
  const options = spots(db, state, player, only);
  if (!options.length) return;
  if (options.length === 1) return addAttackers(state, ids, options[0]);
  const names = options.map((o) => spotName(state, o));
  const modes = ids.length > 1 ? [...names.map((n) => `Tous les jetons attaquent ${n}`), "Les répartir un par un"] : names.map((n) => `Attaquer ${n}`);
  ask(state, { kind: "chooseMode", player, prompt: `${state.cards[ids[0]].name} engagé et attaquant : qui attaquer ?`, modes, key: "isSpot", data: { ids, options, only, modes } } as never);
}

defineChoice("isSpot", (db, state, player, answer, data) => {
  const ids = data.ids as string[];
  const options = data.options as Spot[];
  const mode = answer.mode ?? 0;
  if (mode >= options.length) {
    for (const iid of ids) sendToAttack(db, state, player, [iid], data.only as number | undefined);
    return;
  }
  addAttackers(state, ids, options[mode]);
});

function attackingTokens(db: CardDb, state: GameState, player: number, def: Card, n: number, only?: number): string[] {
  if (n <= 0) return [];
  const ids = createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${ids.length} jeton(s) ${def.name}, engagé(s) et attaquant(s).`);
  sendToAttack(db, state, player, ids, only);
  return ids;
}

function makeTokens(state: GameState, player: number, def: Card, n: number) {
  if (n <= 0) return [];
  const ids = createToken(state, player, def, n);
  log(state, `${playerName(state, player)} crée ${ids.length} jeton(s) ${def.name}.`);
  return ids;
}

defineChoice("isSacrificeAtEnd", (_db, state, _p, _a, data) => {
  for (const iid of data.ids as string[]) if (state.cards[iid]?.zone === "battlefield") sacrifice(state, iid);
});

// ───────────────────────── Isshin et compagnie ─────────────────────────

defineCard("Isshin, Two Heavens as One", { complete: true }); // doublement : events.ts (throneExtras)

defineCard("Adeline, Resplendent Cathar", {
  complete: true,
  statics: [
    {
      label: "La force d'Adeline est égale au nombre de créatures que tu contrôles",
      appliesTo: (_db, _s, me, o) => o.iid === me.iid,
      power: (db, state, me) => battlefieldOf(state, me.controller).filter((i) => isCreature(cardData(db, i))).length,
    },
  ],
  triggered: [
    {
      label: "Tu attaques : pour chaque adversaire, un Humain 1/1 engagé et attaquant",
      event: "attackersDeclared",
      condition: youAttack,
      resolve: ({ db, state, controller }) => {
        for (const d of foesOf(state, controller)) attackingTokens(db, state, controller, HUMAN, 1, d);
      },
    },
  ],
});

defineCard("Ainok Strike Leader", {
  complete: true,
  triggered: [
    {
      label: "Attaque avec lui et/ou ton commandant : un Gobelin engagé et attaquant par adversaire",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && !!e.iids?.some((i) => i === me.iid || (state.cards[i]?.isCommander && state.cards[i].owner === me.controller)),
      resolve: ({ state, controller }) => {
        for (const d of foesOf(state, controller)) {
          const ids = createToken(state, controller, GOBLIN, 1);
          for (const iid of ids) state.cards[iid].tapped = true;
          if (inCombat(state)) addAttackers(state, ids, { defender: d });
        }
        log(state, `${playerName(state, controller)} crée des Gobelins engagés et attaquants.`);
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier : tes jetons de créature gagnent l'indestructible",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (c.isToken && isCreature(cardData(db, c))) grantUntilEndOfTurn(state, c.iid, "Indestructible");
      },
    },
  ],
});

defineCard("Alesha, Who Laughs at Fate", {
  complete: true,
  triggered: [
    { label: "Attaque : un marqueur +1/+1", event: "attacks", condition: meSelf, resolve: ({ state, source }) => source && state.cards[source.iid]?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1) },
    {
      label: "Raid : au début de ton étape de fin, renvoie une créature de ton cimetière de valeur de mana ≤ sa force",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && state.players[me.controller].attackCount?.turn === state.turn && state.players[me.controller].attackCount!.n > 0,
      targets: [
        {
          kind: "yourGraveyardCard",
          label: "Cible : une créature de ton cimetière (valeur de mana ≤ force d'Alesha)",
          where: (s, db, iid, src) => {
            const me = src ? s.cards[src] : undefined;
            return !!me && isCreature(cardData(db, s.cards[iid])) && (cardData(db, s.cards[iid]).cmc ?? 0) <= power(db, s, me);
          },
        },
      ],
      resolve: ({ db, state, controller, targets }) => {
        reanimate(db, state, targetCard(targets[0]), controller);
      },
    },
  ],
});

defineCard("All-Out Assault", {
  complete: true,
  statics: [
    {
      label: "Tes créatures gagnent +1/+1 et le contact mortel",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      power: 1,
      toughness: 1,
      keywords: ["Deathtouch"],
    },
  ],
  triggered: [
    {
      label: "Arrive : phase de combat supplémentaire, puis phase principale ; à ta prochaine attaque, dégage tes créatures",
      event: "etb",
      condition: meSelf,
      resolve: ({ state, controller }) => {
        if (state.activePlayer !== controller || (state.step !== "main1" && state.step !== "main2")) return;
        state.extraAfterMain = (state.extraAfterMain ?? 0) + 1;
        (state.assaultUntap ??= []).push(controller);
        log(state, "All-Out Assault : une phase de combat supplémentaire puis une phase principale.");
      },
    },
  ],
});

defineCard("Aurelia, the Law Above", {
  complete: true,
  triggered: [
    {
      label: "Un joueur attaque avec trois créatures ou plus : tu pioches",
      event: "attackersDeclared",
      condition: (_db, _s, _me, e) => (e.iids?.length ?? 0) >= 3,
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
    {
      label: "Un joueur attaque avec cinq créatures ou plus : 3 blessures à chaque adversaire, tu gagnes 3 PV",
      event: "attackersDeclared",
      condition: (_db, _s, _me, e) => (e.iids?.length ?? 0) >= 5,
      resolve: ({ db, state, controller, source }) => {
        for (const d of foesOf(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: d }, 3);
        gainLife(state, controller, 3);
      },
    },
  ],
});

defineCard("Aurelia, the Warleader", {
  complete: true,
  triggered: [
    {
      label: "Première attaque du tour : dégage tes créatures, phase de combat supplémentaire",
      event: "attacks",
      condition: (_db, state, me, e) => {
        if (e.iid !== me.iid || me.activations[`aur${state.turn}`]) return false;
        me.activations[`aur${state.turn}`] = 1;
        return true;
      },
      resolve: ({ db, state, controller }) => {
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) c.tapped = false;
        state.extraCombat = (state.extraCombat ?? 0) + 1;
      },
    },
  ],
});

// Myriade : une copie engagée et attaquante par autre adversaire, exilée à la fin du combat.
export function myriadNext(db: CardDb, state: GameState, player: number, source: string, rest: number[]) {
  const [d, ...more] = rest;
  if (d === undefined) return;
  askYesNo(state, player, `Myriade : créer une copie qui attaque ${playerName(state, d)} ?`, "isMyriad", { source, d, rest: more });
}
defineChoice("isMyriad", (db, state, player, answer, data) => {
  const src = alive(state, data.source as string);
  if (answer.yes && src) {
    const ids = copyTokens(db, state, player, src, 1);
    for (const iid of ids) state.cards[iid].grants.push(EXILE_AT_EOC);
    sendToAttack(db, state, player, ids, data.d as number);
  }
  myriadNext(db, state, player, data.source as string, data.rest as number[]);
});

defineCard("Battle Angels of Tyr", {
  complete: true,
  triggered: [
    {
      label: "Myriade",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller, source, event }) => {
        if (source) myriadNext(db, state, controller, source.iid, foesOf(state, controller).filter((d) => d !== event.defender));
      },
    },
    {
      label: "Blessures de combat à un joueur : piocher, Trésor, 3 PV selon qui a le plus",
      event: "combatDamagePlayer",
      condition: meSelf,
      resolve: ({ db, state, controller, event }) => {
        const p = event.player;
        if (p === undefined) return;
        const others = state.players.filter((q) => !q.lost && q.id !== p);
        const lands = (id: number) => battlefieldOf(state, id).filter((i) => cardData(db, i).typeLine.includes("Land")).length;
        if (others.every((q) => state.players[p].hand.length > q.hand.length)) drawCards(state, controller, 1);
        if (others.every((q) => lands(p) > lands(q.id))) createTreasures(state, controller, 1);
        if (others.every((q) => state.players[p].life > q.life)) gainLife(state, controller, 3);
      },
    },
  ],
});

// ── Brutal Hordechief : le contrôleur choisit les blocages ──

/** Demande au « maître des blocages » ce que bloque chaque créature de ce défenseur, puis déclare les blocages. */
function dictateStep(db: CardDb, state: GameState, dictator: number, defender: number, blockers: string[], blocks: { blocker: string; attacker: string }[]) {
  const attacks = state.combat!.attacks.filter((a) => a.defender === defender);
  const [iid, ...rest] = blockers;
  if (iid === undefined) {
    // Menace : un bloqueur seul n'est pas permis, on le retire.
    const final = blocks.filter((b) => !hasKeyword(db, state, state.cards[b.attacker], "Menace") || blocks.filter((o) => o.attacker === b.attacker).length > 1);
    declareBlockers(db, state, defender, final);
    const next = state.pending as { kind: string; player: number } | null;
    if (next?.kind === "declareBlockers" && isOpponent(state, dictator, next.player)) {
      state.pending = null;
      startDictation(db, state, dictator, next.player);
    }
    return;
  }
  const blocker = state.cards[iid];
  const options = blocker?.zone === "battlefield" ? attacks.filter((a) => state.cards[a.attacker]?.zone === "battlefield" && canBlock(db, state, blocker, state.cards[a.attacker])).map((a) => a.attacker) : [];
  if (!options.length) return dictateStep(db, state, dictator, defender, rest, blocks);
  if (options.length === 1) return dictateStep(db, state, dictator, defender, rest, [...blocks, { blocker: iid, attacker: options[0] }]);
  const modes = options.map((a) => `Bloque ${state.cards[a].name}`);
  ask(state, { kind: "chooseMode", player: dictator, prompt: `${blocker.name} (${playerName(state, defender)}) doit bloquer : quel attaquant ?`, modes, key: "isDictate", data: { defender, iid, rest, blocks, options, modes } } as never);
}
defineChoice("isDictate", (db, state, player, answer, data) => {
  const options = data.options as string[];
  dictateStep(db, state, player, data.defender as number, data.rest as string[], [...(data.blocks as { blocker: string; attacker: string }[]), { blocker: data.iid as string, attacker: options[answer.mode ?? 0] }]);
});
function startDictation(db: CardDb, state: GameState, dictator: number, defender: number) {
  dictateStep(db, state, dictator, defender, battlefieldOf(state, defender).filter((c) => !c.tapped && isCreature(cardData(db, c))).map((c) => c.iid), []);
}
/** Appelé à l'étape des bloqueurs (game/turns.ts). */
defineChoice("isDictateStart", (db, state, player, _a, data) => startDictation(db, state, player, data.defender as number));

defineCard("Brutal Hordechief", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures attaque : le joueur défenseur perd 1 PV, tu gagnes 1 PV",
      event: "attacks",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ state, controller, event }) => {
        if (event.defender === undefined) return;
        loseLife(state, event.defender, 1);
        gainLife(state, controller, 1);
      },
    },
  ],
  activated: [
    {
      label: "{3}{R/W}{R/W} : les créatures adverses bloquent ce tour-ci si possible, et tu choisis comment",
      cost: { mana: "{3}{R/W}{R/W}" },
      resolve: ({ state, controller }) => {
        state.blockDictator = { player: controller, turn: state.turn };
        log(state, `${playerName(state, controller)} choisira comment les créatures adverses bloquent ce tour-ci.`);
      },
    },
  ],
});

// ── Caesar ──
defineCard("Caesar, Legion's Emperor", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques : tu peux sacrifier une autre créature ; choisis alors deux effets",
      event: "attackersDeclared",
      condition: youAttack,
      resolve: ({ db, state, controller, source }) => {
        const options = battlefieldOf(state, controller).filter((i) => i.iid !== source?.iid && isCreature(cardData(db, i))).map((i) => i.iid);
        if (options.length) choose(state, controller, "Caesar : sacrifier une autre créature ? (aucune = non)", options, 0, 1, "isCaesarSac", { source: source?.iid });
      },
    },
  ],
});
const CAESAR = [
  { modes: ["soldiers", "draw"], label: "Deux Soldats attaquants + piocher une carte et perdre 1 PV" },
  { modes: ["soldiers", "damage"], label: "Deux Soldats attaquants + blessures (jetons) à un adversaire" },
  { modes: ["draw", "damage"], label: "Piocher une carte et perdre 1 PV + blessures (jetons) à un adversaire" },
];
defineChoice("isCaesarSac", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "battlefield") return;
  sacrifice(state, iid);
  const modes = CAESAR.map((m) => m.label);
  ask(state, { kind: "chooseMode", player, prompt: "Caesar : choisis deux effets", modes, key: "isCaesarModes", data: { modes, source: data.source } } as never);
});
function caesarDamage(db: CardDb, state: GameState, player: number, source: string | undefined, target: number) {
  const n = battlefieldOf(state, player).filter((i) => i.isToken && isCreature(cardData(db, i))).length;
  if (n > 0) dealDamage(state, db, source ? (state.cards[source] ?? null) : null, { kind: "player", player: target }, n);
}
defineChoice("isCaesarModes", (db, state, player, answer, data) => {
  const picked = CAESAR[answer.mode ?? 0].modes;
  if (picked.includes("soldiers")) attackingTokens(db, state, player, SOLDIER_RW, 2);
  if (picked.includes("draw")) {
    drawCards(state, player, 1);
    loseLife(state, player, 1);
  }
  if (picked.includes("damage")) {
    const foes = foesOf(state, player);
    if (foes.length === 1) return caesarDamage(db, state, player, data.source as string | undefined, foes[0]);
    const modes = foes.map((f) => playerName(state, f));
    ask(state, { kind: "chooseMode", player, prompt: "Caesar : quel adversaire reçoit les blessures ?", modes, key: "isCaesarTarget", data: { modes, foes, source: data.source } } as never);
  }
});
defineChoice("isCaesarTarget", (db, state, player, answer, data) => caesarDamage(db, state, player, data.source as string | undefined, (data.foes as number[])[answer.mode ?? 0]));

defineCard("Caustic Bronco", {
  complete: true,
  triggered: [
    {
      label: "Attaque : révèle la carte du dessus et prends-la ; perte de PV selon sa valeur de mana",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller, source }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        const saddled = !!alive(state, source?.iid)?.grants.includes("Saddled");
        const card = cardData(db, state.cards[top]);
        log(state, `${playerName(state, controller)} révèle ${card.name}.`);
        moveCard(state, top, "hand");
        const mv = card.cmc ?? 0;
        if (!mv) return;
        if (!saddled) loseLife(state, controller, mv);
        else for (const d of foesOf(state, controller)) loseLife(state, d, mv);
      },
    },
  ],
  activated: [
    {
      label: "Selle 3 (engager d'autres créatures de force totale 3 ou plus)",
      sorcery: true,
      cost: { tapCreatures: { n: 1, minPower: 3, label: "d'autres créatures de force totale 3 ou plus", filter: (db, _s, inst) => isCreature(cardData(db, inst)) && inst.name !== "Caustic Bronco" } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.grants.push("Saddled");
        log(state, `${me.name} est sellé jusqu'à la fin du tour.`);
      },
    },
  ],
});

const commanderInPlay = (state: GameState, player: number) => battlefieldOf(state, player).some((i) => i.isCommander);
const rollickTarget = [{ kind: "creature" as const, label: "Cible : une créature à exiler" }];
defineCard("Deadly Rollick", {
  complete: true,
  spell: {
    targets: rollickTarget,
    summary: "Exile la créature ciblée. Gratuit si tu contrôles un commandant.",
    alt: [{ key: "free", label: "Lancer sans payer son coût (tu contrôles un commandant)", cost: "", targets: rollickTarget, instant: true, available: (_db, state, player) => commanderInPlay(state, player) }],
    resolve: ({ state, targets }) => {
      const iid = targetCard(targets[0]);
      if (iid && state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "exile");
    },
  },
});

// ── Delina ──
function delinaRoll(db: CardDb, state: GameState, player: number, model: string) {
  const inst = state.cards[model];
  if (!inst || inst.zone !== "battlefield") return;
  const roll = Math.floor(random(state) * 20) + 1;
  log(state, `${playerName(state, player)} lance un d20 : ${roll}.`);
  const ids = copyTokens(db, state, player, inst, 1, true);
  for (const iid of ids) state.cards[iid].grants.push(EXILE_AT_EOC);
  sendToAttack(db, state, player, ids);
  if (roll >= 15) askYesNo(state, player, "Delina : lancer le dé à nouveau ?", "isDelina", { model });
}
defineChoice("isDelina", (db, state, player, answer, data) => {
  if (answer.yes) delinaRoll(db, state, player, data.model as string);
});
defineCard("Delina, Wild Mage", {
  complete: true,
  triggered: [
    {
      label: "Attaque : d20, copie engagée et attaquante d'une de tes créatures",
      event: "attacks",
      condition: meSelf,
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ db, state, controller, targets }) => {
        const t = targetCard(targets[0]);
        if (t) delinaRoll(db, state, controller, t);
      },
    },
  ],
});

defineCard("Furycalm Snarl", { complete: true, etb: { reveal: ["Mountain", "Plains"] } });
defineCard("Shineshadow Snarl", { complete: true, etb: { reveal: ["Plains", "Swamp"] } });

defineCard("General Kreat, the Boltbringer", {
  complete: true,
  triggered: [
    {
      label: "Des Gobelins que tu contrôles attaquent : un Gobelin 1/1 engagé et attaquant",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && !!e.iids?.some((i) => state.cards[i] && hasCreatureType(db, state, state.cards[i], "Goblin")),
      resolve: ({ db, state, controller }) => {
        attackingTokens(db, state, controller, GOBLIN, 1);
      },
    },
    {
      label: "Une autre de tes créatures arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => !!e.iid && e.iid !== me.iid && state.cards[e.iid]?.controller === me.controller && isCreature(cardData(db, state.cards[e.iid])),
      resolve: ({ db, state, controller, source }) => {
        for (const d of foesOf(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: d }, 1);
      },
    },
  ],
});

defineCard("Hero of Bladehold", {
  complete: true,
  triggered: [
    // Cri de guerre mis sur la pile en premier : il se résout après les jetons (ordre le plus avantageux).
    {
      label: "Cri de guerre : les autres attaquants gagnent +1/+0",
      event: "attacks",
      condition: meSelf,
      resolve: ({ state, source }) => {
        for (const a of state.combat?.attacks ?? []) {
          const c = alive(state, a.attacker);
          if (c && c.iid !== source?.iid) c.boost = [c.boost[0] + 1, c.boost[1]];
        }
      },
    },
    {
      label: "Attaque : deux Soldats 1/1 engagés et attaquants",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        attackingTokens(db, state, controller, SOLDIER, 2);
      },
    },
  ],
});

defineCard("Ingris Stingerquill", {
  complete: true,
  triggered: [
    {
      label: "Une de tes créatures attaque : elle inflige 1 blessure à chaque adversaire",
      event: "attacks",
      condition: (_db, state, me, e) => !!e.iid && state.cards[e.iid]?.controller === me.controller,
      resolve: ({ db, state, controller, event }) => {
        const src = event.iid ? (state.cards[event.iid] ?? null) : null;
        for (const d of foesOf(state, controller)) dealDamage(state, db, src, { kind: "player", player: d }, 1);
      },
    },
  ],
  activated: [
    {
      label: "{4} : un Cadet 2/2, puis tes créatures gagnent la célérité",
      cost: { mana: "{4}" },
      resolve: ({ db, state, controller }) => {
        makeTokens(state, controller, CADET, 1);
        for (const c of battlefieldOf(state, controller)) if (isCreature(cardData(db, c))) grantUntilEndOfTurn(state, c.iid, "Haste");
      },
    },
  ],
});

defineCard("Jacked Rabbit", {
  complete: true,
  etb: { counters: (_db, _s, _i, x) => x },
  triggered: [
    {
      label: "Ravenous : si X vaut 5 ou plus, pioche une carte",
      event: "etb",
      condition: meSelf,
      resolve: ({ state, controller, source }) => {
        if ((source?.castX ?? 0) >= 5) drawCards(state, controller, 1);
      },
    },
    {
      label: "Attaque : autant de Lapins que sa force",
      event: "attacks",
      condition: (db, state, me, e) => {
        if (e.iid !== me.iid) return false;
        e.amount = power(db, state, me);
        return true;
      },
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        makeTokens(state, controller, RABBIT, me ? power(db, state, me) : (event.amount ?? 0));
      },
    },
  ],
});

defineCard("Kellogg, Dangerous Mind", {
  complete: true,
  triggered: [{ label: "Attaque : un Trésor", event: "attacks", condition: meSelf, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
  activated: [
    {
      label: "Sacrifier cinq Trésors : contrôle d'une créature tant que tu contrôles Kellogg",
      sorcery: true,
      cost: { sacrifice: { n: 5, label: "cinq Trésors", filter: (db, _s, inst) => subtypes(cardData(db, inst)).includes("Treasure") } },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, controller, source, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        const kellogg = alive(state, source?.iid);
        if (c && kellogg && kellogg.controller === controller) takeControl(state, c, controller, kellogg.iid, { whileControlled: true });
      },
    },
  ],
});

defineCard("Leonin Warleader", {
  complete: true,
  triggered: [
    {
      label: "Attaque : deux Chats lien de vie engagés et attaquants",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        attackingTokens(db, state, controller, CAT, 2);
      },
    },
  ],
});

// ── Mishra (et sa fusion avec Phyrexian Dragon Engine) ──

const LOST_NAME = "Mishra, Lost to Phyrexia";
const LOST_TEXT =
  "Whenever Mishra, Lost to Phyrexia enters or attacks, choose three —\n• Target opponent discards two cards.\n• Mishra deals 3 damage to any target.\n• Destroy target artifact or planeswalker.\n• Creatures you control gain menace and trample until end of turn.\n• Creatures you don't control get -1/-1 until end of turn.\n• Create two tapped Powerstone tokens.";
const LOST: Card = { ...tokenDef(LOST_NAME, "Legendary Artifact Creature — Phyrexian Artificer", 9, 9, ["B", "R"], [], LOST_TEXT), layout: "meld", cmc: 7 };

function meld(state: GameState, player: number, mishra: CardInstance, engine: CardInstance) {
  const spot = state.combat?.attacks.find((a) => a.attacker === mishra.iid);
  for (const c of [mishra, engine]) c.flickering = true;
  moveCard(state, engine.iid, "exile");
  moveCard(state, mishra.iid, "exile");
  moveCard(state, mishra.iid, "battlefield");
  const now = state.cards[mishra.iid];
  now.controller = player;
  now.copied = LOST;
  now.mutatedUnder = [engine.iid];
  now.tapped = true;
  delete now.flickering;
  delete state.cards[engine.iid].flickering;
  log(state, `Mishra et le Dragon Engine fusionnent : ${LOST_NAME} arrive engagé et attaquant.`);
  if (spot) addAttackers(state, [now.iid], { defender: spot.defender, planeswalker: spot.planeswalker });
}

defineCard("Mishra, Claimed by Gix", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques : chaque adversaire perd X PV et tu gagnes X PV (X = attaquants)",
      event: "attackersDeclared",
      condition: youAttack,
      resolve: ({ db, state, controller, source }) => {
        const attacking = (state.combat?.attacks ?? []).map((a) => state.cards[a.attacker]).filter((c): c is CardInstance => c?.zone === "battlefield");
        const x = attacking.length;
        for (const d of foesOf(state, controller)) loseLife(state, d, x);
        gainLife(state, controller, x);
        const mishra = attacking.find((c) => c.iid === source?.iid);
        const engine = attacking.find((c) => cardData(db, c).name === "Phyrexian Dragon Engine" && !c.isToken);
        if (mishra && engine && !mishra.isToken && [mishra, engine].every((c) => c.controller === controller && c.owner === controller)) meld(state, controller, mishra, engine);
      },
    },
  ],
});

const LOST_MODES = [
  "Un adversaire ciblé se défausse de deux cartes",
  "3 blessures à n'importe quelle cible",
  "Détruire un artefact ou un planeswalker ciblé",
  "Tes créatures gagnent la menace et le piétinement",
  "Les créatures que tu ne contrôles pas gagnent -1/-1",
  "Créer deux Pierres de puissance engagées",
];
const POWERSTONE = tokenDef("Powerstone", "Token Artifact — Powerstone", null, null, [], [], "{T}: Add {C}. This mana can't be spent to cast a nonartifact spell.");

interface LostData {
  picked: number[];
  source?: string;
}
function lostAsk(state: GameState, player: number, data: LostData) {
  const left = LOST_MODES.map((_, i) => i).filter((i) => !data.picked.includes(i));
  const modes = left.map((i) => LOST_MODES[i]);
  ask(state, { kind: "chooseMode", player, prompt: `Mishra : choisis un effet (${data.picked.length + 1}/3)`, modes, key: "isLost", data: { ...data, left, modes } } as never);
}
/** Les cibles de chaque mode sont choisies à la résolution, dans l'ordre imprimé. */
function lostRun(db: CardDb, state: GameState, player: number, source: string | undefined, todo: number[]): void {
  const [m, ...rest] = todo;
  if (m === undefined) return;
  const src = source ? (state.cards[source] ?? null) : null;
  const next = (): void => lostRun(db, state, player, source, rest);
  if (m === 0 || m === 1) {
    const targets: { player?: number; iid?: string; label: string }[] = [
      ...state.players.filter((p) => !p.lost && (m === 1 || isOpponent(state, player, p.id))).map((p) => ({ player: p.id, label: p.name })),
      ...(m === 1 ? state.battlefield.map((i) => state.cards[i]).filter((c) => isCreature(cardData(db, c)) || isPlaneswalker(cardData(db, c))).map((c) => ({ iid: c.iid, label: `${c.name} (${playerName(state, c.controller)})` })) : []),
    ];
    const modes = targets.map((t) => t.label);
    ask(state, { kind: "chooseMode", player, prompt: LOST_MODES[m], modes, key: "isLostTarget", data: { m, rest, source, targets, modes } } as never);
    return;
  }
  if (m === 2) {
    const options = state.battlefield.filter((i) => cardData(db, state.cards[i]).typeLine.includes("Artifact") || isPlaneswalker(cardData(db, state.cards[i])));
    if (options.length) return void choose(state, player, LOST_MODES[2], options, 1, 1, "isLostDestroy", { rest, source });
    return next();
  }
  if (m === 3) for (const c of battlefieldOf(state, player)) if (isCreature(cardData(db, c))) grantUntilEndOfTurn(state, c.iid, "Menace", "Trample");
  if (m === 4) for (const i of state.battlefield) if (state.cards[i].controller !== player && isCreature(cardData(db, state.cards[i]))) state.cards[i].boost = [state.cards[i].boost[0] - 1, state.cards[i].boost[1] - 1];
  if (m === 5) for (const iid of makeTokens(state, player, POWERSTONE, 2)) state.cards[iid].tapped = true;
  next();
}
defineChoice("isLost", (db, state, player, answer, data) => {
  const picked = [...(data.picked as number[]), (data.left as number[])[answer.mode ?? 0]];
  if (picked.length < 3) return lostAsk(state, player, { picked, source: data.source as string | undefined });
  lostRun(db, state, player, data.source as string | undefined, [...picked].sort((a, b) => a - b));
});
defineChoice("isLostTarget", (db, state, player, answer, data) => {
  const t = (data.targets as { player?: number; iid?: string }[])[answer.mode ?? 0];
  const src = data.source ? (state.cards[data.source as string] ?? null) : null;
  if (data.m === 0 && t.player !== undefined) {
    const hand = state.players[t.player].hand;
    if (hand.length) choose(state, t.player, "Mishra : défausse deux cartes", [...hand], Math.min(2, hand.length), Math.min(2, hand.length), "isLostDiscard", { rest: data.rest, source: data.source, caster: player });
    else lostRun(db, state, player, data.source as string | undefined, data.rest as number[]);
    return;
  }
  dealDamage(state, db, src, t.iid ? { kind: "card", iid: t.iid } : { kind: "player", player: t.player! }, 3);
  lostRun(db, state, player, data.source as string | undefined, data.rest as number[]);
});
defineChoice("isLostDiscard", (db, state, _player, answer, data) => {
  for (const iid of answer.iids ?? []) moveCard(state, iid, "graveyard");
  lostRun(db, state, data.caster as number, data.source as string | undefined, data.rest as number[]);
});
defineChoice("isLostDestroy", (db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "battlefield" && !hasKeyword(db, state, state.cards[iid], "Indestructible")) moveCard(state, iid, "graveyard");
  lostRun(db, state, player, data.source as string | undefined, data.rest as number[]);
});

const lostTrigger = (event: "etb" | "attacks"): TriggeredAbility => ({
  label: "Arrive ou attaque : choisis trois effets",
  event,
  condition: meSelf,
  resolve: ({ state, controller, source }) => lostAsk(state, controller, { picked: [], source: source?.iid }),
});
defineCard(LOST_NAME, { complete: true, triggered: [lostTrigger("etb"), lostTrigger("attacks")] });

defineCard("Myrel, Shield of Argive", {
  complete: true, // le verrou pendant ton tour : game/costs.ts et game/lands.ts
  triggered: [
    {
      label: "Attaque : X Soldats artefacts (X = tes Soldats)",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        const x = battlefieldOf(state, controller).filter((i) => hasCreatureType(db, state, i, "Soldier")).length;
        makeTokens(state, controller, SOLDIER_ARTIFACT, x);
      },
    },
  ],
});

defineCard("Otharri, Suns' Glory", {
  complete: true,
  triggered: [
    {
      label: "Attaque : un marqueur d'expérience, puis un Rebelle engagé et attaquant par expérience",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        const p = state.players[controller];
        p.experience = (p.experience ?? 0) + 1;
        log(state, `${p.name} a ${p.experience} marqueur(s) d'expérience.`);
        attackingTokens(db, state, controller, REBEL, p.experience);
      },
    },
  ],
  activated: [
    {
      label: "{2}{R}{W}, engager un Rebelle : revenir du cimetière engagé",
      zone: "graveyard",
      cost: { mana: "{2}{R}{W}", tapCreatures: { n: 1, label: "un Rebelle dégagé", filter: (db, state, inst) => hasCreatureType(db, state, inst, "Rebel") } },
      resolve: ({ db, state, controller, source }) => {
        if (source && state.cards[source.iid]?.zone === "graveyard") reanimate(db, state, source.iid, controller, { tapped: true });
      },
    },
  ],
});

defineCard("Skyknight Vanguard", {
  complete: true,
  triggered: [
    {
      label: "Attaque : un Soldat 1/1 engagé et attaquant",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        attackingTokens(db, state, controller, SOLDIER, 1);
      },
    },
  ],
});

const troubleDraw = ({ state, controller }: { state: GameState; controller: number }) => {
  drawCards(state, controller, 1);
};
defineCard("Trouble in Pairs", {
  complete: true, // les tours supplémentaires adverses sautés : game/turns.ts
  triggered: [
    {
      label: "Un adversaire t'attaque avec deux créatures ou plus : pioche",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && (state.combat?.attacks ?? []).filter((a) => a.defender === me.controller && !a.planeswalker && e.iids?.includes(a.attacker)).length >= 2,
      resolve: troubleDraw,
    },
    {
      label: "Un adversaire pioche sa deuxième carte du tour : pioche",
      event: "draw",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && e.amount === 2,
      resolve: troubleDraw,
    },
    {
      label: "Un adversaire lance son deuxième sort du tour : pioche",
      event: "cast",
      condition: (_db, state, me, e) => e.player !== undefined && isOpponent(state, me.controller, e.player) && state.players[e.player].spellsCast === 2,
      resolve: troubleDraw,
    },
  ],
});

defineCard("Warren Warleader", {
  complete: true,
  spell: { targets: [], summary: "Progéniture {2} : une copie 1/1 en jeton.", alt: [{ key: "offspring", label: "Avec progéniture (+{2})", cost: "{4}{W}{W}", targets: [] }], resolve: () => undefined },
  triggered: [
    {
      label: "Progéniture : une copie 1/1",
      event: "etb",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.castMode === "offspring",
      resolve: ({ db, state, controller, source }) => {
        const card = source ? lookupCard(db, source.name) : undefined;
        if (card) createToken(state, controller, { ...card, power: "1", toughness: "1" }, 1);
      },
    },
    {
      label: "Tu attaques : un Lapin attaquant, ou tes attaquants gagnent +1/+1",
      event: "attackersDeclared",
      condition: youAttack,
      resolve: ({ state, controller }) => {
        const modes = ["Un Lapin 1/1 engagé et attaquant", "Tes créatures attaquantes gagnent +1/+1"];
        ask(state, { kind: "chooseMode", player: controller, prompt: "Warren Warleader", modes, key: "isWarleader", data: { modes } } as never);
      },
    },
  ],
});
defineChoice("isWarleader", (db, state, player, answer) => {
  if ((answer.mode ?? 0) === 0) {
    attackingTokens(db, state, player, RABBIT, 1);
    return;
  }
  for (const a of state.combat?.attacks ?? []) {
    const c = alive(state, a.attacker);
    if (c && c.controller === player) c.boost = [c.boost[0] + 1, c.boost[1] + 1];
  }
});

const mardu = modalSpell({
  cost: "{2}{W}",
  instant: true,
  pick: 1,
  combos: [[0], [1], [0, 1]],
  summary: "Choisis un effet (les deux si tu contrôles un commandant).",
  modes: [
    {
      name: "Autant de Guerriers 1/1 que de créatures du joueur ciblé",
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      run: ({ db, state, controller }, t) => {
        const who = t[0]?.kind === "player" ? t[0].player : undefined;
        if (who !== undefined) makeTokens(state, controller, WARRIOR, battlefieldOf(state, who).filter((i) => isCreature(cardData(db, i))).length);
      },
    },
    {
      name: "Blessures à une créature égales à tes créatures",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      run: ({ db, state, controller, source }, t) => {
        const iid = targetCard(t[0]);
        const n = battlefieldOf(state, controller).filter((i) => isCreature(cardData(db, i))).length;
        if (iid && state.cards[iid]?.zone === "battlefield" && n > 0) dealDamage(state, db, source ?? null, { kind: "card", iid }, n);
      },
    },
  ],
});
mardu.alt![1].available = (_db, state, player) => commanderInPlay(state, player);
defineCard("Will of the Mardu", { complete: true, spell: mardu });

defineCard("Zurgo Stormrender", {
  complete: true,
  triggered: [
    {
      label: "Mobilisation 1 : un Guerrier engagé et attaquant, sacrifié à la prochaine étape de fin",
      event: "attacks",
      condition: meSelf,
      resolve: ({ db, state, controller }) => {
        const ids = attackingTokens(db, state, controller, WARRIOR, 1);
        if (ids.length) delay(state, "isSacrificeAtEnd", controller, { ids });
      },
    },
    {
      label: "Un de tes jetons de créature quitte le champ de bataille : pioche s'il attaquait, sinon les adversaires perdent 1 PV",
      event: "leaves",
      condition: (db, state, me, e) => {
        const s = e.snapshot;
        if (!s?.isToken || s.controller !== me.controller || !isCreature(cardData(db, s))) return false;
        e.amount = inCombat(state) && state.combat!.attacks.some((a) => a.attacker === s.iid) ? 1 : 0;
        return true;
      },
      resolve: ({ state, controller, event }) => {
        if (event.amount) drawCards(state, controller, 1);
        else for (const d of foesOf(state, controller)) loseLife(state, d, 1);
      },
    },
  ],
});
