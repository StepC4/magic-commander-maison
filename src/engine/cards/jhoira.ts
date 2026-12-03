// Cartes du deck Jhoira, Weatherlight Captain : artefacts, mana, tempête.
import type { Card, CardDb } from "../../shared/cards.ts";
import { defineCard, defineChoice, type ActivatedAbility, type AltCost, type TriggeredAbility } from "../cardScripts.ts";
import { battlefieldOf, cardData, isArtifact, isCreature, isEnchantment, isInstant, isLand, isLegendary, isSorcery } from "../characteristics.ts";
import { ask, grantUntilEndOfTurn } from "../effects.ts";
import { copySpell, offerNewTargets } from "../game.ts";
import { addCounters, dealDamage, drawCards, gainLife, log, moveCard, opponents, playerName, random } from "../ops.ts";
import type { CardInstance, GameState, ManaColor } from "../types.ts";
import { convoke } from "./animar.ts";
import { alive, equip, filterMana, make, onHost, self, targetCard, targetOptions } from "./brago.ts";
import { CONSTRUCT, improvise } from "./sai.ts";
import { choose } from "./urdragon.ts";

const COLOR_NAMES = ["Blanc", "Bleu", "Noir", "Rouge", "Vert"];

const isHistoric = (c: Card) => isArtifact(c) || isLegendary(c) || c.typeLine.includes("Saga");
const yourCast = (pred: (c: Card) => boolean): TriggeredAbility["condition"] => (db, state, me, e) =>
  e.player === me.controller && !!e.iid && !!state.cards[e.iid] && pred(cardData(db, state.cards[e.iid]));

/** Capacité de mana « ajouter N manas d'une couleur au choix » (la couleur est demandée). */
function anyColorMana(label: string, cost: ActivatedAbility["cost"], n: (source: CardInstance | undefined) => number = () => 1): ActivatedAbility {
  return {
    label,
    cost,
    isMana: true,
    resolve: ({ state, controller, source }) => {
      const amount = n(source);
      if (amount > 0) ask(state, { kind: "chooseMode", player: controller, prompt: `${source?.name ?? "Mana"} : quelle couleur (${amount} mana) ?`, modes: COLOR_NAMES, key: "addManaColor", data: { n: amount } });
    },
  };
}

/** Piocher puis défausser N cartes. */
function loot(state: GameState, player: number, draw: number, discard: number) {
  drawCards(state, player, draw);
  choose(state, player, `Défausse ${discard} carte(s).`, [...state.players[player].hand], discard, discard, "discardCards");
}
defineChoice("discardCards", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "hand") continue;
    moveCard(state, iid, "graveyard");
    log(state, `${playerName(state, player)} défausse ${state.cards[iid].name}.`);
  }
});

// ───────────────────────── Créatures ─────────────────────────

defineCard("Jhoira, Weatherlight Captain", {
  complete: true,
  triggered: [{ label: "Tu lances un sort historique : pioche une carte", event: "cast", condition: yourCast(isHistoric), resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Vedalken Archmage", {
  complete: true,
  triggered: [{ label: "Tu lances un sort d'artefact : pioche une carte", event: "cast", condition: yourCast(isArtifact), resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
});

defineCard("Riddlesmith", {
  complete: true,
  triggered: [
    {
      label: "Tu lances un sort d'artefact : tu peux piocher puis défausser",
      event: "cast",
      condition: yourCast(isArtifact),
      resolve: ({ state, controller }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Riddlesmith : piocher une carte puis en défausser une ?", modes: ["Oui", "Non"], key: "riddleLoot", data: {} }),
    },
  ],
});
defineChoice("riddleLoot", (_db, state, player, answer) => {
  if (answer.mode === 0) loot(state, player, 1, 1);
});

defineCard("Chief Engineer", {
  complete: true,
  statics: [
    {
      label: "Tes sorts d'artefact ont la convocation",
      appliesTo: (db, _s, me, o) => o.zone === "hand" && o.owner === me.controller && isArtifact(cardData(db, o)),
      activated: [convoke],
    },
  ],
});

const GIANT_COUNTERS = ["flying", "first strike", "deathtouch", "hexproof", "lifelink", "menace", "reach", "trample", "vigilance", "+1/+1"];
defineCard("Crystalline Giant", {
  complete: true,
  triggered: [
    {
      label: "Début du combat : un marqueur de capacité au hasard",
      event: "beginCombat",
      condition: (_db, _s, me, e) => e.player === me.controller,
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        const left = GIANT_COUNTERS.filter((k) => !((me.counters[k] ?? 0) > 0));
        if (!left.length) return;
        const kind = left[Math.floor(random(state) * left.length)];
        addCounters(state, me.iid, kind, 1);
        log(state, `Crystalline Giant reçoit un marqueur ${kind}.`);
      },
    },
  ],
});

defineCard("Kappa Cannoneer", {
  complete: true, // ward {4} : dans le moteur
  activated: [improvise],
  triggered: [
    {
      label: "Lui ou un autre de tes artefacts arrive : marqueur +1/+1, ne peut pas être bloqué ce tour",
      event: "etb",
      condition: (db, state, me, e) => {
        const c = alive(state, e.iid);
        return !!c && (c.iid === me.iid || (c.controller === me.controller && isArtifact(cardData(db, c))));
      },
      resolve: ({ state, source }) => {
        const me = alive(state, source?.iid);
        if (!me) return;
        addCounters(state, me.iid, "+1/+1", 1);
        grantUntilEndOfTurn(state, me.iid, "Unblockable");
      },
    },
  ],
});

defineCard("Stone Spirit", { complete: true }); // dans le moteur (characteristics.ts)

defineCard("The Reality Chip", {
  complete: true, // dessus de la bibliothèque visible : dans le moteur
  activated: [
    { ...equip("{2}{U}"), label: "Reconfiguration {2}{U} : attacher à une de tes créatures" },
    {
      label: "Reconfiguration {2}{U} : détacher (redevient une créature)",
      cost: { mana: "{2}{U}" },
      sorcery: true,
      restriction: (_db, _s, inst) => (inst.attachedTo ? null : "The Reality Chip n'est attachée à rien."),
      resolve: ({ state, source }) => {
        if (source?.zone !== "battlefield") return;
        delete source.attachedTo;
        source.sick = false;
        log(state, "The Reality Chip est détachée : c'est de nouveau une créature.");
      },
    },
  ],
  statics: [
    {
      label: "Attachée : jouer des terrains et lancer des sorts depuis le dessus de ta bibliothèque",
      appliesTo: (_db, state, me, o) => !!alive(state, me.attachedTo) && o.zone === "library" && o.owner === me.controller && state.players[me.controller].library[0] === o.iid,
      castFromTop: true,
      landFromTop: true,
    },
  ],
});

// ───────────────────────── Planeswalkers ─────────────────────────

defineCard("Karn, Scion of Urza", {
  complete: true,
  activated: [
    {
      label: "+1 : révéler les deux cartes du dessus ; un adversaire en choisit une pour ta main",
      cost: { loyalty: 1 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        const top = state.players[controller].library.slice(0, 2);
        if (!top.length) return;
        log(state, `Karn révèle ${top.map((i) => state.cards[i].name).join(" et ")}.`);
        const opp = opponents(state, controller)[0];
        if (opp === undefined || top.length === 1) return karnSplit(state, controller, top[0], top[1]);
        choose(state, opp, `Karn : quelle carte ${playerName(state, controller)} met-il dans sa main ? (l'autre est exilée avec un marqueur argent)`, top, 1, 1, "karnPick", { player: controller, top });
      },
    },
    {
      label: "−1 : reprendre en main une carte exilée avec un marqueur argent",
      cost: { loyalty: -1 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        const opts = Object.values(state.cards).filter((c) => c.zone === "exile" && c.owner === controller && (c.counters.silver ?? 0) > 0).map((c) => c.iid);
        choose(state, controller, "Karn : quelle carte avec un marqueur argent reprendre en main ?", opts, 1, 1, "karnReturn");
      },
    },
    { label: "−2 : créer un Construct 0/0 (+1/+1 par artefact)", cost: { loyalty: -2 }, sorcery: true, resolve: ({ state, controller }) => void make(state, controller, CONSTRUCT) },
  ],
});
function karnSplit(state: GameState, player: number, toHand: string | undefined, toExile: string | undefined) {
  if (toHand && state.cards[toHand]?.zone === "library") {
    moveCard(state, toHand, "hand");
    log(state, `${state.cards[toHand].name} va dans la main de ${playerName(state, player)}.`);
  }
  if (toExile && state.cards[toExile]?.zone === "library") {
    moveCard(state, toExile, "exile");
    state.cards[toExile].counters.silver = 1;
    log(state, `${state.cards[toExile].name} est exilée avec un marqueur argent.`);
  }
}
defineChoice("karnPick", (_db, state, _p, answer, data) => {
  const top = data.top as string[];
  const pick = answer.iids?.[0] ?? top[0];
  karnSplit(state, data.player as number, pick, top.find((i) => i !== pick));
});
defineChoice("karnReturn", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (!iid || state.cards[iid]?.zone !== "exile") return;
  moveCard(state, iid, "hand");
  log(state, `${playerName(state, player)} reprend ${state.cards[iid].name} en main.`);
});

const uginExile = (db: CardDb, state: GameState, controller: number) =>
  choose(state, controller, "Ugin : exiler jusqu'à un permanent de couleur", targetOptions(db, state, { kind: "permanent", label: "", where: (s, d, iid) => cardData(d, s.cards[iid]).colors.length > 0 }, controller), 0, 1, "uginExile");
defineChoice("uginExile", (_db, state, _p, answer) => {
  const t = alive(state, answer.iids?.[0]);
  if (!t) return;
  moveCard(state, t.iid, "exile");
  log(state, `${t.name} est exilé.`);
});
defineCard("Ugin, Eye of the Storms", {
  complete: true,
  triggered: [
    { label: "Quand tu le lances : exiler jusqu'à un permanent de couleur", event: "cast", condition: (_db, _s, me, e) => e.iid === me.iid, fromGraveyard: true, resolve: ({ db, state, controller }) => uginExile(db, state, controller) },
    { label: "Tu lances un sort incolore : exiler jusqu'à un permanent de couleur", event: "cast", condition: yourCast((c) => c.colors.length === 0), resolve: ({ db, state, controller }) => uginExile(db, state, controller) },
  ],
  activated: [
    {
      label: "+2 : gagner 3 PV et piocher une carte",
      cost: { loyalty: 2 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        gainLife(state, controller, 3);
        drawCards(state, controller, 1);
      },
    },
    {
      label: "0 : ajouter {C}{C}{C}",
      cost: { loyalty: 0 },
      sorcery: true,
      resolve: ({ state, controller }) => {
        state.players[controller].manaPool.C += 3;
        log(state, `${playerName(state, controller)} ajoute {C}{C}{C}.`);
      },
    },
    {
      label: "−11 : exiler des cartes incolores non-terrain de ta bibliothèque, à lancer gratuitement ce tour",
      cost: { loyalty: -11 },
      sorcery: true,
      resolve: ({ db, state, controller }) => {
        const opts = state.players[controller].library.filter((i) => ((c) => c.colors.length === 0 && !isLand(c))(cardData(db, state.cards[i])));
        choose(state, controller, "Ugin : quelles cartes incolores non-terrain exiler (à lancer gratuitement ce tour) ?", opts, 0, opts.length, "uginUltimate");
      },
    },
  ],
});
defineChoice("uginUltimate", (_db, state, player, answer) => {
  for (const iid of answer.iids ?? []) {
    if (state.cards[iid]?.zone !== "library") continue;
    moveCard(state, iid, "exile");
    state.cards[iid].playable = { player, until: state.turn, free: true };
  }
  const lib = state.players[player].library;
  for (let i = lib.length - 1; i > 0; i--) {
    const j = Math.floor(random(state) * (i + 1));
    [lib[i], lib[j]] = [lib[j], lib[i]];
  }
  log(state, `${playerName(state, player)} exile ${answer.iids?.length ?? 0} carte(s) incolore(s) et mélange sa bibliothèque.`);
});

// ───────────────────────── Éphémères et rituels ─────────────────────────

const lootingEffect = ({ state, controller }: { state: GameState; controller: number }) => loot(state, controller, 2, 2);
defineCard("Faithless Looting", {
  complete: true,
  spell: {
    targets: [],
    summary: "Pioche deux cartes, puis défausse deux cartes. Flashback {2}{R}.",
    alt: [{ key: "flashback", label: "Flashback {2}{R} (depuis le cimetière)", cost: "{2}{R}", targets: [], fromGraveyard: true, resolve: lootingEffect }],
    resolve: lootingEffect,
  },
});

defineCard("Grapeshot", {
  complete: true,
  spell: {
    targets: [{ kind: "any", label: "Cible : n'importe quelle cible" }],
    summary: "1 blessure à n'importe quelle cible. Tempête (nouvelle cible possible pour chaque copie).",
    resolve: ({ db, state, item, targets }) => {
      const t = targets[0];
      if (t) dealDamage(state, db, item.iid ? state.cards[item.iid] : null, t, 1);
    },
  },
  triggered: [
    {
      label: "Tempête : une copie par sort lancé avant ce tour-ci",
      event: "cast",
      // Le nombre de sorts lancés avant celui-ci est fixé au moment du lancement.
      condition: (_db, state, me, e) => {
        if (e.iid !== me.iid) return false;
        e.amount = state.players.reduce((n, p) => n + p.spellsCast, 0) - 1;
        return true;
      },
      fromGraveyard: true,
      resolve: ({ db, state, controller, event }) => {
        const n = event.amount ?? 0;
        const original = state.stack.find((s) => s.iid === event.iid && !s.ability);
        if (!original || n <= 0) return;
        const ids: string[] = [];
        for (let i = 0; i < n; i++) ids.push(copySpell(state, original, controller).id);
        log(state, `Tempête : ${n} copie(s) de Grapeshot.`);
        offerNewTargets(db, state, controller, ids, { damage: 1 });
      },
    },
  ],
});

defineCard("Hurkyl's Recall", {
  complete: true,
  spell: {
    targets: [{ kind: "player", label: "Cible : un joueur" }],
    summary: "Renvoie dans sa main tous les artefacts que possède ce joueur.",
    resolve: ({ db, state, targets }) => {
      const t = targets[0];
      if (t?.kind !== "player") return;
      const arts = state.battlefield.map((i) => state.cards[i]).filter((c) => c && c.owner === t.player && isArtifact(cardData(db, c)));
      for (const a of arts) moveCard(state, a.iid, "hand");
      log(state, `${arts.length} artefact(s) retournent dans la main de ${playerName(state, t.player)}.`);
    },
  },
});

defineCard("Retract", {
  complete: true,
  spell: {
    targets: [],
    summary: "Renvoie tous tes artefacts dans la main de leur propriétaire.",
    resolve: ({ db, state, controller }) => {
      const arts = battlefieldOf(state, controller).filter((c) => isArtifact(cardData(db, c)));
      for (const a of arts) moveCard(state, a.iid, "hand");
      log(state, `${arts.length} artefact(s) retournent en main.`);
    },
  },
});

// ───────────────────────── Artefacts ─────────────────────────

defineCard("Aether Spellbomb", {
  complete: true,
  activated: [
    {
      label: "{U}, sacrifier : renvoyer une créature dans la main",
      cost: { mana: "{U}", sacrificeSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "hand");
        log(state, `${t.name} retourne dans la main de ${playerName(state, t.owner)}.`);
      },
    },
    { label: "{1}, sacrifier : pioche une carte", cost: { mana: "{1}", sacrificeSelf: true }, resolve: ({ state, controller }) => drawCards(state, controller, 1) },
  ],
});

defineCard("Arcum's Astrolabe", {
  complete: true, // {S} : payé comme du mana générique
  triggered: [{ label: "Arrive : pioche une carte", event: "etb", condition: self, resolve: ({ state, controller }) => drawCards(state, controller, 1) }],
  activated: [anyColorMana("{1}, {T} : ajouter un mana de la couleur de ton choix", { mana: "{1}", tap: true })],
});

defineCard("Prismatic Lens", { complete: true, activated: [anyColorMana("{1}, {T} : ajouter un mana de la couleur de ton choix", { mana: "{1}", tap: true })] });

defineCard("Astral Cornucopia", {
  complete: true,
  spell: {
    targets: [],
    summary: "Arrive avec X marqueurs de charge.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone === "battlefield" && item.x > 0) addCounters(state, inst.iid, "charge", item.x);
    },
  },
  activated: [anyColorMana("{T} : un mana d'une couleur par marqueur de charge", { tap: true }, (s) => s?.counters.charge ?? 0)],
});

defineCard("Pentad Prism", {
  complete: true,
  spell: {
    targets: [],
    summary: "Rayonnement : un marqueur de charge par couleur de mana dépensée.",
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      if (inst?.zone !== "battlefield") return;
      const n = Object.entries(inst.manaSpent ?? {}).filter(([c, v]) => c !== "C" && (v ?? 0) > 0).length;
      if (n > 0) addCounters(state, inst.iid, "charge", n);
      log(state, `Pentad Prism arrive avec ${n} marqueur(s) de charge.`);
    },
  },
  activated: [anyColorMana("Retirer un marqueur de charge : un mana de la couleur de ton choix", { removeCounters: { kind: "charge", n: 1 } })],
});

const chaliceKick = (n: number): AltCost => ({ key: `kick${n}`, label: `Multikicker ×${n}`, cost: `{${2 * n}}`, targets: [] });
defineCard("Everflowing Chalice", {
  complete: true, // mana : dans le moteur
  spell: {
    targets: [],
    summary: "Multikicker {2} : un marqueur de charge par kick.",
    alt: [chaliceKick(1), chaliceKick(2), chaliceKick(3), chaliceKick(4)],
    resolve: ({ state, item }) => {
      const inst = item.iid ? state.cards[item.iid] : undefined;
      const n = inst?.castMode?.startsWith("kick") ? parseInt(inst.castMode.slice(4), 10) : 0;
      if (inst?.zone === "battlefield" && n > 0) addCounters(state, inst.iid, "charge", n);
    },
  },
});

defineCard("Brittle Effigy", {
  complete: true,
  activated: [
    {
      label: "{4}, {T}, exiler : exiler une créature",
      cost: { mana: "{4}", tap: true, exileSelf: true },
      targets: [{ kind: "creature", label: "Cible : une créature" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        moveCard(state, t.iid, "exile");
        log(state, `${t.name} est exilé.`);
      },
    },
  ],
});

const TYPES = ["Artifact", "Creature", "Enchantment", "Instant", "Sorcery"];
const TYPE_TEST: Record<string, (c: Card) => boolean> = { Artifact: isArtifact, Creature: isCreature, Enchantment: isEnchantment, Instant: isInstant, Sorcery: isSorcery };
defineCard("Cloud Key", {
  complete: true,
  triggered: [
    {
      label: "Arrive : choisir un type de carte",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Cloud Key : quel type de sort coûtera {1} de moins ?", modes: ["Artefact", "Créature", "Enchantement", "Éphémère", "Rituel"], key: "cloudKeyType", data: { iid: source?.iid } }),
    },
  ],
  costReductions: [{ label: "Les sorts du type choisi coûtent {1} de moins", amount: (db, _s, me, spell) => (me.chosenType && TYPE_TEST[me.chosenType]?.(cardData(db, spell)) ? 1 : 0) }],
});
defineChoice("cloudKeyType", (_db, state, _p, answer, data) => {
  const inst = alive(state, data.iid as string);
  if (!inst) return;
  inst.chosenType = TYPES[answer.mode ?? 0];
  log(state, `Cloud Key : type choisi ${["artefact", "créature", "enchantement", "éphémère", "rituel"][answer.mode ?? 0]}.`);
});

defineCard("Coldsteel Heart", {
  complete: true, // mana de la couleur choisie : dans le moteur
  etb: { tapped: true },
  triggered: [
    {
      label: "Arrive : choisir une couleur",
      event: "etb",
      condition: self,
      resolve: ({ state, controller, source }) => ask(state, { kind: "chooseMode", player: controller, prompt: "Coldsteel Heart : quelle couleur ?", modes: COLOR_NAMES, key: "heartColor", data: { iid: source?.iid } }),
    },
  ],
});
defineChoice("heartColor", (_db, state, _p, answer, data) => {
  const inst = state.cards[data.iid as string];
  if (inst) inst.chosenColor = (["W", "U", "B", "R", "G"] as ManaColor[])[answer.mode ?? 0];
});

defineCard("Conjurer's Bauble", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : jusqu'à une carte de ton cimetière au-dessous de ta bibliothèque, puis pioche",
      cost: { tap: true, sacrificeSelf: true },
      resolve: ({ state, controller }) => {
        const yard = state.players[controller].graveyard.filter((i) => state.cards[i]?.name !== "Conjurer's Bauble");
        if (!yard.length) return drawCards(state, controller, 1);
        choose(state, controller, "Conjurer's Bauble : quelle carte de ton cimetière mettre au-dessous de ta bibliothèque ? (jusqu'à une)", yard, 0, 1, "baubleBottom");
      },
    },
  ],
});
defineChoice("baubleBottom", (_db, state, player, answer) => {
  const iid = answer.iids?.[0];
  if (iid && state.cards[iid]?.zone === "graveyard") {
    moveCard(state, iid, "library", "bottom");
    log(state, `${state.cards[iid].name} est mise au-dessous de la bibliothèque.`);
  }
  drawCards(state, player, 1);
});

defineCard("Fractured Powerstone", {
  complete: true,
  activated: [
    {
      label: "{T} : lancer le dé planaire (sans effet hors Planechase)",
      cost: { tap: true },
      sorcery: true,
      resolve: ({ state }) => {
        const r = Math.floor(random(state) * 6);
        log(state, `Dé planaire : ${r === 0 ? "chaos" : r === 1 ? "planeswalk" : "vide"} (sans effet ici).`);
      },
    },
  ],
});

defineCard("Helm of Awakening", {
  complete: true,
  costReductions: [{ label: "Les sorts coûtent {1} de moins", global: true, amount: () => 1 }],
});

defineCard("Izzet Signet", { complete: true, activated: [filterMana("{1}, {T} : ajouter {U}{R}", "{1}", ["U", "R"])] });

defineCard("Liquimetal Torque", {
  complete: true,
  activated: [
    {
      label: "{T} : un permanent non-terrain devient un artefact jusqu'à la fin du tour",
      cost: { tap: true },
      targets: [{ kind: "nonlandPermanent", label: "Cible : un permanent non-terrain" }],
      resolve: ({ state, targets }) => {
        const t = alive(state, targetCard(targets[0]));
        if (!t) return;
        grantUntilEndOfTurn(state, t.iid, "IsArtifact");
        log(state, `${t.name} est aussi un artefact jusqu'à la fin du tour.`);
      },
    },
  ],
});

defineCard("Paradise Mantle", {
  complete: true,
  activated: [equip("{1}")],
  statics: [{ label: "La créature équipée a « {T} : ajouter un mana de n'importe quelle couleur »", appliesTo: onHost, manaAny: true }],
});

defineCard("Spire of Industry", { complete: true }); // mana : dans le moteur

defineCard("Tormod's Crypt", {
  complete: true,
  activated: [
    {
      label: "{T}, sacrifier : exiler le cimetière d'un joueur",
      cost: { tap: true, sacrificeSelf: true },
      targets: [{ kind: "player", label: "Cible : un joueur" }],
      resolve: ({ state, targets }) => {
        const t = targets[0];
        if (t?.kind !== "player") return;
        const yard = [...state.players[t.player].graveyard];
        for (const iid of yard) moveCard(state, iid, "exile");
        log(state, `Le cimetière de ${playerName(state, t.player)} est exilé (${yard.length} cartes).`);
      },
    },
  ],
});
