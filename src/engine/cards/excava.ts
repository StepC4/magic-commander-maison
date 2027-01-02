// Cartes du deck « Excava, the Risen Past » de Stéphane (ajout du 2026-12-11) : défausse, cimetière, marqueurs de finalité, sagas, canalisation.
// Règles ajoutées au moteur pour ces cartes :
// - ops.ts : « une carte quitte un cimetière » (événement graveyardLeft, Player.graveyardLeft), marqueur de finalité, terrains arrivés ce tour ;
// - game/turns.ts : phase de combat supplémentaire (GameState.extraCombat) ; game/combat.ts : nombre d'attaquants (Minas Tirith) ;
// - events.ts : Windcrag Siege (Mardu) fait se déclencher une fois de plus ; characteristics.ts : Sundering Eruption.
import { lookupCard, type CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, scriptFor, type ActivatedAbility, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isLand, isLegendary, power } from "../characteristics.ts";
import { ask, searchLibrary } from "../effects.ts";
import { autoPay } from "../game/costs.ts";
import { applyEtbRules, askYesNo } from "../game/lands.ts";
import { addCounters, createToken, dealDamage, destroy, drawCards, gainLife, log, mill, moveCard, opponents, playerName, random, sacrifice, tokenDef } from "../ops.ts";
import type { Card } from "../../shared/cards.ts";
import type { CardInstance, GameState } from "../types.ts";
import { alive, choose, copyTokens, crew, createTreasures, creaturesOf, delay, make, modalSpell, onCast, self, spell, targetCard, targetOptions } from "./lib/index.ts";
import { discover } from "./electro.ts";
import { emitReflexive, reflexiveTrigger, viaChoice } from "./lib/abilityTargets.ts";

// ───────────────────────── Jetons ─────────────────────────

const SPIRIT = tokenDef("Spirit", "Token Creature — Spirit", 1, 1, []);
const SPIRIT_RW = tokenDef("Spirit", "Token Creature — Spirit", 3, 2, ["R", "W"]);
const KNIGHT = tokenDef("Knight", "Token Creature — Knight", 2, 2, ["W", "U"], ["Vigilance"]);
const ROBOT = tokenDef("Robot", "Token Artifact Creature — Robot", 2, 2, []);
const ROGUE = tokenDef("Rogue", "Token Creature — Rogue", 2, 2, ["B"]);
const GOBLIN_SHAMAN = tokenDef("Goblin Shaman", "Token Creature — Goblin Shaman", 2, 2, ["R"], [], 'Whenever this creature attacks, create a Treasure token.');
const GOBLIN = tokenDef("Goblin", "Token Creature — Goblin", 1, 1, ["R"]);
const BLOOD = tokenDef("Blood", "Token Artifact — Blood", null, null, [], [], "{1}, {T}, Discard a card, Sacrifice this token: Draw a card.");

defineCard("Spirit", { complete: true });
defineCard("Knight", { complete: true });
defineCard("Robot", { complete: true });
defineCard("Rogue", { complete: true });
defineCard("Goblin", { complete: true });
defineCard("Goblin Shaman", {
  complete: true,
  triggered: [{ label: "Attaque : crée un Trésor", event: "attacks", condition: self, resolve: ({ state, controller }) => createTreasures(state, controller, 1) }],
});
defineCard("Blood", {
  complete: true,
  activated: [{ label: "{1}, {T}, défausse une carte, sacrifie ce jeton : pioche une carte", cost: { mana: "{1}", tap: true, discard: 1, sacrificeSelf: true }, resolve: ({ state, controller }) => void drawCards(state, controller, 1) }],
});

// ───────────────────────── Aides ─────────────────────────

const typesOf = (card: Card) => card.typeLine.split("—")[0].split(" ").filter((w) => ["Artifact", "Creature", "Enchantment", "Instant", "Land", "Planeswalker", "Sorcery", "Battle", "Kindred", "Tribal"].includes(w));
const leftYard = (state: GameState, player: number) => state.players[player].graveyardLeft?.turn === state.turn;
/** « Une ou plusieurs cartes quittent ton cimetière » : on ne déclenche que pour le dernier événement d'un même lot. */
const lastOfBatch = (state: GameState, e: { player?: number }) => !state.events.some((x) => x.kind === "graveyardLeft" && x.player === e.player);

function discardNow(state: GameState, player: number, iids: string[]): string[] {
  const done: string[] = [];
  for (const iid of iids) {
    if (state.cards[iid]?.zone === "hand") {
      moveCard(state, iid, "graveyard");
      done.push(iid);
    }
  }
  if (done.length) log(state, `${playerName(state, player)} se défausse de ${done.map((i) => state.cards[i].name).join(", ")}.`);
  return done;
}

/** Défausse jusqu'à N cartes, puis pioche autant (Thrilling Discovery, Fable II, Tersa, Melded Moxite…). */
/**
 * Défausse puis pioche. `draw` : nombre de cartes piochées si on a défaussé (par défaut autant que défaussées) ;
 * `min` : défausse obligatoire ; `always` : pioche même sans rien défausser (Fear of Missing Out).
 * Pas de fonction dans l'état de la partie : l'application interdit `new Function` (CSP), d'où des nombres.
 */
function rummage(state: GameState, player: number, max: number, name: string, opts: { draw?: number; min?: number; always?: boolean } = {}) {
  const hand = state.players[player].hand;
  if (!hand.length) {
    if (opts.always) drawCards(state, player, opts.draw ?? 0);
    return;
  }
  const min = Math.min(opts.min ?? 0, hand.length);
  choose(state, player, `${name} : défausse ${min ? `${min} carte(s)` : `jusqu'à ${max} carte(s)`} (puis tu pioches).`, [...hand], min, Math.min(max, hand.length), "excRummage", { draw: opts.draw ?? null, always: !!opts.always, max });
}
defineChoice("excRummage", (_db, state, player, answer, data) => {
  const n = discardNow(state, player, answer.iids ?? []).length;
  const draw = typeof data.draw === "number" ? data.draw : n;
  if (n > 0 || data.always) drawCards(state, player, draw);
});

/** « Tu peux défausser une carte. Si tu le fais, pioche deux cartes » (Bitter Reunion, Melded Moxite). */
const mayDiscardDraw2 = (name: string): TriggeredAbility => ({
  label: "Arrive : tu peux défausser une carte ; si tu le fais, pioche deux cartes",
  event: "etb",
  condition: self,
  resolve: ({ state, controller }) => rummage(state, controller, 1, name, { draw: 2 }),
});

function channelCost(base: { generic: number; color: string }) {
  return (db: CardDb, state: GameState, inst: CardInstance) => {
  const legends = creaturesOf(db, state, inst.owner).filter((c) => isLegendary(cardData(db, c))).length;
  return { mana: `{${Math.max(0, base.generic - legends)}}${base.color}`.replace("{0}", ""), discardSelf: true };
  };
}

// ───────────────────────── Excava ─────────────────────────

const spiritize = (inst: CardInstance, db: CardDb) => {
  const card = cardData(db, inst);
  const sub = card.typeLine.includes("—") ? card.typeLine.split("—")[1].trim() : "";
  inst.animated = { power: 1, toughness: 1, type: `${sub} Spirit`.trim(), keywords: ["Flying"], artifact: card.typeLine.includes("Artifact"), lasting: true };
};

defineCard("Excava, the Risen Past", {
  complete: true,
  triggered: [
    {
      label: "Attaque : renvoie une carte d'artefact, de créature ou d'enchantement non-Aura de valeur 3 ou moins de ton cimetière sur le champ de bataille avec un marqueur de finalité (1/1 Esprit volant)",
      event: "attacks",
      condition: self,
      targets: [
        {
          kind: "yourGraveyardCard",
          label: "Cible : un artefact, une créature ou un enchantement non-Aura de valeur 3 ou moins dans ton cimetière",
          where: (state, db, iid) => {
            const c = cardData(db, state.cards[iid]);
            return c.cmc <= 3 && (isArtifact(c) || isCreature(c) || (isEnchantment(c) && !c.typeLine.includes("Aura")));
          },
        },
      ],
      resolve: ({ db, state, targets }) => {
        const t = (state.cards[targetCard(targets[0]) ?? ""] as CardInstance | undefined);
        if (!t || t.zone !== "graveyard") return;
        moveCard(state, t.iid, "battlefield");
        const back = state.cards[t.iid];
        if (back?.zone !== "battlefield") return;
        back.counters.finality = 1;
        spiritize(back, db);
        applyEtbRules(db, state, back.iid, 0);
        log(state, `${back.name} revient avec un marqueur de finalité : c'est un Esprit 1/1 avec le vol.`);
      },
    },
  ],
});

// ───────────────────────── Défausse et pioche ─────────────────────────

defineCard("Ivora, Insatiable Heir", {
  complete: true,
  triggered: [
    { label: "Arrive : crée un jeton Sang", event: "etb", condition: self, resolve: ({ state, controller }) => void make(state, controller, BLOOD, 1) },
    { label: "Blesse un joueur au combat : crée un jeton Sang", event: "combatDamagePlayer", condition: self, resolve: ({ state, controller }) => void make(state, controller, BLOOD, 1) },
    {
      label: "Tu défausses une carte : un marqueur +1/+1 sur Ivora",
      event: "toGraveyard",
      condition: (_db, _s, me, e) => e.player === me.controller && e.from === "hand",
      resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1)),
    },
  ],
});

defineCard("Melded Moxite", {
  complete: true,
  triggered: [mayDiscardDraw2("Melded Moxite")],
  activated: [{ label: "{3}, sacrifie cet artefact : crée un Robot 2/2 incolore (artefact) engagé", cost: { mana: "{3}", sacrificeSelf: true }, resolve: ({ state, controller }) => void tappedOf(state, make(state, controller, ROBOT, 1)) }],
});
const tappedOf = (state: GameState, iids: string[]) => {
  for (const i of iids) if (state.cards[i]) state.cards[i].tapped = true;
};

defineCard("Bitter Reunion", {
  complete: true,
  triggered: [mayDiscardDraw2("Bitter Reunion")],
  activated: [
    {
      label: "{1}, sacrifie cet enchantement : tes créatures gagnent la célérité jusqu'à la fin du tour",
      cost: { mana: "{1}", sacrificeSelf: true },
      resolve: ({ db, state, controller }) => {
        for (const c of creaturesOf(db, state, controller)) c.grants.push("Haste");
      },
    },
  ],
});

spell("Thrilling Discovery", {
  targets: [],
  summary: "Tu gagnes 2 PV. Tu peux ensuite défausser deux cartes ; si tu le fais, tu pioches trois cartes.",
  resolve: ({ state, controller }) => {
    gainLife(state, controller, 2);
    const hand = state.players[controller].hand;
    if (hand.length >= 2) askYesNo(state, controller, "Thrilling Discovery : défausser deux cartes pour piocher trois cartes ?", "thrillingDiscard", {});
  },
});
defineChoice("thrillingDiscard", (_db, state, player, answer) => {
  if (!answer.yes) return;
  choose(state, player, "Thrilling Discovery : choisis exactement deux cartes à défausser.", [...state.players[player].hand], 2, 2, "thrillingDraw");
});
defineChoice("thrillingDraw", (_db, state, player, answer) => {
  if (discardNow(state, player, answer.iids ?? []).length === 2) drawCards(state, player, 3);
});

defineCard("Chivalric Alliance", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques avec deux créatures ou plus : pioche une carte",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && (state.combat?.attacks.filter((a) => state.cards[a.attacker]?.controller === me.controller).length ?? 0) >= 2,
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
  activated: [{ label: "{2}, défausse une carte : crée un Chevalier 2/2 blanc et bleu avec la vigilance", cost: { mana: "{2}", discard: 1 }, resolve: ({ state, controller }) => void make(state, controller, KNIGHT, 1) }],
});

defineCard("Fear of Missing Out", {
  complete: true,
  triggered: [
    { label: "Arrive : défausse une carte, puis pioche une carte", event: "etb", condition: self, resolve: ({ state, controller }) => rummage(state, controller, 1, "Fear of Missing Out", { draw: 1, min: 1, always: true }) },
    {
      label: "Délire — première attaque du tour, avec quatre types de cartes ou plus dans ton cimetière : dégage une créature ciblée ; phase de combat supplémentaire",
      event: "attacks",
      condition: (db, state, me, e) => {
        if (e.iid !== me.iid || me.activations[`fomo${state.turn}`]) return false;
        me.activations[`fomo${state.turn}`] = 1;
        const types = new Set(state.players[me.controller].graveyard.flatMap((i) => typesOf(cardData(db, state.cards[i]))));
        return types.size >= 4;
      },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) t.tapped = false;
        state.extraCombat = (state.extraCombat ?? 0) + 1;
      },
    },
  ],
});

defineCard("Tersa Lightshatter", {
  complete: true,
  triggered: [
    { label: "Arrive : défausse jusqu'à deux cartes, puis pioche autant de cartes", event: "etb", condition: self, resolve: ({ state, controller }) => rummage(state, controller, 2, "Tersa Lightshatter") },
    {
      label: "Attaque avec sept cartes ou plus dans ton cimetière : exile une carte au hasard de ton cimetière ; tu peux la jouer ce tour-ci",
      event: "attacks",
      condition: (_db, state, me, e) => e.iid === me.iid && state.players[me.controller].graveyard.length >= 7,
      resolve: ({ state, controller }) => {
        const yard = state.players[controller].graveyard;
        if (!yard.length) return;
        const iid = yard[Math.floor(random(state) * yard.length)];
        moveCard(state, iid, "exile");
        if (state.cards[iid]?.zone === "exile") state.cards[iid].playable = { player: controller, until: state.turn };
        log(state, `${state.cards[iid].name} est exilé du cimetière au hasard : ${playerName(state, controller)} peut le jouer ce tour-ci.`);
      },
    },
  ],
});

defineCard("Gau, Feral Youth", {
  complete: true,
  triggered: [
    { label: "Rage — attaque : un marqueur +1/+1 sur Gau", event: "attacks", condition: self, resolve: ({ state, source }) => void (source?.zone === "battlefield" && addCounters(state, source.iid, "+1/+1", 1)) },
    {
      label: "Début de chaque étape de fin : si une carte a quitté ton cimetière ce tour-ci, Gau inflige des blessures égales à sa force à chaque adversaire",
      event: "endStep",
      condition: (_db, state, me) => leftYard(state, me.controller),
      resolve: ({ db, state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        for (const o of opponents(state, controller)) dealDamage(state, db, me, { kind: "player", player: o }, power(db, state, me));
      },
    },
  ],
});

defineCard("Relic Retriever", {
  complete: true,
  triggered: [
    {
      label: "Début de chaque étape de fin : si une carte a quitté ton cimetière ce tour-ci, crée un Trésor",
      event: "endStep",
      condition: (_db, state, me) => leftYard(state, me.controller),
      resolve: ({ state, controller }) => createTreasures(state, controller, 1),
    },
  ],
});

defineCard("Hardened Academic", {
  complete: true,
  activated: [{ label: "Défausse une carte : gagne le lien de vie jusqu'à la fin du tour", cost: { discard: 1 }, resolve: ({ state, source }) => void source?.grants.push("Lifelink") }],
  triggered: [
    {
      label: "Une ou plusieurs cartes quittent ton cimetière : un marqueur +1/+1 sur une créature ciblée que tu contrôles",
      event: "graveyardLeft",
      condition: (_db, state, me, e) => e.player === me.controller && lastOfBatch(state, e),
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) addCounters(state, t.iid, "+1/+1", 1);
      },
    },
  ],
});

defineCard("Spirit of Resilience", {
  complete: true,
  triggered: [
    {
      label: "Une ou plusieurs cartes quittent ton cimetière : un marqueur +1/+1, puis tu peux devenir une copie d'un artefact ou d'une créature parmi elles jusqu'à la fin du tour",
      event: "graveyardLeft",
      condition: (_db, state, me, e) => e.player === me.controller && lastOfBatch(state, e),
      resolve: ({ db, state, controller, source, event }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        const nm = event.snapshot?.name;
        const names = nm && ((c) => !!c && (isArtifact(c) || isCreature(c)))(lookupCard(db, nm)) ? [nm] : [];
        if (!names.length) return;
        askYesNo(state, controller, `Spirit of Resilience : devenir une copie de ${names[0]} jusqu'à la fin du tour ?`, "resilienceCopy", { iid: me.iid, name: names[0] });
      },
    },
  ],
});
defineChoice("resilienceCopy", (db, state, _p, answer, data) => {
  const me = alive(state, data.iid as string);
  const card = lookupCard(db, data.name as string);
  if (!answer.yes || !me || !card) return;
  me.copied = card;
  me.grants.push("CopyUntilEndOfTurn");
  log(state, `${me.name} devient une copie de ${card.name} jusqu'à la fin du tour.`);
});

defineCard("Currency Converter", {
  complete: true,
  triggered: [
    {
      label: "Tu défausses une carte : tu peux l'exiler de ton cimetière",
      event: "toGraveyard",
      condition: (_db, _s, me, e) => e.player === me.controller && e.from === "hand",
      resolve: ({ state, controller, source, event }) => {
        if (source && event.iid && state.cards[event.iid]?.zone === "graveyard") askYesNo(state, controller, `Currency Converter : exiler ${state.cards[event.iid].name} de ton cimetière ?`, "converterExile", { src: source.iid, iid: event.iid });
      },
    },
  ],
  activated: [
    {
      label: "{2}, {T} : pioche une carte, puis défausse une carte",
      cost: { mana: "{2}", tap: true },
      resolve: ({ state, controller }) => {
        drawCards(state, controller, 1);
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "Currency Converter : défausse une carte.", [...hand], 1, 1, "converterDiscard");
      },
    },
    {
      label: "{T} : mets une carte exilée avec cet artefact dans le cimetière de son propriétaire ; terrain : crée un Trésor, sinon un Voleur 2/2 noir",
      cost: { tap: true },
      resolve: ({ state, controller, source }) => {
        const options = (source?.linked ?? []).filter((i) => state.cards[i]?.zone === "exile");
        choose(state, controller, "Currency Converter : quelle carte exilée avec lui va au cimetière ?", options, 1, 1, "converterBack", { src: source?.iid });
      },
    },
  ],
});
defineChoice("converterExile", (_db, state, _p, answer, data) => {
  const src = alive(state, data.src as string);
  const c = state.cards[data.iid as string];
  if (!answer.yes || !src || c?.zone !== "graveyard") return;
  moveCard(state, c.iid, "exile");
  src.linked = [...(src.linked ?? []), c.iid];
});
defineChoice("converterDiscard", (_db, state, player, answer) => void discardNow(state, player, answer.iids ?? []));
defineChoice("converterBack", (db, state, player, answer, data) => {
  const c = state.cards[answer.iids?.[0] ?? ""];
  const src = state.cards[data.src as string];
  if (!c || c.zone !== "exile") return;
  if (src) src.linked = (src.linked ?? []).filter((i) => i !== c.iid);
  const land = isLand(cardData(db, c));
  moveCard(state, c.iid, "graveyard");
  if (land) createTreasures(state, player, 1);
  else make(state, player, ROGUE, 1);
});

spell("Borrowed Knowledge", modalSpell({
  cost: "{2}{R}{W}",
  pick: 1,
  summary: "Choisis un mode : défausse ta main, puis pioche autant de cartes que la main d'un adversaire ciblé ; ou défausse ta main, puis pioche autant de cartes que tu en as défaussé.",
  modes: [
    {
      name: "pioche autant que la main d'un adversaire",
      targets: [{ kind: "opponent", label: "Cible : un adversaire" }],
      run: ({ state, controller }, t) => {
        const n = t[0]?.kind === "player" ? state.players[t[0].player].hand.length : 0;
        for (const i of [...state.players[controller].hand]) moveCard(state, i, "graveyard");
        drawCards(state, controller, n);
      },
    },
    {
      name: "pioche autant que tu as défaussé",
      targets: [],
      run: ({ state, controller }) => {
        const hand = [...state.players[controller].hand];
        for (const i of hand) moveCard(state, i, "graveyard");
        drawCards(state, controller, hand.length);
      },
    },
  ],
}));

spell("Valakut Awakening // Valakut Stoneforge", {
  targets: [],
  summary: "Mets n'importe quel nombre de cartes de ta main sous ta bibliothèque, puis pioche autant de cartes plus une.",
  resolve: ({ state, controller }) => {
    const hand = [...state.players[controller].hand];
    if (!hand.length) return void drawCards(state, controller, 1);
    choose(state, controller, "Valakut Awakening : choisis les cartes à mettre sous ta bibliothèque.", hand, 0, hand.length, "valakutBottom");
  },
});
defineChoice("valakutBottom", (_db, state, player, answer) => {
  const iids = (answer.iids ?? []).filter((i) => state.cards[i]?.zone === "hand");
  for (const i of iids) moveCard(state, i, "library", "bottom");
  drawCards(state, player, iids.length + 1);
});

// ───────────────────────── Créatures et petits permanents blancs ─────────────────────────

const COLORS = ["white", "blue", "black", "red", "green"];
const COLOR_FR = ["blanc", "bleu", "noir", "rouge", "vert"];

defineCard("Benevolent Bodyguard", {
  complete: true,
  activated: [
    {
      label: "Sacrifie cette créature : une créature ciblée que tu contrôles gagne la protection contre la couleur de ton choix jusqu'à la fin du tour",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une créature que tu contrôles" }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (t) ask(state, { kind: "chooseMode", player: controller, prompt: "Benevolent Bodyguard : protection contre quelle couleur ?", modes: COLOR_FR, key: "bodyguardColor", data: { iid: t.iid } });
      },
    },
  ],
});
defineChoice("bodyguardColor", (_db, state, _p, answer, data) => {
  const t = alive(state, data.iid as string);
  if (t) t.grants.push(`Protection from ${COLORS[answer.mode ?? 0]}`);
});

defineCard("Curious Farm Animals", {
  complete: true,
  triggered: [{ label: "Meurt : tu gagnes 3 PV", event: "dies", fromGraveyard: true, condition: self, resolve: ({ state, controller }) => gainLife(state, controller, 3) }],
  activated: [
    {
      label: "{2}, sacrifie cette créature : détruis jusqu'à un artefact ou enchantement ciblé",
      cost: { mana: "{2}", sacrificeSelf: true },
      anyTargets: { spec: { kind: "artifactOrEnchantment", label: "Cible : un artefact ou un enchantement" }, prompt: "Curious Farm Animals : détruis jusqu'à un artefact ou enchantement.", max: 1 },
      resolve: viaChoice("farmDestroy"),
    },
  ],
});

defineChoice("farmDestroy", (db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (t) destroy(state, db, t.iid);
});

defineCard("Remorseful Cleric", {
  complete: true,
  activated: [
    {
      label: "Sacrifie cette créature : exile le cimetière d'un joueur ciblé",
      cost: { sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        for (const i of [...state.players[t.player].graveyard]) moveCard(state, i, "exile");
      },
    },
  ],
});

defineCard("Scholar of New Horizons", {
  complete: true,
  etb: { counters: () => 1 },
  activated: [
    {
      label: "{T}, retire un marqueur d'un permanent que tu contrôles : cherche une Plaine (révélée) ; si un adversaire contrôle plus de terrains que toi, tu peux la mettre engagée sur le champ de bataille, sinon elle va en main",
      cost: { tap: true, removeCounterFrom: { label: "Choisis le permanent dont retirer un marqueur" } },
      resolve: ({ db, state, controller }) => {
        const lands = (p: number) => battlefieldOf(state, p).filter((c) => isLand(cardData(db, c))).length;
        const behind = opponents(state, controller).some((o) => lands(o) > lands(controller));
        searchLibrary(db, state, controller, (c) => c.typeLine.includes("Plains"), {
          to: behind ? "battlefield" : "hand",
          tapped: true,
          reveal: true,
          max: 1,
          prompt: "Scholar of New Horizons : choisis une carte Plaine.",
        });
      },
    },
  ],
});

defineCard("Skyclave Apparition", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile jusqu'à un permanent non-terrain et non-jeton de valeur 4 ou moins qu'un adversaire contrôle",
      event: "etb",
      condition: self,
      anyTargets: { spec: { kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain, non-jeton de valeur 4 ou moins d'un adversaire", where: (s, d, iid) => !s.cards[iid].isToken && cardData(d, s.cards[iid]).cmc <= 4 }, prompt: "Skyclave Apparition : exile jusqu'à un permanent non-terrain, non-jeton de valeur 4 ou moins qu'un adversaire contrôle.", max: 1 },
      resolve: viaChoice("skyclaveExile", ({ source }) => ({ src: source?.iid })),
    },
    {
      label: "Quitte le champ de bataille : le propriétaire de la carte exilée crée un jeton Illusion bleu X/X (X = sa valeur de mana)",
      event: "leaves",
      fromGraveyard: true,
      condition: self,
      resolve: ({ state, source, event }) => {
        for (const link of event.snapshot?.linked ?? source?.linked ?? []) {
          const [, owner, mv] = link.split(":");
          const x = Number(mv);
          const illusion = tokenDef("Illusion", "Token Creature — Illusion", x, x, ["U"]);
          createToken(state, Number(owner), illusion, 1);
          log(state, `Un jeton Illusion ${x}/${x} est créé pour ${playerName(state, Number(owner))}.`);
        }
        if (source) source.linked = [];
      },
    },
  ],
});
defineCard("Illusion", { complete: true });
defineChoice("skyclaveExile", (db, state, _p, answer, data) => {
  const t = alive(state, answer.iids?.[0]);
  const src = alive(state, data.src as string);
  if (!t || !src) return;
  const mv = cardData(db, t).cmc;
  moveCard(state, t.iid, "exile");
  if (state.cards[t.iid]?.zone === "exile") src.linked = [...(src.linked ?? []), `${t.iid}:${t.owner}:${mv}`];
});

defineCard("Skyhunter Strike Force", {
  complete: true,
  triggered: [
    {
      label: "Mêlée (et mêlée accordée aux autres créatures tant que tu contrôles ton commandant) : +1/+1 jusqu'à la fin du tour par adversaire attaqué ce combat",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && !!state.combat?.attacks.some((a) => a.attacker === me.iid),
      resolve: ({ state, source }) => meleeBoost(state, source),
    },
  ],
  statics: [
    {
      label: "Lieutenant : tant que tu contrôles ton commandant, les autres créatures que tu contrôles ont la mêlée",
      appliesTo: (_db, state, me, o) => o.iid !== me.iid && o.zone === "battlefield" && o.controller === me.controller && state.battlefield.some((i) => state.cards[i].isCommander && state.cards[i].controller === me.controller),
      keywords: ["Melee"],
    },
  ],
});
/** Mêlée : +1/+1 par adversaire attaqué ce combat. */
function meleeBoost(state: GameState, src: CardInstance | undefined) {
  const me = alive(state, src?.iid);
  if (!me || !state.combat) return;
  const n = new Set(state.combat.attacks.filter((a) => state.cards[a.attacker]?.controller === me.controller).map((a) => a.defender)).size;
  me.boost[0] += n;
  me.boost[1] += n;
  log(state, `${me.name} (mêlée) gagne +${n}/+${n} jusqu'à la fin du tour.`);
}

defineCard("Smuggler's Copter", {
  complete: true,
  activated: [crew(1, { power: 3, toughness: 3, type: "Vehicle", keywords: ["Flying"], artifact: true })],
  triggered: [
    {
      label: "Attaque ou bloque : tu peux piocher une carte ; si tu le fais, défausse une carte",
      event: "attacks",
      condition: self,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Smuggler's Copter : piocher une carte, puis défausser une carte ?", "copterLoot", {}),
    },
    {
      label: "Bloque : tu peux piocher une carte ; si tu le fais, défausse une carte",
      event: "blocks",
      condition: self,
      resolve: ({ state, controller }) => askYesNo(state, controller, "Smuggler's Copter : piocher une carte, puis défausser une carte ?", "copterLoot", {}),
    },
  ],
});
defineChoice("copterLoot", (_db, state, player, answer) => {
  if (!answer.yes) return;
  drawCards(state, player, 1);
  const hand = state.players[player].hand;
  if (hand.length) choose(state, player, "Smuggler's Copter : défausse une carte.", [...hand], 1, 1, "converterDiscard");
});

defineCard("Tocasia's Welcome", {
  complete: true,
  triggered: [
    {
      label: "Une ou plusieurs créatures de valeur 3 ou moins arrivent sous ton contrôle : pioche une carte (une fois par tour)",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = state.cards[e.iid ?? ""];
        if (!c || c.controller !== me.controller || !isCreature(cardData(db, c)) || cardData(db, c).cmc > 3) return false;
        if (me.activations[`tocasia${state.turn}`]) return false;
        me.activations[`tocasia${state.turn}`] = 1;
        return true;
      },
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Shared Animosity", {
  complete: true,
  triggered: [
    {
      label: "Une créature que tu contrôles attaque : +1/+0 par autre créature attaquante qui partage un type de créature avec elle",
      event: "attacks",
      condition: (_db, state, me, e) => state.cards[e.iid ?? ""]?.controller === me.controller,
      resolve: ({ db, state, event }) => {
        const a = state.cards[event.iid ?? ""];
        if (!a || !state.combat) return;
        const types = (c: CardInstance) => (cardData(db, c).typeLine.split("—")[1] ?? "").trim().split(" ").filter(Boolean);
        const mine = types(a);
        const n = state.combat.attacks.filter((x) => x.attacker !== a.iid && ((o) => !!o && types(o).some((t) => mine.includes(t) || t === "Changeling")) (state.cards[x.attacker])).length;
        a.boost[0] += n;
        log(state, `${a.name} gagne +${n}/+0 jusqu'à la fin du tour (Shared Animosity).`);
      },
    },
  ],
});

defineCard("Dawn of a New Age", {
  complete: true,
  triggered: [
    {
      label: "Arrive avec un marqueur d'espoir par créature que tu contrôles",
      event: "etb",
      condition: self,
      resolve: ({ db, state, controller, source }) => {
        if (source) source.counters.hope = creaturesOf(db, state, controller).length;
      },
    },
    {
      label: "Étape de fin : retire un marqueur d'espoir ; si tu le fais, pioche une carte ; s'il n'en reste plus, sacrifie cet enchantement et gagne 4 PV",
      event: "endStep",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, controller, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        if ((me.counters.hope ?? 0) > 0) {
          me.counters.hope--;
          drawCards(state, controller, 1);
        }
        if ((me.counters.hope ?? 0) === 0) {
          sacrifice(state, me.iid);
          gainLife(state, controller, 4);
        }
      },
    },
  ],
});

defineCard("Erode", {
  complete: true,
  spell: undefined,
});
spell("Erode", {
  targets: [{ kind: "creature", label: "Cible : une créature ou un planeswalker", where: (state, db, iid) => ((c) => isCreature(c) || c.typeLine.includes("Planeswalker"))(cardData(db, state.cards[iid])) }],
  summary: "Détruis une créature ou un planeswalker ciblé. Son contrôleur peut chercher une carte de terrain de base, la mettre engagée sur le champ de bataille, puis mélanger.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    if (!t) return;
    const who = t.controller;
    destroy(state, db, t.iid);
    searchLibrary(db, state, who, (c) => c.typeLine.includes("Basic Land"), { to: "battlefield", tapped: true, max: 1, prompt: "Erode : choisis une carte de terrain de base (tu peux ne rien prendre)." });
  },
});

spell("Split Up", modalSpell({
  cost: "{1}{W}{W}",
  pick: 1,
  summary: "Choisis un mode : détruis toutes les créatures engagées, ou détruis toutes les créatures dégagées.",
  modes: [
    { name: "détruis toutes les créatures engagées", targets: [], run: ({ db, state }) => sweepBy(db, state, true) },
    { name: "détruis toutes les créatures dégagées", targets: [], run: ({ db, state }) => sweepBy(db, state, false) },
  ],
}));
function sweepBy(db: CardDb, state: GameState, tapped: boolean) {
  for (const iid of [...state.battlefield]) {
    const c = state.cards[iid];
    if (c && isCreature(cardData(db, c)) && c.tapped === tapped) destroy(state, db, iid);
  }
}

spell("Ceaseless Conflict", {
  targets: [],
  summary: "Détruis toutes les créatures. Puis crée un jeton Esprit 3/2 rouge et blanc pour chaque créature non-jeton que tu contrôlais et qui a été détruite ainsi.",
  resolve: ({ db, state, controller }) => {
    let n = 0;
    for (const iid of [...state.battlefield]) {
      const c = state.cards[iid];
      if (!c || !isCreature(cardData(db, c))) continue;
      const mine = c.controller === controller && !c.isToken;
      if (destroy(state, db, iid) && mine) n++;
    }
    if (n) createToken(state, controller, SPIRIT_RW, n);
  },
});

// ───────────────────────── Rouge, multicolore et terrains ─────────────────────────

spell("Sundering Eruption // Volcanic Fissure", {
  targets: [{ kind: "land", label: "Cible : un terrain" }],
  summary: "Détruis un terrain ciblé. Son contrôleur peut chercher une carte de terrain de base, la mettre engagée sur le champ de bataille, puis mélanger. Les créatures sans le vol ne peuvent pas bloquer ce tour-ci.",
  resolve: ({ db, state, targets }) => {
    const t = alive(state, targetCard(targets[0]));
    state.noBlockGround = state.turn;
    if (!t) return;
    const who = t.controller;
    destroy(state, db, t.iid);
    searchLibrary(db, state, who, (c) => c.typeLine.includes("Basic Land"), { to: "battlefield", tapped: true, max: 1, prompt: "Sundering Eruption : choisis une carte de terrain de base (tu peux ne rien prendre)." });
  },
});

spell("Razorgrass Ambush // Razorgrass Field", {
  targets: [
    {
      kind: "creature",
      label: "Cible : une créature attaquante ou bloqueuse",
      where: (state, _db, iid) => !!state.combat && (state.combat.attacks.some((a) => a.attacker === iid) || state.combat.blocks.some((b) => b.blocker === iid)),
    },
  ],
  summary: "Razorgrass Ambush inflige 3 blessures à une créature attaquante ou bloqueuse ciblée.",
  resolve: ({ db, state, targets, source }) => dealDamage(state, db, source ?? null, targets[0], 3),
});

defineCard("Long-Range Sensor", {
  complete: true,
  triggered: [
    {
      label: "Tu attaques un joueur : mets un marqueur de charge sur cet artefact",
      event: "attackersDeclared",
      condition: (_db, state, me, e) => e.player === me.controller && !!state.combat?.attacks.some((a) => state.cards[a.attacker]?.controller === me.controller),
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (me) addCounters(state, me.iid, "charge", 1);
      },
    },
  ],
  activated: [
    {
      label: "{1}, retire deux marqueurs de charge : découverte 4 (vitesse du sorcier)",
      cost: { mana: "{1}", removeCounters: { kind: "charge", n: 2 } },
      sorcery: true,
      resolve: ({ db, state, controller }) => discover(db, state, controller, 4, "Long-Range Sensor"),
    },
  ],
});

defineCard("Nesting Grounds", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : déplace un marqueur d'un permanent ciblé que tu contrôles sur un second permanent ciblé (vitesse du sorcier)",
      cost: { mana: "{1}", tap: true },
      sorcery: true,
      targets: [
        { kind: "permanentYouControl", label: "Premier permanent (qui perd le marqueur)" },
        { kind: "permanentYouControl", label: "Second permanent (qui reçoit le marqueur)" },
      ],
      resolve: ({ state, targets }) => {
        const a = alive(state, targetCard(targets[0]));
        const b = alive(state, targetCard(targets[1]));
        if (!a || !b || a.iid === b.iid) return;
        const keys = Object.keys(a.counters).filter((k) => a.counters[k] > 0);
        if (keys.length <= 1) return void moveCounter(state, a, b, keys[0]);
        ask(state, { kind: "chooseMode", player: a.controller, prompt: "Nesting Grounds : quel type de marqueur déplacer ?", modes: keys, key: "nestingKind", data: { a: a.iid, b: b.iid, keys } });
      },
    },
  ],
});
function moveCounter(state: GameState, a: CardInstance, b: CardInstance, kind: string | undefined) {
  if (!kind || !(a.counters[kind] > 0)) return;
  a.counters[kind]--;
  addCounters(state, b.iid, kind, 1);
  log(state, `Un marqueur ${kind} passe de ${a.name} à ${b.name}.`);
}
defineChoice("nestingKind", (_db, state, _p, answer, data) => {
  const a = alive(state, data.a as string);
  const b = alive(state, data.b as string);
  if (a && b) moveCounter(state, a, b, (data.keys as string[])[answer.mode ?? 0]);
});

defineCard("Minas Tirith", {
  complete: true,
  etb: { untappedIf: (db, state, controller) => creaturesOf(db, state, controller).some((c) => isLegendary(cardData(db, c))) },
  activated: [
    {
      label: "{1}{W}, {T} : pioche une carte (seulement si tu as attaqué avec deux créatures ou plus ce tour-ci)",
      cost: { mana: "{1}{W}", tap: true },
      restriction: (_db, state, inst) => ((state.players[inst.controller].attackCount?.turn === state.turn ? state.players[inst.controller].attackCount!.n : 0) >= 2 ? null : "Tu dois avoir attaqué avec deux créatures ou plus ce tour-ci."),
      resolve: ({ state, controller }) => void drawCards(state, controller, 1),
    },
  ],
});

defineCard("Sokenzan, Crucible of Defiance", {
  complete: true,
  activated: [
    {
      label: "Canalisation — {3}{R}, défausse cette carte : crée deux jetons Esprit 1/1 incolores avec la célérité jusqu'à la fin du tour (coûte {1} de moins par créature légendaire que tu contrôles)",
      zone: "hand",
      cost: { mana: "{3}{R}", discardSelf: true },
      costFor: channelCost({ generic: 3, color: "{R}" }),
      resolve: ({ state, controller }) => {
        for (const i of make(state, controller, SPIRIT, 2)) state.cards[i]?.grants.push("Haste");
      },
    },
  ],
});

defineCard("Party Thrasher", {
  complete: true,
  statics: [
    {
      label: "Les sorts non-créature que tu lances depuis l'exil ont la convocation",
      appliesTo: (db, _s, me, o) => o.zone === "exile" && o.owner === me.controller && !isCreature(cardData(db, o)),
      keywords: ["Convoke"],
    },
  ],
  triggered: [
    {
      label: "Début de ta première phase principale : tu peux défausser une carte ; si tu le fais, exile les deux cartes du dessus de ta bibliothèque, choisis-en une : tu peux la jouer ce tour-ci",
      event: "mainPhase",
      condition: (_db, state, me, e) => e.player === me.controller && true,
      resolve: ({ state, controller }) => {
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "Party Thrasher : tu peux défausser une carte.", [...hand], 0, 1, "thrasherDiscard");
      },
    },
  ],
});
defineChoice("thrasherDiscard", (_db, state, player, answer) => {
  if (!discardNow(state, player, answer.iids ?? []).length) return;
  const top = state.players[player].library.slice(0, 2);
  for (const i of top) moveCard(state, i, "exile");
  const options = top.filter((i) => state.cards[i]?.zone === "exile");
  choose(state, player, "Party Thrasher : choisis l'une des deux cartes exilées : tu peux la jouer ce tour-ci.", options, 1, 1, "thrasherPick");
});
defineChoice("thrasherPick", (_db, state, player, answer) => {
  const c = state.cards[answer.iids?.[0] ?? ""];
  if (c?.zone === "exile") c.playable = { player, until: state.turn };
});

defineCard("Windcrag Siege", {
  complete: true,
  triggered: [
    {
      label: "En arrivant, choisis Mardu ou Jeskai",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Windcrag Siege : Mardu (une capacité déclenchée par une attaque se déclenche une fois de plus) ou Jeskai (un Gobelin 1/1 à chaque entretien) ?", modes: ["Mardu", "Jeskai"], key: "windcragChoice", data: { iid: source?.iid } }),
    },
    {
      label: "Jeskai — début de ton entretien : crée un jeton Gobelin rouge 1/1 ; il gagne le lien de vie et la célérité jusqu'à la fin du tour",
      event: "upkeep",
      condition: (_db, _s, me, e) => e.player === me.controller && me.chosenType === "Jeskai",
      resolve: ({ state, controller }) => {
        for (const i of make(state, controller, GOBLIN, 1)) state.cards[i]?.grants.push("Lifelink", "Haste");
      },
    },
  ],
});
defineChoice("windcragChoice", (_db, state, _p, answer, data) => {
  const me = state.cards[data.iid as string];
  if (me) me.chosenType = answer.mode === 1 ? "Jeskai" : "Mardu";
});

defineCard("Static Prison", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile un permanent non-terrain d'un adversaire tant que cet enchantement reste en jeu ; tu reçois {E}{E}",
      event: "etb",
      condition: self,
      targets: [{ kind: "nonlandPermanentOpponent", label: "Cible : un permanent non-terrain qu'un adversaire contrôle" }],
      resolve: ({ state, controller, source, targets }) => {
        state.players[controller].energy = (state.players[controller].energy ?? 0) + 2;
        const t = alive(state, targetCard(targets[0]));
        if (!t || !source) return;
        moveCard(state, t.iid, "exile");
        const ex = state.cards[t.iid] as CardInstance | undefined;
        if (ex && (ex.zone as string) === "exile") ex.exiledBy = source.iid;
      },
    },
    {
      label: "Début de ta première phase principale : sacrifie cet enchantement sauf si tu paies {E}",
      event: "mainPhase",
      condition: (_db, state, me, e) => e.player === me.controller && true,
      resolve: ({ state, controller, source }) => {
        const p = state.players[controller];
        if ((p.energy ?? 0) > 0 && source) askYesNo(state, controller, "Static Prison : payer {E} pour garder l'enchantement ?", "staticPrisonPay", { iid: source.iid });
        else if (source) sacrifice(state, source.iid);
      },
    },
  ],
});
defineChoice("staticPrisonPay", (_db, state, player, answer, data) => {
  const p = state.players[player];
  if (answer.yes && (p.energy ?? 0) > 0) {
    p.energy = (p.energy ?? 0) - 1;
    return;
  }
  if (state.cards[data.iid as string]?.zone === "battlefield") sacrifice(state, data.iid as string);
});

defineCard("Touch the Spirit Realm", {
  complete: true,
  triggered: [
    {
      label: "Arrive : exile jusqu'à un artefact ou une créature ciblé tant que cet enchantement reste en jeu",
      event: "etb",
      condition: self,
      anyTargets: { spec: { kind: "permanent", label: "Cible : un artefact ou une créature", where: (s, d, iid) => ((c) => isArtifact(c) || isCreature(c))(cardData(d, s.cards[iid])) }, prompt: "Touch the Spirit Realm : exile jusqu'à un artefact ou une créature.", max: 1 },
      resolve: viaChoice("graspExile", ({ source }) => ({ src: source?.iid })),
    },
  ],
  activated: [
    {
      label: "Canalisation — {1}{W}, défausse cette carte : exile un artefact ou une créature ciblé ; il revient sous le contrôle de son propriétaire au début de la prochaine étape de fin",
      zone: "hand",
      cost: { mana: "{1}{W}", discardSelf: true },
      costFor: channelCost({ generic: 1, color: "{W}" }),
      targets: [{ kind: "permanent", label: "Cible : un artefact ou une créature", where: (state, db, iid) => ((c) => isArtifact(c) || isCreature(c))(cardData(db, state.cards[iid])) }],
      resolve: ({ state, controller, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "exile");
        if (state.cards[t.iid]?.zone === "exile") delay(state, "touchReturn", controller, { iid: t.iid });
      },
    },
  ],
});
defineChoice("touchReturn", (db, state, _p, _a, data) => {
  const c = state.cards[data.iid as string];
  if (c?.zone !== "exile") return;
  moveCard(state, c.iid, "battlefield");
  state.cards[c.iid].controller = c.owner;
  applyEtbRules(db, state, c.iid, 0);
});

defineCard("Smuggler's Share", {
  complete: true,
  triggered: [
    {
      label: "Début de chaque étape de fin : pioche une carte par adversaire qui a pioché deux cartes ou plus ce tour-ci, puis crée un Trésor par adversaire dont deux terrains ou plus sont arrivés ce tour-ci",
      event: "endStep",
      condition: () => true,
      resolve: ({ state, controller }) => {
        const opps = opponents(state, controller);
        const draws = opps.filter((o) => (state.players[o].drawnThisTurn ?? 0) >= 2).length;
        const lands = opps.filter((o) => state.players[o].landsEntered?.turn === state.turn && state.players[o].landsEntered!.n >= 2).length;
        if (draws) drawCards(state, controller, draws);
        if (lands) createTreasures(state, controller, lands);
      },
    },
  ],
});

// ───────────────────────── Sagas à deux faces ─────────────────────────

/** « Exile cette saga, puis renvoie-la sur le champ de bataille transformée sous ton contrôle. » */
function transformBack(db: CardDb, state: GameState, source: CardInstance | undefined) {
  const me = alive(state, source?.iid);
  if (!me) return;
  moveCard(state, me.iid, "exile");
  const back = state.cards[me.iid];
  if (back?.zone !== "exile") return;
  moveCard(state, me.iid, "battlefield");
  back.transformed = true;
  applyEtbRules(db, state, me.iid, 0);
  log(state, `${back.name} revient sur le champ de bataille transformée.`);
}

defineCard("Fable of the Mirror-Breaker // Reflection of Kiki-Jiki", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    { label: "Chapitre I : crée un jeton Gobelin Chaman 2/2 rouge", event: "lore", condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1, resolve: ({ state, controller }) => void make(state, controller, GOBLIN_SHAMAN, 1) },
    {
      label: "Chapitre II : tu peux défausser jusqu'à deux cartes ; si tu le fais, pioche autant de cartes",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2,
      resolve: ({ state, controller }) => rummage(state, controller, 2, "Fable of the Mirror-Breaker"),
    },
    { label: "Chapitre III : exile cette saga, puis renvoie-la transformée (Reflection of Kiki-Jiki)", event: "lore", condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3, resolve: ({ db, state, source }) => transformBack(db, state, source) },
  ],
});
defineCard("Reflection of Kiki-Jiki", {
  complete: true,
  activated: [
    {
      label: "{1}, {T} : crée une copie, avec la célérité, d'une autre créature non légendaire ciblée que tu contrôles ; sacrifie-la au début de la prochaine étape de fin",
      cost: { mana: "{1}", tap: true },
      targets: [{ kind: "creatureYouControl", label: "Cible : une autre créature non légendaire que tu contrôles", where: (state, db, iid) => !isLegendary(cardData(db, state.cards[iid])) }],
      resolve: ({ db, state, controller, source, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t || t.iid === source?.iid) return;
        for (const i of copyTokens(db, state, controller, t, 1)) {
          state.cards[i]?.grants.push("Haste");
          if (state.cards[i]) state.cards[i].sacrificeAtEnd = true;
        }
      },
    },
  ],
});

defineCard("The Restoration of Eiganjo // Architect of Restoration", {
  complete: true,
  etb: { saga: 3 },
  triggered: [
    {
      label: "Chapitre I : cherche une carte de Plaine de base (révélée), mets-la dans ta main, puis mélange",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 1,
      resolve: ({ db, state, controller }) => searchLibrary(db, state, controller, (c) => c.typeLine.includes("Basic Land") && c.typeLine.includes("Plains"), { to: "hand", reveal: true, max: 1, prompt: "Choisis une Plaine de base." }),
    },
    {
      label: "Chapitre II : tu peux défausser une carte ; quand tu le fais, renvoie une carte de permanent de valeur 2 ou moins de ton cimetière sur le champ de bataille engagée",
      event: "lore",
      condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 2,
      resolve: ({ state, controller, source }) => {
        const hand = state.players[controller].hand;
        if (hand.length) choose(state, controller, "The Restoration of Eiganjo : tu peux défausser une carte.", [...hand], 0, 1, "eiganjoDiscard", { source: source?.iid });
      },
    },
    reflexiveTrigger("eiganjo", "Quand tu le fais : renvoie une carte de permanent de valeur 2 ou moins de ton cimetière sur le champ de bataille engagée", {
      targets: [{ kind: "yourGraveyardCard", label: "Cible : une carte de permanent de valeur de mana 2 ou moins de ton cimetière", where: (s, d, iid) => ((c) => c.cmc <= 2 && !/Instant|Sorcery/.test(c.typeLine.split("—")[0]))(cardData(d, s.cards[iid])) }],
      resolve: viaChoice("eiganjoReturn"),
    }),
    { label: "Chapitre III : exile cette saga, puis renvoie-la transformée (Architect of Restoration)", event: "lore", condition: (_db, _s, me, e) => e.iid === me.iid && e.amount === 3, resolve: ({ db, state, source }) => transformBack(db, state, source) },
  ],
});
defineChoice("eiganjoDiscard", (_db, state, player, answer, data) => {
  if (!discardNow(state, player, answer.iids ?? []).length) return;
  emitReflexive(state, data.source as string, "eiganjo");
});
defineChoice("eiganjoReturn", (db, state, _p, answer) => {
  const c = state.cards[answer.iids?.[0] ?? ""];
  if (c?.zone !== "graveyard") return;
  moveCard(state, c.iid, "battlefield");
  const back = state.cards[c.iid];
  if (back?.zone === "battlefield") {
    back.tapped = true;
    applyEtbRules(db, state, c.iid, 0);
  }
});
defineCard("Architect of Restoration", {
  complete: true,
  triggered: [
    { label: "Attaque ou bloque : crée un jeton Esprit 1/1 incolore", event: "attacks", condition: self, resolve: ({ state, controller }) => void make(state, controller, SPIRIT, 1) },
    { label: "Bloque : crée un jeton Esprit 1/1 incolore", event: "blocks", condition: self, resolve: ({ state, controller }) => void make(state, controller, SPIRIT, 1) },
  ],
});
