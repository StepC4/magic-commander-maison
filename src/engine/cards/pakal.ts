// Cartes du deck « Anim Pakal, Thousandth Moon » de Stéphane (ajout du 2026-12-05) : jetons, marqueurs +1/+1,
// protections, Soldats attaquants, salle (Room), dieu Iroas.
// Règles générales ajoutées au moteur pour ces cartes :
// - ops.ts : Mondrak / Elspeth (jetons doublés), Lae'zel (un marqueur de plus), Deanna Troi (marqueur à l'arrivée),
//   Iroas et Dolmen Gate (blessures prévenues aux attaquants), The Needs of the Many (blessures prévenues au joueur),
//   points de vie gagnés ce tour-ci, jetons et artefacts arrivés ce tour-ci ;
// - events.ts : Roaming Throne (déclenchement supplémentaire), Soldats de Basri Ket, emblème de Basri Ket ;
// - characteristics.ts / targets.ts : protection contre l'incolore (Giver of Runes), « ne peut pas être bloquée par
//   des créatures de cette couleur » et défense talismanique contre une couleur (Skrelv), Skrelv ne bloque pas ;
// - game.ts : Iroas (dévotion au rouge et au blanc d'au moins sept), sorts non-créature lancés ce tour-ci.
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, defineKeywordAbility, type ActivatedAbility, type SpellScript, type StaticAbility, type TriggeredAbility } from "../cardScripts.ts";
import { basePower, battlefieldOf, cardData, hasCreatureType, isArtifact, isCreature, isLand, isPlaneswalker, power, subtypes } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn, pump } from "../effects.ts";
import { applyEtbRules, askYesNo, autoPay } from "../game.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, lifeGainedThisTurn, log, loseLife, moveCard, nextPlayer, opponents, playerName, tokenDef } from "../ops.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, creaturesOf, filterMana, karoo, targetCard } from "./brago.ts";
import { unearth } from "./extra.ts";
import { choose, delay, scry, TREASURE } from "./urdragon.ts";
import { warpSpell } from "./animar.ts";

// ───────────────────────── Aides ─────────────────────────

const spell = (name: string, s: SpellScript) => defineCard(name, { complete: true, spell: s });
const mine = (me: CardInstance, c: CardInstance | undefined | null) => !!c && c.zone === "battlefield" && c.controller === me.controller;
const selfEvent = (_db: CardDb, _s: GameState, me: CardInstance, e: { iid?: string }) => e.iid === me.iid;

const GNOME = tokenDef("Gnome", "Token Artifact Creature — Gnome", 1, 1);
const SOLDIER = tokenDef("Soldier", "Token Creature — Soldier", 1, 1, ["W"]);
const ARTIFACT_SOLDIER = tokenDef("Soldier", "Token Artifact Creature — Soldier", 1, 1);
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const WARRIOR = tokenDef("Warrior", "Token Creature — Warrior", 1, 1, ["R"]);
const THOPTER = tokenDef("Thopter", "Token Artifact Creature — Thopter", 1, 1, [], ["Flying"]);
const TOY = tokenDef("Toy", "Token Artifact Creature — Toy", 1, 1, ["W"]);
const CAT = tokenDef("Cat", "Token Creature — Cat", 1, 1, ["W"]);
const FOOD = tokenDef("Food", "Token Artifact — Food", null, null, [], [], "{2}, {T}, Sacrifice this artifact: You gain 3 life.");
const ELDRAZI = tokenDef("Eldrazi", "Token Creature — Eldrazi", 10, 10);
const TOKENS: Record<string, Card> = { Gnome: GNOME, Soldier: SOLDIER, Warrior: WARRIOR };

const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];
const COLOR_WORDS = ["white", "blue", "black", "red", "green"];
const COLOR_LETTERS = ["W", "U", "B", "R", "G"];

/** Jusqu'à la fin de l'étape de fin de ce joueur ; renvoie le dernier tour où la carte est jouable. */
function untilYourNextEndStep(state: GameState, player: number): number {
  let turn = state.turn;
  let who = state.activePlayer;
  for (let guard = 0; who !== player && guard < 16; guard++) {
    who = nextPlayer(state, who);
    turn++;
  }
  return turn;
}

/** Les adversaires encore en jeu et leurs planeswalkers : défenseurs possibles pour des jetons « engagés et attaquants ». */
function defenderOptions(db: CardDb, state: GameState, controller: number, preferred?: { defender: number; planeswalker?: string }) {
  const out: { defender: number; planeswalker?: string; label: string }[] = [];
  for (const foe of opponents(state, controller)) {
    out.push({ defender: foe, label: playerName(state, foe) });
    for (const iid of state.battlefield) {
      const pw = state.cards[iid];
      if (pw && pw.controller === foe && isPlaneswalker(cardData(db, pw))) out.push({ defender: foe, planeswalker: iid, label: `${pw.name} (${playerName(state, foe)})` });
    }
  }
  if (preferred) {
    const k = out.findIndex((o) => o.defender === preferred.defender && o.planeswalker === preferred.planeswalker);
    if (k > 0) out.unshift(...out.splice(k, 1));
  }
  return out;
}

/** Le défenseur d'une créature qui attaque (pour que les jetons attaquent la même cible par défaut). */
function defenderOf(state: GameState, iid: string | undefined) {
  const a = state.combat?.attacks.find((x) => x.attacker === iid);
  return a ? { defender: a.defender, planeswalker: a.planeswalker } : undefined;
}

function spawnAttackers(db: CardDb, state: GameState, controller: number, token: string, n: number, preferred: { defender: number; planeswalker?: string } | undefined, sacrifice = false) {
  if (n <= 0 || !state.combat) return;
  const options = defenderOptions(db, state, controller, preferred);
  if (!options.length) return;
  const data = { token, n, sacrifice, options };
  if (options.length === 1) return attackWith(state, controller, data);
  ask(state, { kind: "chooseMode", player: controller, prompt: `Quel joueur ou planeswalker les jetons ${token} engagés et attaquants attaquent-ils ?`, modes: options.map((o) => o.label), key: "pkAttackTokens", data });
}

interface AttackData {
  token: string;
  n: number;
  sacrifice: boolean;
  options: { defender: number; planeswalker?: string }[];
}

function attackWith(state: GameState, controller: number, data: AttackData, mode = 0) {
  const target = data.options[mode] ?? data.options[0];
  if (!target || !state.combat) return;
  const ids = createToken(state, controller, TOKENS[data.token], data.n);
  for (const iid of ids) {
    const t = state.cards[iid];
    t.tapped = true;
    state.combat.attacks.push({ attacker: iid, defender: target.defender, ...(target.planeswalker ? { planeswalker: target.planeswalker } : {}) });
  }
  log(state, `${playerName(state, controller)} crée ${ids.length} jeton(s) ${data.token}, engagé(s) et attaquant(s).`);
  if (data.sacrifice) delay(state, "pkSacrifice", controller, { iids: ids });
}
defineChoice("pkAttackTokens", (_db, state, player, answer, data) => attackWith(state, player, data as unknown as AttackData, answer.mode ?? 0));
defineChoice("pkSacrifice", (_db, state, _p, _a, data) => {
  for (const iid of data.iids as string[]) {
    if (state.cards[iid]?.zone === "battlefield") moveCard(state, iid, "graveyard");
  }
});

/** Protection contre la couleur de son choix (ou l'incolore). */
function askProtection(state: GameState, player: number, iid: string, name: string, colorless = false) {
  const modes = colorless ? [...COLOR_NAMES, "Incolore"] : COLOR_NAMES;
  ask(state, { kind: "chooseMode", player, prompt: `${name} : protection contre quelle couleur${colorless ? " (ou l'incolore)" : ""} ?`, modes, key: "pkProtection", data: { iid } });
}
defineChoice("pkProtection", (_db, state, player, answer, data) => {
  const inst = alive(state, data.iid as string);
  const m = answer.mode ?? 0;
  if (!inst) return;
  const word = m >= COLOR_WORDS.length ? "colorless" : COLOR_WORDS[m];
  grantUntilEndOfTurn(state, inst.iid, `Protection from ${word}`);
  log(state, `${inst.name} a la protection contre ${word === "colorless" ? "l'incolore" : COLOR_NAMES[m].toLowerCase()} jusqu'à la fin du tour (${playerName(state, player)}).`);
});

const counterOn = (state: GameState, iid: string | null | undefined, n = 1) => {
  const c = alive(state, iid);
  if (c) addCounters(state, c.iid, "+1/+1", n);
  return c;
};

/** « Au début du combat de votre tour, mettez un marqueur +1/+1 sur une créature que vous contrôlez. » */
const combatCounter = (label: string): TriggeredAbility => ({
  label,
  event: "beginCombat",
  condition: (_db, _s, me, e) => e.player === me.controller,
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  resolve: ({ state, targets }) => void counterOn(state, targetCard(targets[0])),
});

const tokenEnters = (me: CardInstance, state: GameState, iid: string | undefined) => {
  const c = iid ? state.cards[iid] : undefined;
  return !!c && c.isToken && mine(me, c);
};

const creatureEnters = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined, other = true) => {
  const c = iid ? state.cards[iid] : undefined;
  return !!c && mine(me, c) && (!other || c.iid !== me.iid) && isCreature(cardData(db, c));
};

/** Capacité « une fois par tour » qui se déclenche : la condition la marque (Welcoming Vampire, Enduring Innocence). */
const oncePerTurn = (me: CardInstance, state: GameState): boolean => {
  void state;
  if (me.activations.pkOnce) return false; // les compteurs d'activation sont remis à zéro à chaque tour
  me.activations.pkOnce = 1;
  return true;
};

const smallCreatureEnters = (db: CardDb, state: GameState, me: CardInstance, iid: string | undefined) => {
  const c = iid ? state.cards[iid] : undefined;
  return !!c && c.iid !== me.iid && mine(me, c) && isCreature(cardData(db, c)) && power(db, state, c) <= 2;
};

// ───────────────────────── Anim Pakal et les jetons attaquants ─────────────────────────

defineCard("Anim Pakal, Thousandth Moon", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques avec des créatures non-Gnomes : un marqueur +1/+1, puis des Gnomes engagés et attaquants",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && (e.iids ?? []).some((i) => state.cards[i] && !hasCreatureType(db, state, state.cards[i], "Gnome")),
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        const x = me.counters["+1/+1"] ?? 0;
        const first = (event.iids ?? []).find((i) => state.cards[i] && !hasCreatureType(db, state, state.cards[i], "Gnome"));
        spawnAttackers(db, state, controller, "Gnome", x, defenderOf(state, first));
      },
    },
  ],
});

defineCard("Voice of Victory", {
  complete: true, // « vos adversaires ne peuvent pas lancer de sorts pendant votre tour » : géré par le moteur
  triggered: [
    {
      label: "Mobilisation 2 : deux Guerriers 1/1 rouges engagés et attaquants, sacrifiés à la prochaine étape de fin",
      event: "attacks",
      condition: selfEvent,
      resolve: ({ db, state, controller, source }) => spawnAttackers(db, state, controller, "Warrior", 2, defenderOf(state, source?.iid), true),
    },
  ],
});

defineKeywordAbility("basriSoldiers", {
  label: "Basri Ket : des Soldats engagés et attaquants",
  event: "attackersDeclared",
  condition: () => true,
  resolve: ({ db, state, controller, event }) => {
    const n = (event.iids ?? []).filter((i) => state.cards[i] && !state.cards[i].isToken).length;
    spawnAttackers(db, state, controller, "Soldier", n, defenderOf(state, event.iids?.[0]));
  },
});

defineKeywordAbility("basriEmblem", {
  label: "Emblème de Basri Ket : un Soldat, puis un marqueur +1/+1 sur chaque créature",
  event: "beginCombat",
  condition: () => true,
  resolve: ({ db, state, controller }) => {
    createToken(state, controller, SOLDIER, 1);
    for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
  },
});

defineCard("Basri Ket", {
  complete: true,
  activated: [
    {
      label: "+1 : un marqueur +1/+1 sur une créature ciblée, elle gagne l'indestructible jusqu'à la fin du tour",
      cost: { loyalty: 1 },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const c = counterOn(state, targetCard(targets[0]));
        if (c) grantUntilEndOfTurn(state, c.iid, "Indestructible");
      },
    },
    { label: "+1 : sans cible", cost: { loyalty: 1 }, resolve: () => {} },
    {
      label: "−2 : ce tour-ci, les créatures non-jetons qui attaquent créent autant de Soldats engagés et attaquants",
      cost: { loyalty: -2 },
      resolve: ({ state, controller }) => {
        state.players[controller].soldierTurn = state.turn;
        log(state, `${playerName(state, controller)} : ce tour-ci, chaque créature non-jeton qui attaque crée un Soldat engagé et attaquant (Basri Ket).`);
      },
    },
    {
      label: "−6 : emblème (début du combat : un Soldat, puis un marqueur +1/+1 sur chaque créature)",
      cost: { loyalty: -6 },
      resolve: ({ state, controller }) => {
        (state.players[controller].emblems ??= []).push("basri");
        log(state, `${playerName(state, controller)} obtient l'emblème de Basri Ket.`);
      },
    },
  ],
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Alibou, Ancient Witness", {
  complete: true,
  statics: [
    {
      label: "Tes autres créatures artefacts ont la célérité",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.iid !== me.iid && o.controller === me.controller && isCreature(cardData(db, o)) && isArtifact(cardData(db, o)),
      keywords: ["Haste"],
    },
  ],
  triggered: [
    {
      label: "Des créatures artefacts attaquent : blessures et regard égaux au nombre d'artefacts engagés",
      event: "attackersDeclared",
      condition: (db, state, me, e) => e.player === me.controller && (e.iids ?? []).some((i) => state.cards[i] && mine(me, state.cards[i]) && isCreature(cardData(db, state.cards[i])) && isArtifact(cardData(db, state.cards[i]))),
      targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const x = battlefieldOf(state, controller).filter((c) => c.tapped && isArtifact(cardData(db, c))).length;
        if (targets[0] && x > 0) dealDamage(state, db, source ?? null, targets[0], x);
        if (x > 0) scry(state, controller, x);
      },
    },
  ],
});

defineCard("Arabella, Abandoned Doll", {
  complete: true,
  triggered: [
    {
      label: "Attaque : chaque adversaire subit X blessures et tu gagnes X PV (X = créatures de force 2 ou moins)",
      event: "attacks",
      condition: selfEvent,
      resolve: ({ db, state, controller, source }) => {
        const x = creaturesOf(db, state, controller).filter((c) => power(db, state, c) <= 2).length;
        if (x <= 0) return;
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, x);
        gainLife(state, controller, x);
      },
    },
  ],
});

defineCard("Belladonna Took", {
  complete: true,
  triggered: [
    {
      label: "Un jeton arrive : 1er = 1 PV, 2e = piocher, 3e = marqueur +1/+1 sur chaque créature",
      event: "etb",
      condition: (_db, state, me, e) => tokenEnters(me, state, e.iid),
      resolve: ({ db, state, controller, source }) => {
        const me = source ? state.cards[source.iid] : undefined;
        if (!me) return;
        const n = (me.activations.belladonna ?? 0) + 1;
        me.activations.belladonna = n;
        if (n === 1) gainLife(state, controller, 1);
        else if (n === 2) drawCards(state, controller, 1);
        else if (n === 3) for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Bulwark Ox", {
  complete: true,
  triggered: [
    {
      label: "Attaque en étant sellé : un marqueur +1/+1 sur une créature ciblée",
      event: "attacks",
      condition: (_db, _s, me, e) => e.iid === me.iid && me.grants.includes("Saddled"),
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => void counterOn(state, targetCard(targets[0])),
    },
  ],
  activated: [
    {
      label: "Sacrifier : tes créatures avec des marqueurs gagnent la défense talismanique et l'indestructible",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          if (Object.values(c.counters).some((n) => n > 0)) grantUntilEndOfTurn(state, c.iid, "Hexproof", "Indestructible");
        }
      },
    },
    {
      label: "Selle 1 (engager d'autres créatures de force totale 1 ou plus)",
      sorcery: true,
      cost: { tapCreatures: { n: 1, minPower: 1, label: "d'autres créatures de force totale 1 ou plus", filter: (db, _s, inst) => isCreature(cardData(db, inst)) && inst.name !== "Bulwark Ox" } },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        me.grants.push("Saddled");
        log(state, `${me.name} est sellé jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Deanna Troi, Psychic Counsel", { complete: true }); // marqueur à l'arrivée : dans le moteur (ops.ts)

defineCard("Enduring Innocence", {
  complete: true,
  triggered: [
    {
      label: "Des créatures de force 2 ou moins arrivent : piocher (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => smallCreatureEnters(db, state, me, e.iid) && oncePerTurn(me, state),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
    {
      label: "Meurt : revient comme enchantement (pas une créature)",
      event: "dies",
      condition: (_db, _s, me, e) => e.iid === me.iid && !e.snapshot?.enchantmentOnly,
      fromGraveyard: true,
      resolve: ({ db, state, event }) => {
        const iid = event.iid;
        // « S'il était une créature » : une version déjà enchantement ne revient pas.
        if (!iid || state.cards[iid]?.zone !== "graveyard" || event.snapshot?.enchantmentOnly) return;
        moveCard(state, iid, "battlefield");
        const inst = state.cards[iid];
        inst.controller = inst.owner;
        inst.enchantmentOnly = true;
        applyEtbRules(db, state, iid, 0);
        log(state, `${inst.name} revient sur le champ de bataille : c'est un enchantement, plus une créature.`);
      },
    },
  ],
});

defineCard("Esper Sentinel", {
  complete: true,
  triggered: [
    {
      label: "Un adversaire lance son premier sort non-créature du tour : piocher à moins qu'il paie {X} (X = force)",
      event: "cast",
      condition: (db, state, me, e) => {
        const spellInst = e.iid ? state.cards[e.iid] : undefined;
        if (e.player === undefined || e.player === me.controller || !spellInst || isCreature(cardData(db, spellInst))) return false;
        const n = state.players[e.player].noncreatureCast;
        return n?.turn === state.turn && n.n === 1;
      },
      resolve: ({ db, state, controller, source, event }) => {
        const me = source ? state.cards[source.iid] : undefined;
        const x = me ? Math.max(0, power(db, state, me)) : 1;
        if (x <= 0 || event.player === undefined) return;
        askYesNo(state, event.player, `Esper Sentinel : payer {${x}} pour que ${playerName(state, controller)} ne pioche pas ?`, "pkEsperPay", { drawer: controller, x });
      },
    },
  ],
});
defineChoice("pkEsperPay", (db, state, player, answer, data) => {
  const x = data.x as number;
  if (answer.yes && autoPay(db, state, player, `{${x}}`)) {
    log(state, `${playerName(state, player)} paie {${x}}.`);
    return;
  }
  drawCards(state, data.drawer as number, 1);
  log(state, `${playerName(state, data.drawer as number)} pioche une carte (Esper Sentinel).`);
});

/** Une capacité qui donne la protection contre la couleur de son choix (Mother of Runes, Giver of Runes). */
const runes = (label: string, other: boolean, colorless: boolean): ActivatedAbility => ({
  label,
  cost: { tap: true },
  targets: [{ kind: "creatureYouControl", label: other ? "Cible : une autre créature que tu contrôles" : "Cible : une créature que tu contrôles", where: other ? (_s, _db, iid, src) => iid !== src : undefined }],
  resolve: ({ state, controller, source, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) askProtection(state, controller, t.iid, source?.name ?? "Protection", colorless);
  },
});
defineCard("Giver of Runes", { complete: true, activated: [runes("{T} : une autre créature que tu contrôles gagne la protection contre l'incolore ou contre une couleur de ton choix", true, true)] });
defineCard("Mother of Runes", { complete: true, activated: [runes("{T} : une créature que tu contrôles gagne la protection contre une couleur de ton choix", false, false)] });

defineCard("Goldnight Commander", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive : tes créatures gagnent +1/+1 jusqu'à la fin du tour",
      event: "etb",
      condition: (db, state, me, e) => creatureEnters(db, state, me, e.iid),
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) pump(state, c.iid, 1, 1);
        log(state, `Les créatures de ${playerName(state, controller)} gagnent +1/+1 jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Haliya, Guided by Light", {
  complete: true,
  spell: warpSpell("{W}", "Créature 3/3 ; distorsion {W}."),
  triggered: [
    {
      label: "Haliya, une autre créature ou un artefact arrive : gagner 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && mine(me, c) && (isCreature(cardData(db, c)) || isArtifact(cardData(db, c)));
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
    {
      label: "Étape de fin : piocher si tu as gagné 3 PV ou plus ce tour-ci",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && lifeGainedThisTurn(state, me.controller) >= 3,
      resolve: ({ state, controller }) => {
        if (lifeGainedThisTurn(state, controller) >= 3) drawCards(state, controller, 1);
      },
    },
  ],
});

defineCard("Inti, Seneschal of the Sun", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques : tu peux défausser une carte ; alors un marqueur +1/+1 et le piétinement sur une créature attaquante",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "Inti : défausser une carte ? (alors un marqueur +1/+1 et le piétinement sur une créature attaquante)", [...hand], 0, 1, "pkIntiDiscard", { source: source?.iid });
      },
    },
    {
      label: "Tu défausses : exile la carte du dessus, tu peux la jouer jusqu'à ta prochaine étape de fin",
      event: "toGraveyard",
      condition: (_db, state, me, e) =>
        e.player === me.controller &&
        e.from === "hand" &&
        !state.triggers.some((t) => t.source === me.iid && t.ability === "Inti, Seneschal of the Sun#t1"),
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player: controller, until: untilYourNextEndStep(state, controller) };
        log(state, `Inti : ${playerName(state, controller)} exile ${state.cards[top].name} et peut le jouer jusqu'à sa prochaine étape de fin.`);
      },
    },
  ],
});
defineChoice("pkIntiDiscard", (_db, state, player, answer, data) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "hand") return;
  log(state, `${playerName(state, player)} défausse ${state.cards[iid].name} (Inti).`);
  moveCard(state, iid, "graveyard");
  const attackers = (state.combat?.attacks ?? []).map((a) => a.attacker).filter((i) => state.cards[i]?.zone === "battlefield" && state.cards[i].controller === player);
  choose(state, player, "Inti : quelle créature attaquante reçoit un marqueur +1/+1 et le piétinement ?", attackers, 1, 1, "pkIntiTarget");
});
defineChoice("pkIntiTarget", (_db, state, _p, answer) => {
  const c = alive(state, answer.iids?.[0]);
  if (!c) return;
  addCounters(state, c.iid, "+1/+1", 1);
  grantUntilEndOfTurn(state, c.iid, "Trample");
});

defineCard("Krenko, Tin Street Kingpin", {
  complete: true,
  triggered: [
    {
      label: "Attaque : un marqueur +1/+1, puis autant de Gobelins 1/1 que sa force",
      event: "attacks",
      condition: selfEvent,
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        const n = Math.max(0, power(db, state, me));
        if (n > 0) createToken(state, controller, GOBLIN, n);
      },
    },
  ],
});

defineCard("Lae'zel, Vlaakith's Champion", { complete: true }); // un marqueur de plus : dans le moteur (ops.ts) ; « Choose a Background » : sans objet ici

defineCard("Loyal Apprentice", {
  complete: true,
  triggered: [
    {
      label: "Lieutenant — Début du combat : si tu contrôles ton commandant, un Thopter 1/1 volant avec la célérité",
      event: "beginCombat",
      condition: (_db, state, me, e) => e.player === me.controller && battlefieldOf(state, me.controller).some((c) => c.isCommander),
      resolve: ({ state, controller }) => {
        for (const iid of createToken(state, controller, THOPTER, 1)) grantUntilEndOfTurn(state, iid, "Haste");
      },
    },
  ],
});

defineCard("Luminarch Aspirant", { complete: true, triggered: [combatCounter("Début du combat : un marqueur +1/+1 sur une créature que tu contrôles")] });

defineCard("Molten Gatekeeper", {
  complete: true,
  activated: [unearth("{R}")],
  triggered: [
    {
      label: "Une autre créature arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => creatureEnters(db, state, me, e.iid),
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
      },
    },
  ],
});

defineCard("Mondrak, Glory Dominus", {
  complete: true, // jetons doublés : dans le moteur (ops.ts)
  activated: [
    {
      label: "{1}{W/P}{W/P}, sacrifier deux autres artefacts et/ou créatures : un marqueur d'indestructibilité sur Mondrak",
      cost: {
        mana: "{1}{W/P}{W/P}",
        sacrifice: { n: 2, label: "deux autres artefacts et/ou créatures", filter: (db, _s, inst) => inst.name !== "Mondrak, Glory Dominus" && (isArtifact(cardData(db, inst)) || isCreature(cardData(db, inst))) },
      },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "indestructible", 1);
      },
    },
  ],
});

defineCard("Ocelot Pride", {
  complete: true, // premier coup et lien de vie : mots-clés ; Ascend : géré ici
  triggered: [
    {
      label: "Étape de fin : si tu as gagné des PV, un Chat 1/1 ; avec la bénédiction de la cité, une copie de chaque jeton arrivé ce tour-ci",
      event: "endStep",
      condition: (_db, state, me, e) => e.player === me.controller && lifeGainedThisTurn(state, me.controller) > 0,
      resolve: ({ db, state, controller }) => {
        createToken(state, controller, CAT, 1);
        const p = state.players[controller];
        if (battlefieldOf(state, controller).length >= 10) p.blessing = true;
        if (!p.blessing) return;
        const entered = battlefieldOf(state, controller).filter((c) => c.isToken && c.enteredTurn === state.turn && c.token);
        for (const t of entered) createToken(state, controller, t.token!, 1);
        if (entered.length) log(state, `Bénédiction de la cité : ${playerName(state, controller)} copie ${entered.length} jeton(s).`);
        void db;
      },
    },
  ],
});

defineCard("Professional Face-Breaker", {
  complete: true,
  triggered: [
    {
      label: "Des créatures que tu contrôles infligent des blessures de combat à un joueur : un Trésor",
      event: "combatDamagePlayer",
      condition: (_db, state, me, e) =>
        !!e.iid &&
        state.cards[e.iid]?.controller === me.controller &&
        !state.triggers.some((t) => t.source === me.iid && t.ability === "Professional Face-Breaker#t0" && (t.data?.event as { player?: number } | undefined)?.player === e.player),
      resolve: ({ state, controller }) => {
        createToken(state, controller, TREASURE, 1);
        log(state, `${playerName(state, controller)} crée un Trésor.`);
      },
    },
  ],
  activated: [
    {
      label: "Sacrifier un Trésor : exiler la carte du dessus, tu peux la jouer ce tour-ci",
      cost: { sacrifice: { n: 1, label: "un Trésor", filter: (db, _s, inst) => cardData(db, inst).typeLine.includes("Treasure") } },
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library[0];
        if (!top) return;
        moveCard(state, top, "exile");
        state.cards[top].playable = { player: controller, until: state.turn };
        log(state, `${playerName(state, controller)} exile ${state.cards[top].name} et peut le jouer ce tour-ci.`);
      },
    },
  ],
});

defineCard("Roaming Throne", { complete: true, etb: { chooseType: true } }); // type choisi et déclenchement supplémentaire : dans le moteur (events.ts)

defineCard("Rosie Cotton of South Lane", {
  complete: true,
  triggered: [
    {
      label: "Arrive : créer un jeton Nourriture",
      event: "etb",
      condition: selfEvent,
      resolve: ({ state, controller }) => void createToken(state, controller, FOOD, 1),
    },
    {
      label: "Tu crées un jeton : un marqueur +1/+1 sur une autre créature que tu contrôles",
      event: "etb",
      condition: (_db, state, me, e) => tokenEnters(me, state, e.iid),
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, targets }) => void counterOn(state, targetCard(targets[0])),
    },
  ],
});

defineCard("Selfless Spirit", {
  complete: true,
  activated: [
    {
      label: "Sacrifier : tes créatures gagnent l'indestructible jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) grantUntilEndOfTurn(state, c.iid, "Indestructible");
        log(state, `Les créatures de ${playerName(state, controller)} gagnent l'indestructible.`);
      },
    },
  ],
});

defineCard("Sentinel Sarah Lyons", {
  complete: true,
  statics: [
    {
      label: "Si un artefact est arrivé sous ton contrôle ce tour-ci, tes créatures ont +2/+2",
      appliesTo: (db, state, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)) && state.players[me.controller].artifactTurn === state.turn,
      power: 2,
      toughness: 2,
    },
  ],
  triggered: [
    {
      label: "Bataillon : blessures égales au nombre d'artefacts à un joueur ciblé",
      event: "attackersDeclared",
      condition: (_db, _s, me, e) => e.player === me.controller && !!e.iids?.includes(me.iid) && (e.iids?.length ?? 0) >= 3,
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ db, state, controller, source, targets }) => {
        const n = battlefieldOf(state, controller).filter((c) => isArtifact(cardData(db, c))).length;
        if (targets[0] && n > 0) dealDamage(state, db, source ?? null, targets[0], n);
      },
    },
  ],
});

defineCard("Siege Veteran", {
  complete: true,
  triggered: [
    combatCounter("Début du combat : un marqueur +1/+1 sur une créature que tu contrôles"),
    {
      label: "Un autre Soldat non-jeton que tu contrôles meurt : un Soldat artefact 1/1 incolore",
      event: "dies",
      condition: (db, state, me, e) => {
        const s = e.snapshot;
        return !!s && e.iid !== me.iid && s.controller === me.controller && !s.isToken && isCreature(cardData(db, s)) && hasCreatureType(db, state, s, "Soldier");
      },
      resolve: ({ state, controller }) => void createToken(state, controller, ARTIFACT_SOLDIER, 1),
    },
  ],
});

defineCard("Skrelv, Defector Mite", {
  complete: true, // toxique 1 et « ne peut pas bloquer » : dans le moteur
  activated: [
    {
      label: "{W/P}, {T} : une autre créature gagne toxique 1 et la défense talismanique contre une couleur, et ne peut pas être bloquée par cette couleur",
      cost: { mana: "{W/P}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature que tu contrôles", where: (_s, _db, iid, src) => iid !== src }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        ask(state, { kind: "chooseMode", player: controller, prompt: "Skrelv : choisis une couleur.", modes: COLOR_NAMES, key: "pkSkrelv", data: { iid: t.iid } });
      },
    },
  ],
});
defineChoice("pkSkrelv", (_db, state, _p, answer, data) => {
  const t = alive(state, data.iid as string);
  const letter = COLOR_LETTERS[answer.mode ?? 0];
  if (!t) return;
  grantUntilEndOfTurn(state, t.iid, "Toxic", `HexproofFrom:${letter}`, `NoBlockBy:${letter}`);
  log(state, `${t.name} gagne toxique 1 et la défense talismanique contre ${COLOR_NAMES[answer.mode ?? 0].toLowerCase()} ; les créatures de cette couleur ne peuvent pas la bloquer.`);
});

defineCard("Soul Warden", {
  complete: true,
  triggered: [
    {
      label: "Une autre créature arrive : gagner 1 PV",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = e.iid ? state.cards[e.iid] : undefined;
        return !!c && c.zone === "battlefield" && c.iid !== me.iid && isCreature(cardData(db, c));
      },
      resolve: ({ state, controller }) => gainLife(state, controller, 1),
    },
  ],
});

defineCard("Welcoming Vampire", {
  complete: true,
  triggered: [
    {
      label: "Des créatures de force 2 ou moins arrivent : piocher (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => smallCreatureEnters(db, state, me, e.iid) && oncePerTurn(me, state),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
  ],
});

// ───────────────────────── Artefacts et enchantements ─────────────────────────

defineCard("Boros Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {R}{W}", "{1}", ["R", "W"])] });
karoo("Boros Garrison");

defineCard("Dolmen Gate", { complete: true }); // prévention des blessures de combat aux attaquants : dans le moteur (ops.ts)

defineCard("Idol of Oblivion", {
  complete: true,
  activated: [
    {
      label: "{T} : piocher une carte (seulement si tu as créé un jeton ce tour-ci)",
      cost: { tap: true },
      restriction: (_db, state, inst) => (state.players[inst.controller].tokenTurn === state.turn ? null : "Tu n'as pas créé de jeton ce tour-ci."),
      resolve: ({ state, controller }) => drawCards(state, controller, 1),
    },
    {
      label: "{8}, {T}, sacrifier : un jeton Eldrazi 10/10",
      cost: { mana: "{8}", tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => void createToken(state, controller, ELDRAZI, 1),
    },
  ],
});

defineCard("Iroas, God of Victory", {
  complete: true, // indestructible, prévention des blessures et dévotion : moteur
  statics: [
    {
      label: "Tes créatures ont la menace",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      keywords: ["Menace"],
    },
  ],
});

defineCard("Throne of the God-Pharaoh", {
  complete: true,
  triggered: [
    {
      label: "Étape de fin : chaque adversaire perd autant de PV que tu as de créatures engagées",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ db, state, controller }) => {
        const x = creaturesOf(db, state, controller).filter((c) => c.tapped).length;
        if (x <= 0) return;
        for (const o of opponents(state, controller)) loseLife(state, o, x);
        log(state, `Chaque adversaire de ${playerName(state, controller)} perd ${x} PV (Throne of the God-Pharaoh).`);
      },
    },
  ],
});

defineCard("Warleader's Call", {
  complete: true,
  statics: [
    {
      label: "Tes créatures ont +1/+1",
      appliesTo: (db, _s, me, o) => o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
      power: 1,
      toughness: 1,
    },
  ],
  triggered: [
    {
      label: "Une créature arrive : 1 blessure à chaque adversaire",
      event: "etb",
      condition: (db, state, me, e) => creatureEnters(db, state, me, e.iid, false),
      resolve: ({ db, state, controller, source }) => {
        for (const o of opponents(state, controller)) dealDamage(state, db, source ?? null, { kind: "player", player: o }, 1);
      },
    },
  ],
});

defineCard("Reconnaissance", {
  complete: true,
  activated: [
    {
      label: "{0} : retirer du combat une créature attaquante que tu contrôles et la dégager",
      cost: {},
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature attaquante que tu contrôles", where: (state, _db, iid) => !!state.combat?.attacks.some((a) => a.attacker === iid) }],
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (!c || !state.combat) return;
        state.combat.attacks = state.combat.attacks.filter((a) => a.attacker !== c.iid);
        state.combat.blocks = state.combat.blocks.filter((b) => b.attacker !== c.iid);
        if (c.tapped) {
          c.tapped = false;
          state.events.push({ kind: "untapped", iid: c.iid, player: c.controller });
        }
        log(state, `${c.name} est retirée du combat et dégagée.`);
      },
    },
  ],
});

// ───────────────────────── Terrains ─────────────────────────

defineCard("Abandoned Air Temple", {
  complete: true,
  etb: {
    tapped: true,
    untappedIf: (db, state, controller) => battlefieldOf(state, controller).some((i) => isLand(cardData(db, i)) && cardData(db, i).typeLine.includes("Basic")),
  },
  activated: [
    {
      label: "{3}{W}, {T} : un marqueur +1/+1 sur chaque créature que tu contrôles",
      cost: { mana: "{3}{W}", tap: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) addCounters(state, c.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Rugged Prairie", {
  complete: true,
  activated: [
    filterMana("{R/W}, {T} : ajouter {R}{R}", "{R/W}", ["R", "R"]),
    filterMana("{R/W}, {T} : ajouter {R}{W}", "{R/W}", ["R", "W"]),
    filterMana("{R/W}, {T} : ajouter {W}{W}", "{R/W}", ["W", "W"]),
  ],
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

spell("Boros Charm", {
  targets: [{ kind: "playerOrPlaneswalker", label: "Cible : un joueur ou un planeswalker" }],
  summary: "Mode 1 : 4 blessures à un joueur ou un planeswalker. Mode 2 : tes permanents gagnent l'indestructible. Mode 3 : une créature gagne la double initiative.",
  alt: [
    {
      key: "indestructible",
      label: "Lancer (mode 2 : tes permanents gagnent l'indestructible)",
      cost: "{R}{W}",
      targets: [],
      instant: true,
      resolve: ({ state, controller }) => {
        for (const iid of battlefieldOf(state, controller).map((c) => c.iid)) grantUntilEndOfTurn(state, iid, "Indestructible");
        log(state, `Les permanents de ${playerName(state, controller)} gagnent l'indestructible.`);
      },
    },
    {
      key: "doublestrike",
      label: "Lancer (mode 3 : une créature gagne la double initiative)",
      cost: "{R}{W}",
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      instant: true,
      resolve: ({ state, targets }) => {
        const c = alive(state, targetCard(targets[0]));
        if (c) grantUntilEndOfTurn(state, c.iid, "Double strike");
      },
    },
  ],
  resolve: ({ db, state, source, targets }) => {
    if (targets[0]) dealDamage(state, db, source ?? null, targets[0], 4);
  },
});

spell("Duty Beyond Death", {
  targets: [],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier une créature. Tes créatures gagnent l'indestructible, puis reçoivent un marqueur +1/+1.",
  resolve: ({ db, state, controller }) => {
    for (const c of creaturesOf(db, state, controller)) {
      grantUntilEndOfTurn(state, c.iid, "Indestructible");
      addCounters(state, c.iid, "+1/+1", 1);
    }
    log(state, `Les créatures de ${playerName(state, controller)} gagnent l'indestructible et un marqueur +1/+1.`);
  },
});

spell("Feat of Resistance", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "Un marqueur +1/+1 sur la créature, qui gagne la protection contre la couleur de ton choix jusqu'à la fin du tour.",
  resolve: ({ state, controller, targets }) => {
    const c = counterOn(state, targetCard(targets[0]));
    if (c) askProtection(state, controller, c.iid, "Feat of Resistance");
  },
});

spell("Kabira Takedown // Kabira Plateau", {
  targets: [{ kind: "creatureOrPlaneswalker", label: "Cible : une créature ou un planeswalker" }],
  summary: "Blessures égales au nombre de créatures que tu contrôles. Face arrière : terrain.",
  resolve: ({ db, state, controller, source, targets }) => {
    if (!targets[0]) return;
    const n = creaturesOf(db, state, controller).length;
    if (n > 0) dealDamage(state, db, source ?? null, targets[0], n);
  },
});

spell("Recommission", {
  targets: [
    {
      kind: "yourGraveyardCard",
      label: "Cible : une carte d'artefact ou de créature de valeur de mana 3 ou moins de ton cimetière",
      where: (state, db, iid) => {
        const c = cardData(db, state.cards[iid]);
        return (isArtifact(c) || isCreature(c)) && c.cmc <= 3;
      },
    },
  ],
  summary: "Renvoie l'artefact ou la créature sur le champ de bataille ; une créature arrive avec un marqueur +1/+1 de plus.",
  resolve: ({ db, state, controller, targets }) => {
    const iid = targetCard(targets[0]);
    if (!iid || state.cards[iid]?.zone !== "graveyard") return;
    moveCard(state, iid, "battlefield");
    const inst = state.cards[iid];
    if (!inst || inst.zone !== "battlefield") return;
    inst.controller = controller;
    applyEtbRules(db, state, iid, 0);
    if (isCreature(cardData(db, inst))) addCounters(state, iid, "+1/+1", 1);
    log(state, `${inst.name} revient sur le champ de bataille.`);
  },
});

const hexIndestructible = (state: GameState, iid: string) => grantUntilEndOfTurn(state, iid, "Hexproof", "Indestructible");

spell("Restoration Magic", {
  targets: [{ kind: "permanent", label: "Cible : un permanent" }],
  summary: "Étagé. Soigner {0} : un permanent gagne la défense talismanique et l'indestructible. Soigner+ {1} : de plus, tu gagnes 3 PV. Soigner++ {3}{W} : tes permanents gagnent la défense talismanique et l'indestructible, tu gagnes 6 PV.",
  alt: [
    {
      key: "cura",
      label: "Soigner+ ({1} en plus) : un permanent, et tu gagnes 3 PV",
      cost: "{1}{W}",
      targets: [{ kind: "permanent", label: "Cible : un permanent" }],
      instant: true,
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) hexIndestructible(state, t.iid);
        gainLife(state, controller, 3);
      },
    },
    {
      key: "curaga",
      label: "Soigner++ ({3}{W} en plus) : tes permanents, et tu gagnes 6 PV",
      cost: "{3}{W}{W}",
      targets: [],
      instant: true,
      resolve: ({ state, controller }) => {
        for (const c of battlefieldOf(state, controller)) hexIndestructible(state, c.iid);
        gainLife(state, controller, 6);
      },
    },
  ],
  resolve: ({ state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (t) hexIndestructible(state, t.iid);
  },
});

spell("Sejiri Shelter // Sejiri Glacier", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "La créature gagne la protection contre la couleur de ton choix jusqu'à la fin du tour. Face arrière : terrain.",
  resolve: ({ state, controller, targets }) => {
    const c = alive(state, targetCard(targets[0]));
    if (c) askProtection(state, controller, c.iid, "Sejiri Shelter");
  },
});

spell("Shields Up!", {
  targets: [{ kind: "artifactOrCreatureYouControl", label: "Cible : un artefact ou une créature que tu contrôles" }],
  summary: "La cible gagne la défense talismanique et l'indestructible ; une créature reçoit un marqueur +1/+1.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    hexIndestructible(state, t.iid);
    if (isCreature(cardData(db, t))) addCounters(state, t.iid, "+1/+1", 1);
  },
});

spell("Spectacular Tactics", {
  targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
  summary: "Mode 1 : un marqueur +1/+1 sur une créature que tu contrôles, qui gagne la défense talismanique. Mode 2 : détruis une créature de force 4 ou plus.",
  alt: [
    {
      key: "destroy",
      label: "Lancer (mode 2 : détruire une créature de force 4 ou plus)",
      cost: "{1}{W}",
      targets: [{ kind: "creature", label: "Cible : une créature de force 4 ou plus", where: (state, db, iid) => power(db, state, state.cards[iid]) >= 4 }],
      instant: true,
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
  resolve: ({ state, targets }) => {
    const c = counterOn(state, targetCard(targets[0]));
    if (c) grantUntilEndOfTurn(state, c.iid, "Hexproof");
  },
});

spell("Take Up the Shield", {
  targets: [{ kind: "creature", label: "Cible : une créature" }],
  summary: "Un marqueur +1/+1 sur la créature, qui gagne le lien de vie et l'indestructible jusqu'à la fin du tour.",
  resolve: ({ state, targets }) => {
    const c = counterOn(state, targetCard(targets[0]));
    if (c) grantUntilEndOfTurn(state, c.iid, "Lifelink", "Indestructible");
  },
});

spell("The Needs of the Many", {
  targets: [],
  additional: { label: "une créature à sacrifier", zone: "battlefield", filter: (db, _s, inst) => isCreature(cardData(db, inst)) },
  summary: "Coût supplémentaire : sacrifier une créature. Tes créatures et toi gagnez la défense talismanique, tes créatures l'indestructible ; les blessures qui te seraient infligées sont prévenues ce tour-ci. Exile ce sort.",
  resolve: ({ db, state, controller, item }) => {
    for (const c of creaturesOf(db, state, controller)) hexIndestructible(state, c.iid);
    const p = state.players[controller];
    p.hexproofTurn = state.turn;
    p.preventTurn = state.turn;
    log(state, `${playerName(state, controller)} et ses créatures gagnent la défense talismanique ; les blessures qu'il subirait sont prévenues ce tour-ci.`);
    void db;
    if (item.iid && state.cards[item.iid]?.zone === "stack") moveCard(state, item.iid, "exile");
  },
});

// ───────────────────────── Planeswalker : Elspeth ─────────────────────────

defineCard("Elspeth, Storm Slayer", {
  complete: true, // jetons doublés : dans le moteur (ops.ts)
  activated: [
    {
      label: "+1 : un Soldat 1/1 blanc",
      cost: { loyalty: 1 },
      resolve: ({ state, controller }) => void createToken(state, controller, SOLDIER, 1),
    },
    {
      label: "0 : un marqueur +1/+1 sur chaque créature que tu contrôles ; elles gagnent le vol jusqu'à ton prochain tour",
      cost: { loyalty: 0 },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) {
          addCounters(state, c.iid, "+1/+1", 1);
          c.lasting = { until: controller, keywords: [...(c.lasting?.keywords ?? []), "Flying"], boost: c.lasting?.boost };
        }
      },
    },
    {
      label: "−3 : détruire une créature d'un adversaire de valeur de mana 3 ou plus",
      cost: { loyalty: -3 },
      targets: [{ kind: "creatureOpponent", label: "Cible : une créature d'un adversaire de valeur de mana 3 ou plus", where: (state, db, iid) => cardData(db, state.cards[iid]).cmc >= 3 }],
      resolve: ({ db, state, targets }) => {
        const t = targetCard(targets[0]);
        if (t) destroy(state, db, t);
      },
    },
  ],
});

// ───────────────────────── Salle : Dollmaker's Shop // Porcelain Gallery ─────────────────────────

const doorOpen = (me: CardInstance, door: 0 | 1) => (me.doors ? me.doors[door] : door === 1 ? me.castMode === "gallery" : me.castMode !== "gallery");

const unlock = (door: 0 | 1, cost: string, name: string): ActivatedAbility => ({
  label: `Déverrouiller ${name} (${cost}) — comme un rituel`,
  sorcery: true,
  cost: { mana: cost },
  restriction: (_db, _s, inst) => (doorOpen(inst, door) ? "Cette porte est déjà déverrouillée." : null),
  resolve: ({ state, source }) => {
    const me = alive(state, source?.iid);
    if (!me || doorOpen(me, door)) return;
    me.doors = [true, true];
    log(state, `${playerName(state, me.controller)} déverrouille ${name}.`);
  },
});

const gallerySize: StaticAbility = {
  label: "Porcelain Gallery : les créatures que tu contrôles ont pour force et endurance de base le nombre de créatures que tu contrôles",
  appliesTo: (db, _s, me, o) => doorOpen(me, 1) && o.zone === "battlefield" && o.controller === me.controller && isCreature(cardData(db, o)),
  power: (db, state, me, o) => creaturesOf(db, state, me.controller).length - basePower(cardData(db, o)),
  toughness: (db, state, me, o) => creaturesOf(db, state, me.controller).length - num(cardData(db, o).faces ? cardData(db, o).faces![0].toughness : cardData(db, o).toughness),
};
function num(s: string | undefined) {
  const n = parseInt(s ?? "0", 10);
  return Number.isNaN(n) ? 0 : n;
}

defineCard("Dollmaker's Shop // Porcelain Gallery", {
  complete: true,
  spell: {
    targets: [],
    summary: "Salle : lance la moitié de ton choix ; l'autre porte se déverrouille plus tard, comme un rituel, en payant son coût.",
    alt: [{ key: "gallery", label: "Lancer Porcelain Gallery {4}{W}{W}", cost: "{4}{W}{W}", targets: [] }],
    resolve: () => {},
  },
  activated: [unlock(0, "{1}{W}", "Dollmaker's Shop"), unlock(1, "{4}{W}{W}", "Porcelain Gallery")],
  statics: [gallerySize],
  triggered: [
    {
      label: "Dollmaker's Shop : des créatures non-Jouets attaquent un joueur : un Jouet 1/1 blanc artefact (une fois par joueur attaqué)",
      event: "attackersDeclared",
      condition: (db, state, me, e) => doorOpen(me, 0) && e.player === me.controller && attackedPlayers(db, state, e.iids).size > 0,
      resolve: ({ db, state, controller, event, source }) => {
        if (source && !doorOpen(state.cards[source.iid] ?? source, 0)) return;
        const n = attackedPlayers(db, state, event.iids).size;
        if (n > 0) createToken(state, controller, TOY, n);
      },
    },
  ],
});

/** Joueurs attaqués par au moins une créature qui n'est pas un Jouet. */
function attackedPlayers(db: CardDb, state: GameState, iids: string[] | undefined): Set<number> {
  const out = new Set<number>();
  for (const a of state.combat?.attacks ?? []) {
    const c = state.cards[a.attacker];
    if (!iids?.includes(a.attacker) || !c || a.planeswalker) continue;
    if (!hasCreatureType(db, state, c, "Toy") && !subtypes(cardData(db, c)).includes("Toy")) out.add(a.defender);
  }
  return out;
}

// ───────────────────────── Ajout du 2026-12-05 (soir) : Urabrask's Forge ─────────────────────────

defineCard("Urabrask's Forge", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : un marqueur d'huile, puis un Horreur phyrexiane X/1 (X = marqueurs d'huile) sacrifiée à la prochaine étape de fin",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "oil", 1);
        const x = me.counters.oil ?? 0;
        const horror = tokenDef("Phyrexian Horror", "Token Creature — Phyrexian Horror", x, 1, ["R"], ["Trample", "Haste"]);
        const ids = createToken(state, controller, horror, 1);
        delay(state, "pkSacrifice", controller, { iids: ids });
        log(state, `${playerName(state, controller)} crée un Horreur phyrexiane ${x}/1 avec piétinement et célérité.`);
      },
    },
  ],
});
